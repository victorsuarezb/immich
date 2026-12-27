import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ExifDateTime } from 'exiftool-vendored';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, readdir, rm, stat, unlink, utimes } from 'node:fs/promises';
import { posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { OnEvent } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { ImmichWorker, JobName } from 'src/enum.js';
import {
  AssetSnapshot,
  ChangeSummary,
  UNDO_METHOD,
  getUndoExif,
  summarizeChanges,
} from 'src/folder-permissions/change-log.js';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import {
  FOLDER_PERMISSIONS_TRASH,
  FolderPermissionsService,
} from 'src/folder-permissions/folder-permissions.service.js';
import { isRawSidecar } from 'src/folder-permissions/raw-files.js';
import {
  REPEAT_FIELDS,
  RepeatFace,
  RepeatField,
  RepeatFile,
  getConflicts,
  parseBatch,
  planFaces,
  planFields,
  toTrashName,
} from 'src/folder-permissions/repeats.js';
import { RepeatRow } from 'src/folder-permissions/repeats.repository.js';
import { RepeatsService, toFieldValues } from 'src/folder-permissions/repeats.service.js';
import {
  FaceState,
  Frame,
  FrameMatrix,
  IDENTITY,
  KeptItem,
  NO_DATE_TAGS,
  RENAME_METHOD,
  REPLACE_METHOD,
  RenameBody,
  RenameStep,
  ReplacementBody,
  ReplacementItem,
  ReplacementProblem,
  ReplacementRequest,
  createPathFinder,
  getDestination,
  getLikeness,
  getNewName,
  getUnnamed,
  hasSameFormat,
  invertMatrix,
  isKeptItem,
  moveBox,
  moveFaces,
  parseReplacements,
} from 'src/folder-permissions/replacement.js';
import { FolderReplacementRepository, ReplaceableAsset } from 'src/folder-permissions/replacement.repository.js';
import { Box } from 'src/folder-permissions/rotation.js';
import { BaseService } from 'src/services/base.service.js';
import { updateLockedColumns } from 'src/utils/database.js';

const DAY = 24 * 60 * 60 * 1000;

type OldRow = { row: RepeatRow; matrix: FrameMatrix };

type Plan = {
  request: ReplacementRequest;
  /** Old photos of the list that are no longer in Immich */
  missing: string[];
  fresh?: RepeatRow;
  old: OldRow[];
  /** The new photo keeps its place and what people wrote on it */
  stays: boolean;
  /** Where the photo ends */
  folder: string;
  problem?: ReplacementProblem;
};

type Photos = { old: OldRow[]; fresh: RepeatRow };

type Values = ReturnType<typeof toFieldValues>;

type MergedData = {
  values: Values;
  hasDate: boolean;
  tags: string[];
  /** What the photo that stays does not have by itself */
  fields: RepeatField[];
  /** What other copies say, when it is something else and is not used */
  unused: UnusedValue[];
};

type UnusedValue = { field: RepeatField } & Pick<
  Values,
  'dateTimeOriginal' | 'timeZone' | 'description' | 'rating' | 'latitude' | 'longitude'
>;

export type ReplacementPhoto = {
  id: string;
  folder: string;
  name: string;
  width: number | null;
  height: number | null;
};

export type ReplacementPreview = {
  newPath: string;
  oldPath: string;
  problem?: ReplacementProblem;
  missing: string[];
  fresh?: ReplacementPhoto;
  old?: ReplacementPhoto;
  others: ReplacementPhoto[];
  /** Where the photo will be, and what it will be called */
  folder: string | null;
  name: string | null;
  /** Positions from 0 to 1, in the old photo and in the new one. Some faces are only in one of them */
  faces: { name: string; before: number[] | null; after: number[] | null }[];
  /** People that only another copy has */
  addedPeople: string[];
  likeness: number | null;
  date: string | null;
  timeZone: string | null;
  hasDate: boolean;
  description: string | null;
  rating: number | null;
  latitude: number | null;
  longitude: number | null;
  tags: string[];
  unused: UnusedValue[];
};

export type ReplacementResult = {
  replaced: { newPath: string; id: string }[];
  skipped: { newPath: string; reason: ReplacementProblem }[];
};

@Injectable()
export class FolderReplacementService extends BaseService {
  /** Unlike the trash of repeated photos, nothing empties this folder */
  asideFolder = posix.join(FOLDER_PERMISSIONS_TRASH, 'replaced');
  private queue: Promise<unknown> = Promise.resolve();

  @Inject(FolderPermissionsService)
  folders!: FolderPermissionsService;

  @Inject(FolderMetadataService)
  metadataWriter!: FolderMetadataService;

  @Inject(RepeatsService)
  repeats!: RepeatsService;

  @Inject(FolderExifRepository)
  exifFileRepository!: FolderExifRepository;

  @Inject(FolderReplacementRepository)
  replacementRepository!: FolderReplacementRepository;

  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  onAppBootstrap() {
    this.folders.undoReplacement = (auth, change) => this.enqueue(() => this.undo(auth, change));
    this.folders.undoRename = (auth, change) => this.enqueue(() => this.undoRenames(auth, change));
  }

  @OnEvent({ name: 'AppShutdown' })
  async onShutdown() {
    await this.queue;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const work = this.queue.then(task);
    this.queue = work.catch(() => {});
    return work;
  }

  private parse<T>(parser: (body: unknown) => T, body: unknown): T {
    try {
      return parser(body);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  async preview(body: unknown): Promise<ReplacementPreview[]> {
    const requests = this.parse(parseReplacements, body);
    const { root } = await this.folders.readTable();
    const find = createPathFinder(await this.repeats.repeatsRepository.getFiles(root));
    const previews: ReplacementPreview[] = [];
    for (const request of requests) {
      previews.push(await this.describe(root, await this.plan(request, find)));
    }
    return previews;
  }

  async replace(auth: AuthDto, body: unknown): Promise<ReplacementResult> {
    const requests = this.parse(parseReplacements, body);
    const batch = this.parse(parseBatch, body) ?? toTrashName(new Date().toISOString());
    return this.enqueue(() => this.replaceAll(auth, requests, batch));
  }

  private async replaceAll(auth: AuthDto, requests: ReplacementRequest[], batch: string): Promise<ReplacementResult> {
    const { root } = await this.folders.readTable();
    const result: ReplacementResult = { replaced: [], skipped: [] };
    const find = createPathFinder(await this.repeats.repeatsRepository.getFiles(root));
    for (const request of requests) {
      const { newPath } = request;
      const plan = await this.plan(request, find);
      if (plan.problem || !plan.fresh) {
        result.skipped.push({ newPath, reason: plan.problem ?? 'missing-new' });
        continue;
      }
      const at = new Date().toISOString();
      const [{ row }, ...others] = plan.old;
      const target = plan.stays ? plan.fresh : row;
      const [snapshot] = await this.folders.snapshotAssets(target.ownerId, [target.id], { withTags: true });
      let item: ReplacementItem | KeptItem;
      try {
        const photos = { old: plan.old, fresh: plan.fresh };
        const aside = posix.join(this.asideFolder, toTrashName(at));
        // The nightly writing waits until everything is done, or undone
        item = await this.metadataWriter.replaceFiles<ReplacementItem | KeptItem>([target.id], () =>
          plan.stays ? this.mergeOld(root, aside, snapshot, photos) : this.replaceOne(root, aside, snapshot, photos),
        );
      } catch (error) {
        this.logger.error(`Folder replacement: could not replace ${row.path}: ${(error as Error).message}`);
        result.skipped.push({ newPath, reason: 'failed' });
        continue;
      }
      const change: ReplacementBody = { batch, items: [item], assetIds: [target.id] };
      await this.folders.appendChange({
        at,
        userId: auth.user.id,
        email: auth.user.email,
        ownerId: target.ownerId,
        method: REPLACE_METHOD,
        path: '',
        body: change,
        before: [snapshot],
      });
      result.replaced.push({ newPath, id: target.id });
      const removedIds = item.removed.map(({ id }) => id);
      await this.eventRepository.emit('AssetTrashAll', { assetIds: removedIds, userId: auth.user.id });
      if (plan.stays && plan.folder !== posix.dirname(target.path)) {
        const folder = posix.relative(root, plan.folder);
        await this.folders.moveAssets(auth, { assetIds: [target.id], folder }, batch);
      }
      const owners = [row, plan.fresh, ...others.map((other) => other.row)].map(({ ownerId }) => ownerId);
      await this.repeats.notify(auth, new Set(owners));
    }
    return result;
  }

  private async plan(request: ReplacementRequest, find: (path: string) => RepeatFile[]): Promise<Plan> {
    const plan: Plan = { request, missing: [], old: [], stays: false, folder: '' };
    const matches = [request.newPath, ...request.old.map(({ path }) => path)].map((path) => find(path));
    const [freshMatches, ...oldMatches] = matches;
    if (matches.some(({ length }) => length > 1)) {
      return { ...plan, problem: 'ambiguous' };
    }
    const rows = await this.repeats.repeatsRepository.getCopies(matches.flat().map(({ id }) => id));
    const present = new Map<string, RepeatRow>();
    for (const row of rows) {
      const file = await stat(row.path).catch(() => null);
      if (file?.isFile() && file.size > 0) {
        present.set(row.id, row);
      }
    }
    plan.fresh = present.get(freshMatches[0]?.id);
    for (const [index, { path, matrix }] of request.old.entries()) {
      const row = present.get(oldMatches[index][0]?.id);
      if (row) {
        plan.old.push({ row, matrix });
      } else {
        plan.missing.push(path);
      }
    }
    if (plan.fresh && plan.old.length > 0) {
      Object.assign(plan, getDestination(request, plan.fresh.path, plan.old[0].row.path));
    }
    return { ...plan, problem: await this.findProblem(plan) };
  }

  private async findProblem({ fresh, old }: Plan): Promise<ReplacementProblem | undefined> {
    if (!fresh) {
      return 'missing-new';
    }
    if (old.length === 0) {
      return 'missing-old';
    }
    const [{ row }] = old;
    if (fresh.type !== 'IMAGE' || row.type !== 'IMAGE' || !hasSameFormat(fresh.path, row.path)) {
      return 'format';
    }
    for (const { id } of [fresh, row]) {
      const asset = await this.replacementRepository.getAsset(id);
      if (!asset || asset.isEdited) {
        return 'edited';
      }
    }
    if (old.some((photo) => getPixels(photo.row) >= getPixels(fresh))) {
      return 'smaller';
    }
  }

  private async describe(root: string, plan: Plan): Promise<ReplacementPreview> {
    const { request, missing, fresh, old, problem } = plan;
    const toPhoto = ({ id, path, width, height }: RepeatRow): ReplacementPhoto => ({
      id,
      folder: posix.relative(root, posix.dirname(path)),
      name: posix.basename(path),
      width,
      height,
    });
    const preview: ReplacementPreview = {
      newPath: request.newPath,
      oldPath: request.old[0].path,
      problem,
      missing,
      fresh: fresh && toPhoto(fresh),
      old: old[0] && toPhoto(old[0].row),
      others: old.slice(1).map(({ row }) => toPhoto(row)),
      folder: null,
      name: null,
      faces: [],
      addedPeople: [],
      likeness: null,
      date: null,
      timeZone: null,
      hasDate: false,
      description: null,
      rating: null,
      latitude: null,
      longitude: null,
      tags: [],
      unused: [],
    };
    if (!fresh || old.length === 0) {
      return preview;
    }
    const [{ row, matrix }] = old;
    const target = plan.stays ? fresh : row;
    preview.folder = posix.relative(root, plan.folder);
    preview.name = await this.findName(
      posix.join(plan.folder, posix.basename(target.path)),
      posix.basename(fresh.path),
      [...old.map((photo) => photo.row), fresh],
    );
    const { values, hasDate, tags, unused } = await this.mergeData({ old, fresh }, plan.stays);
    const { dateTimeOriginal, timeZone, description, rating, latitude, longitude } = values;
    Object.assign(preview, { description, rating, latitude, longitude, hasDate, tags, timeZone, unused });
    preview.date = dateTimeOriginal;
    if (fresh.width && fresh.height) {
      const frame = { width: fresh.width, height: fresh.height };
      Object.assign(preview, await this.describeFaces({ old, fresh }, plan.stays, frame));
    }
    preview.likeness = await this.compare(row, fresh, matrix);
    return preview;
  }

  private async describeFaces({ old, fresh }: Photos, stays: boolean, frame: Frame) {
    const [{ row, matrix }, ...others] = old;
    const before = await this.repeats.repeatsRepository.getFaces([row.id]);
    const kept = stays
      ? await this.repeats.repeatsRepository.getFaces([fresh.id])
      : moveFaces(before, matrix, frame).moved;
    const { assign, copy, sources } = await this.planNames(
      kept,
      stays ? old : [...others, { row: fresh, matrix: IDENTITY }],
      frame,
    );
    const given = assign.map(({ faceId, personGroupId }) => ({
      source: sources.find((face) => face.personGroupId === personGroupId)!,
      face: kept.find(({ id }) => id === faceId)!,
    }));
    const after = [
      ...kept.filter(({ name }) => name),
      ...given.map(({ face, source: { name, personGroupId } }) => ({ ...face, name, personGroupId })),
      ...copy,
    ];
    const added = [...copy, ...given.map(({ source }) => source)].filter(({ assetId }) => assetId !== row.id);
    const unit = { width: 1_000_000, height: 1_000_000 };
    const toPlace = (face?: RepeatFace) => (face ? toShare(moveBox(face, IDENTITY, unit)) : null);
    const faces = before
      .filter(({ name }) => name)
      .map((face) => {
        const same =
          after.find(({ id, personGroupId }) => id === face.id || personGroupId === face.personGroupId) ??
          after.find(({ name }) => name === face.name);
        return { name: face.name, before: toPlace(face), after: toPlace(same), id: same?.id };
      });
    const shown = new Set(faces.map(({ id }) => id));
    const isOwn = ({ id }: RepeatFace) => stays && !shown.has(id) && kept.some((face) => face.id === id);
    return {
      faces: [
        ...faces.map(({ id: _, ...face }) => face),
        ...after.filter((face) => isOwn(face)).map((face) => ({ name: face.name, before: null, after: toPlace(face) })),
      ],
      addedPeople: [...new Set(added.map(({ name }) => name))],
    };
  }

  private async compare(old: RepeatRow, fresh: RepeatRow, matrix: FrameMatrix): Promise<number | null> {
    const paths = await this.repeats.repeatsRepository.getPictures([old.id, fresh.id]);
    try {
      const [before, after] = await Promise.all(
        [old, fresh].map(({ id }) => this.repeats.readPicture(paths.get(id) ?? '')),
      );
      return getLikeness(before, after, matrix);
    } catch (error) {
      this.logger.warn(`Folder replacement: could not compare ${old.path}: ${(error as Error).message}`);
      return null;
    }
  }

  /** A date that someone set or that is in the file, and not the day when the file was copied */
  private async hasRealDate({ path, sidecarPath, lockedProperties }: RepeatRow) {
    if (lockedProperties?.includes('dateTimeOriginal')) {
      return true;
    }
    for (const file of [path, ...(sidecarPath ? [sidecarPath] : [])]) {
      if (await this.repeats.readHasDate(file).catch(() => false)) {
        return true;
      }
    }
    return false;
  }

  /** The day of a scan is not the date of the photo, unless someone corrected it */
  private async hasCorrectedDate({ path, sidecarPath, lockedProperties, dateTimeOriginal }: RepeatRow) {
    const { CreateDate: scanned } = await this.metadataRepository.readTags(path);
    if (dateTimeOriginal && scanned instanceof ExifDateTime) {
      return scanned.toMillis() - new Date(dateTimeOriginal as unknown as string).getTime() > DAY;
    }
    return (
      !!lockedProperties?.includes('dateTimeOriginal') ||
      (!!sidecarPath && (await this.repeats.readHasDate(sidecarPath).catch(() => false)))
    );
  }

  /** What the photo will say. The one that stays counts first, or else the old one, its copies and the new one */
  private async mergeData({ old, fresh }: Photos, stays: boolean): Promise<MergedData> {
    const rows = old.map(({ row }) => row);
    const [keep, ...others] = await Promise.all(
      (stays ? [fresh, ...rows] : [...rows, fresh]).map(async (row) => toFieldValues(row, await this.hasRealDate(row))),
    );
    const scan = [keep, ...others].find(({ id }) => id === fresh.id)!;
    scan.hasFileDate &&= await this.hasCorrectedDate(fresh);
    const plan = planFields(keep, others, {});
    const values = { ...keep };
    for (const [field, id] of Object.entries(plan) as [RepeatField, string][]) {
      const source = others.find((other) => other.id === id)!;
      Object.assign(values, getUndoExif(source as unknown as AssetSnapshot, [field]));
    }
    const fields = Object.keys(plan) as RepeatField[];
    const hasDate = keep.hasFileDate || fields.includes('dateTimeOriginal');
    if (stays && !hasDate && others[0].dateTimeOriginal) {
      const { dateTimeOriginal, timeZone } = others[0];
      Object.assign(values, { dateTimeOriginal, timeZone });
      fields.push('dateTimeOriginal');
    }
    const unused = others.flatMap((other) =>
      getConflicts([{ ...values, hasFileDate: hasDate }, other]).map((field) => ({ field, ...pickValues(other) })),
    );
    const tags = new Set<string>();
    for (const { id } of [keep, ...others]) {
      for (const value of await this.folders.getTagValues(id)) {
        tags.add(value);
      }
    }
    return { values, hasDate, tags: [...tags], fields, unused };
  }

  /** Named faces that only the other copies have, in their place of the new photo */
  private async planNames(kept: RepeatFace[], others: OldRow[], frame: Frame) {
    const faces = await this.repeats.repeatsRepository.getFaces(others.map(({ row }) => row.id));
    const sources = others.flatMap(({ row: { id }, matrix }) => {
      const own = faces.filter(({ assetId }) => assetId === id);
      return moveFaces(own, matrix, frame).moved;
    });
    return { ...planFaces(kept, sources), sources };
  }

  /** The new photo stays as it is, with what only the old ones had */
  private async mergeOld(
    root: string,
    aside: string,
    snapshot: AssetSnapshot,
    { old, fresh }: Photos,
  ): Promise<KeptItem> {
    if (!fresh.width || !fresh.height) {
      throw new Error('The photo is not ready');
    }
    const { values, fields, tags } = await this.mergeData({ old, fresh }, true);
    const removed = old.map(({ row }) => row);
    const item: KeptItem = {
      keepId: fresh.id,
      path: fresh.path,
      fields,
      isDateFree: fields.includes('dateTimeOriginal') && !fresh.lockedProperties?.includes('dateTimeOriginal'),
      tags: tags.filter((tag) => !snapshot.tags?.includes(tag)),
      assigned: [],
      copiedFaces: [],
      albums: [],
      featured: [],
      covers: [],
      removed: [],
    };
    try {
      if (fields.length > 0) {
        const exif = getUndoExif(values as unknown as AssetSnapshot, fields);
        await this.assetRepository.upsertExif({
          exif: updateLockedColumns({ assetId: fresh.id, ...exif }),
          lockedPropertiesBehavior: 'append',
        });
        await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id: fresh.id } });
      }
      await this.folders.applyTagValues(fresh.ownerId, [fresh.id], item.tags, []);
      await this.moveNames(fresh, old, { width: fresh.width, height: fresh.height }, item);
      item.albums = await this.repeats.keepAlbums(root, fresh, removed);
      await this.setAside(root, aside, fresh, removed, item);
    } catch (error) {
      await this.putOldBack(item, snapshot);
      throw error;
    }
    return item;
  }

  private async putOldBack(item: KeptItem, snapshot: AssetSnapshot) {
    for (const featured of item.featured) {
      await this.replacementRepository.moveFeatured({ ...featured, from: featured.to, to: featured.from });
    }
    const result =
      item.removed.length > 0
        ? await this.repeats.restoreCopies(item.removed)
        : { restored: [], ownerIds: new Set<string>() };
    await this.repeats.restoreKept(item, snapshot);
    for (const cover of item.covers) {
      await this.folders.movableAssetRepository.restoreCover(cover);
    }
    return result;
  }

  private async replaceOne(
    root: string,
    aside: string,
    snapshot: AssetSnapshot,
    { old, fresh }: Photos,
  ): Promise<ReplacementItem> {
    const [{ row, matrix }, ...others] = old;
    const [asset, source] = await Promise.all([
      this.replacementRepository.getAsset(row.id),
      this.replacementRepository.getAsset(fresh.id),
    ]);
    if (!asset || !source?.width || !source.height) {
      throw new Error('The photo is not ready');
    }
    const frame = { width: source.width, height: source.height };
    const data = await this.mergeData({ old, fresh }, false);
    const { mtimeMs } = await stat(row.path);
    const faces = await this.replacementRepository.getFaces(row.id);
    const moved = moveFaces(faces, matrix, frame);
    const item: ReplacementItem = {
      id: row.id,
      path: row.path,
      fileName: asset.originalFileName,
      matrix,
      photo: toPhotoState(asset),
      mtimeMs,
      lockedProperties: asset.lockedProperties ?? [],
      file: posix.join(aside, posix.relative(root, row.path)),
      sidecar: null,
      faces,
      lost: moved.lost.filter(({ deletedAt }) => !deletedAt).map(({ id }) => id),
      written: {},
      tags: [],
      assigned: [],
      copiedFaces: [],
      albums: [],
      featured: [],
      covers: [],
      removed: [],
    };

    await this.swapFile(row, fresh, data, item);
    try {
      const file = await stat(row.path);
      const now = new Date().toISOString();
      await this.replacementRepository.savePhoto(
        row.id,
        toPhotoState(source),
        { size: file.size, modifiedAt: file.mtime },
        [...moved.moved, ...moved.lost.map((face) => ({ ...face, deletedAt: face.deletedAt ?? now }))],
      );
      if (item.sidecar) {
        await this.replacementRepository.setSidecar(row.id, null);
      }
      await this.writeData(row, data, item);
      await this.moveNames(row, [...others, { row: fresh, matrix: IDENTITY }], frame, item);
      const removed = [...others.map((other) => other.row), fresh];
      item.albums = await this.repeats.keepAlbums(root, row, removed);
      await this.setAside(root, aside, row, removed, item);
      await this.rename(asset, posix.basename(fresh.path));
    } catch (error) {
      await this.putBack(item, snapshot);
      throw error;
    }
    await this.queueJobs(row.id, Object.keys(item.written).length > 0);
    return item;
  }

  /**
  The old file is written over once the new one is ready and the old one is safe. It is still the same file for the
  system, so it keeps its owner and permissions
  */
  private async swapFile(row: RepeatRow, fresh: RepeatRow, { values, hasDate }: MergedData, item: ReplacementItem) {
    const { ext } = posix.parse(row.path);
    const ready = `${item.file}.new${ext}`;
    await mkdir(posix.dirname(item.file), { recursive: true });
    try {
      await copyFile(fresh.path, ready);
      if (!hasDate) {
        await this.exifFileRepository.write(ready, NO_DATE_TAGS);
        // Some cameras keep it where it cannot be removed. Then what Immich showed is written over it
        values.hasFileDate = await this.repeats.readHasDate(ready);
      }
      const { atime, mtime } = await stat(row.path);
      await copyFile(row.path, item.file);
      await utimes(item.file, atime, mtime);
      try {
        await overwrite(ready, row.path);
        await utimes(row.path, atime, new Date(mtime.getTime() + 1000));
        item.sidecar = await this.moveSidecar(row, item.file);
      } catch (error) {
        await overwrite(item.file, row.path);
        await utimes(row.path, atime, mtime);
        throw error;
      }
    } finally {
      await rm(ready, { force: true });
    }
  }

  private async moveSidecar({ path, sidecarPath }: RepeatRow, file: string) {
    const source = sidecarPath ?? `${path}.xmp`;
    if (isRawSidecar(source, path) || !(await this.storageRepository.checkFileExists(source))) {
      return null;
    }
    const target = `${file}.xmp`;
    await this.repeats.moveFile(source, target);
    return target;
  }

  private async findName(path: string, wanted: string, leaving: { path: string }[] = []) {
    const folder = posix.dirname(path);
    const names = new Set(await readdir(folder));
    for (const photo of leaving) {
      if (posix.dirname(photo.path) !== folder) {
        continue;
      }

      names.delete(posix.basename(photo.path));
      names.delete(`${posix.basename(photo.path)}.xmp`);
    }
    return getNewName(wanted, posix.basename(path), [...names]);
  }

  /** Gives a photo another name in the folder where it is now. Returns its path */
  private async rename({ id, originalPath }: ReplaceableAsset, wanted: string, fileName?: string) {
    const name = await this.findName(originalPath, wanted);
    const target = posix.join(posix.dirname(originalPath), name);
    if (target === originalPath) {
      return originalPath;
    }
    const sidecar = `${originalPath}.xmp`;
    const sidecarTarget = `${target}.xmp`;
    const hasSidecar = await this.storageRepository.checkFileExists(sidecar);
    await this.repeats.moveFile(originalPath, target);
    try {
      if (hasSidecar) {
        await this.repeats.moveFile(sidecar, sidecarTarget);
      }
      await this.replacementRepository.rename(id, {
        originalPath: target,
        originalFileName: fileName ?? name,
        checksum: this.cryptoRepository.hashSha1(`path:${target}`),
        ...(hasSidecar && { sidecarPath: sidecarTarget }),
      });
    } catch (error) {
      await this.repeats.moveFile(target, originalPath);
      if (await this.storageRepository.checkFileExists(sidecarTarget)) {
        await this.repeats.moveFile(sidecarTarget, sidecar);
      }
      throw error;
    }
    return target;
  }

  /** Photos replaced before they took the name of the better file */
  async getRenames() {
    const { root } = await this.folders.readTable();
    const unnamed = getUnnamed(summarizeChanges(await this.folders.readChanges()));
    const renames: { id: string; folder: string; from: string; to: string }[] = [];
    for (const [id, to] of unnamed) {
      const asset = await this.replacementRepository.getAsset(id);
      const from = asset && posix.basename(asset.originalPath);
      if (from && from !== to) {
        renames.push({ id, folder: posix.relative(root, posix.dirname(asset.originalPath)), from, to });
      }
    }
    return renames;
  }

  async renameReplaced(auth: AuthDto) {
    return this.enqueue(async () => {
      const wanted = await this.getRenames();
      return { renamed: await this.renameAll(auth, wanted, RENAME_METHOD) };
    });
  }

  private async undoRenames(auth: AuthDto, change: ChangeSummary) {
    const wanted = (change.body as RenameBody).renames.map(({ id, from, to, fileName }) => ({
      id,
      from: to,
      to: from,
      fileName,
    }));
    const restored = await this.renameAll(auth, wanted, UNDO_METHOD, change.at);
    if (restored === 0) {
      throw new BadRequestException('These photos no longer have that name');
    }
    return { restored };
  }

  /** Photos that got another name in the meantime keep it */
  private async renameAll(
    auth: AuthDto,
    wanted: { id: string; from: string; to: string; fileName?: string }[],
    method: string,
    undoOf?: string,
  ) {
    const renames: RenameStep[] = [];
    const owners = new Set<string>();
    if (wanted.length === 0) {
      return 0;
    }
    await this.metadataWriter.replaceFiles([], async () => {
      for (const { id, from, to, fileName } of wanted) {
        const asset = await this.replacementRepository.getAsset(id);
        if (!asset || posix.basename(asset.originalPath) !== from) {
          continue;
        }
        try {
          const path = await this.rename(asset, to, fileName);
          renames.push({ id, from, to: posix.basename(path), fileName: asset.originalFileName });
          owners.add(asset.ownerId);
        } catch (error) {
          this.logger.error(`Folder replacement: could not rename ${asset.originalPath}: ${(error as Error).message}`);
        }
      }
    });
    if (renames.length === 0) {
      return 0;
    }
    const body: RenameBody = { renames, assetIds: renames.map(({ id }) => id) };
    await this.folders.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: owners.values().next().value!,
      method,
      path: '',
      body,
      before: [],
      ...(undoOf && { undoOf }),
    });
    await this.repeats.notify(auth, owners);
    return renames.length;
  }

  /** Everything is written again: until now it could be inside the old file */
  private async writeData(row: RepeatRow, { values, hasDate, tags }: MergedData, item: ReplacementItem) {
    const wanted = values as unknown as AssetSnapshot;
    const fields = REPEAT_FIELDS.filter((field) => {
      switch (field) {
        case 'dateTimeOriginal': {
          return (hasDate || values.hasFileDate) && wanted.dateTimeOriginal;
        }
        case 'location': {
          return wanted.latitude !== null && wanted.longitude !== null;
        }
        case 'description': {
          return wanted.description?.trim();
        }
        case 'rating': {
          return wanted.rating;
        }
      }
    });
    const exif = { ...getUndoExif(wanted, fields), ...(tags.length > 0 && { tags }) };
    if (Object.keys(exif).length === 0) {
      return;
    }
    item.written = exif;
    await this.assetRepository.upsertExif({
      exif: updateLockedColumns({ assetId: row.id, ...exif }),
      lockedPropertiesBehavior: 'append',
    });
    const present = await this.folders.getTagValues(row.id);
    item.tags = tags.filter((tag) => !present.includes(tag));
    await this.folders.applyTagValues(row.ownerId, [row.id], item.tags, []);
  }

  private async moveNames(row: RepeatRow, others: OldRow[], frame: Frame, item: ReplacementItem | KeptItem) {
    const kept = await this.repeats.repeatsRepository.getFaces([row.id]);
    const { assign, copy, sources } = await this.planNames(kept, others, frame);
    const owners = new Map(others.map(({ row: { id, ownerId } }) => [id, ownerId]));
    const named: { id: string; personGroupId: string; sourceOwnerId: string }[] = [];
    for (const step of assign) {
      await this.folders.faceRepository.assign(step.faceId, step.personGroupId);
      item.assigned.push(step);
      const source = sources.find(({ personGroupId }) => personGroupId === step.personGroupId)!;
      named.push({
        id: step.faceId,
        personGroupId: step.personGroupId,
        sourceOwnerId: owners.get(source.assetId)!,
      });
    }
    for (const face of copy) {
      const id = await this.repeats.repeatsRepository.copyFace(face.id, row.id);
      item.copiedFaces.push(id);
      await this.replacementRepository.setBox(id, face);
      named.push({ id, personGroupId: face.personGroupId!, sourceOwnerId: owners.get(face.assetId)! });
    }
    for (const { sourceOwnerId, ...face } of named) {
      await this.folders.ensureFacePeople(sourceOwnerId, row.ownerId, [face]);
    }
    if (named.length > 0) {
      await this.folders.shareUnitPeople(row.ownerId);
    }

    const current = await this.repeats.repeatsRepository.getFaces([row.id]);
    for (const { faceId, ...person } of await this.replacementRepository.getFeatured(sources.map(({ id }) => id))) {
      const same = current.find(({ personGroupId }) => personGroupId === person.personGroupId);
      if (!same) {
        continue;
      }
      const featured = { ...person, from: faceId, to: same.id };
      item.featured.push(featured);
      await this.replacementRepository.moveFeatured(featured);
    }
  }

  private async setAside(
    root: string,
    aside: string,
    row: RepeatRow,
    removed: RepeatRow[],
    item: ReplacementItem | KeptItem,
  ) {
    for (const copy of removed) {
      for (const albumId of await this.folders.movableAssetRepository.getCoveredAlbums(copy.id)) {
        await this.replacementRepository.setCover(albumId, copy.id, row.id);
        item.covers.push({ albumId, from: copy.id, to: null });
      }
      item.removed.push(...(await this.repeats.removeCopy(root, aside, copy)));
    }
    if (item.covers.length === 0) {
      return;
    }
    await this.albumRepository.updateThumbnails();
    const current = await this.folders.movableAssetRepository.getCovers(item.covers.map(({ albumId }) => albumId));
    item.covers = item.covers.map((cover) => ({ ...cover, to: current.get(cover.albumId) ?? null }));
  }

  private async queueJobs(id: string, hasChanges: boolean) {
    await this.jobRepository.queue(
      hasChanges
        ? { name: JobName.SidecarWrite, data: { id } }
        : { name: JobName.AssetExtractMetadata, data: { id, source: 'sidecar-write' } },
    );
    // After an edit, new faces are looked for without losing the known ones
    await this.jobRepository.queue({ name: JobName.AssetGenerateThumbnails, data: { id, source: 'edit' } });
  }

  private async undo(auth: AuthDto, change: ChangeSummary) {
    const { items } = change.body as ReplacementBody;
    const restored: string[] = [];
    const owners = new Set<string>();
    for (const item of items) {
      const id = isKeptItem(item) ? item.keepId : item.id;
      const snapshot = change.before.find((before) => before.id === id);
      const asset = await this.replacementRepository.getAsset(id);
      if (!snapshot || !asset) {
        throw new BadRequestException('The photo is no longer in Immich');
      }
      const file = isKeptItem(item) ? item.removed[0].files[0].to : item.file;
      if (!(await this.storageRepository.checkFileExists(file))) {
        throw new BadRequestException('The old photo is no longer kept');
      }
      const back = await this.metadataWriter.replaceFiles([id], () =>
        isKeptItem(item) ? this.putOldBack(item, snapshot) : this.putBack(item, snapshot),
      );
      restored.push(id, ...back.restored);
      for (const ownerId of [asset.ownerId, ...back.ownerIds]) {
        owners.add(ownerId);
      }
    }
    await this.folders.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: change.ownerId,
      method: UNDO_METHOD,
      path: '',
      body: { restored },
      before: [],
      undoOf: change.at,
    });
    await this.eventRepository.emit('AssetRestoreAll', { assetIds: restored, userId: auth.user.id });
    await this.repeats.notify(auth, owners);
    return { restored: items.length };
  }

  /** Leaves everything as it was, except what people changed after the replacement */
  private async putBack(item: ReplacementItem, snapshot: AssetSnapshot) {
    const { id } = item;
    const asset = await this.replacementRepository.getAsset(id);
    if (!asset) {
      throw new Error(`The photo ${id} is no longer in Immich`);
    }
    const [current] = await this.folders.snapshotAssets(asset.ownerId, [id], { withTags: true });
    await this.swapFileBack(asset, item);
    const path = await this.rename(asset, posix.basename(item.path), item.fileName);

    const { size, mtime } = await stat(path);
    await this.replacementRepository.savePhoto(
      id,
      item.photo,
      { size, modifiedAt: mtime },
      await this.getFacesBack(item),
    );
    for (const { faceId, previous } of item.assigned) {
      await this.folders.faceRepository.assign(faceId, previous);
    }
    for (const faceId of item.copiedFaces) {
      await this.folders.faceRepository.remove(faceId);
    }
    for (const featured of item.featured) {
      await this.replacementRepository.moveFeatured({ ...featured, from: featured.to, to: featured.from });
    }
    for (const albumId of item.albums) {
      await this.albumRepository.removeAssetIds(albumId, [id]);
    }
    const hasChanges = await this.writeDataBack(asset, item, snapshot, current);
    const result =
      item.removed.length > 0
        ? await this.repeats.restoreCopies(item.removed)
        : { restored: [], ownerIds: new Set<string>() };
    for (const cover of item.covers) {
      await this.folders.movableAssetRepository.restoreCover(cover);
    }
    await this.queueJobs(id, hasChanges);
    return result;
  }

  /** The photo may be in another folder by now */
  private async swapFileBack({ id, originalPath }: ReplaceableAsset, item: ReplacementItem) {
    const { atime } = await stat(originalPath);
    await overwrite(item.file, originalPath);
    await utimes(originalPath, atime, new Date(item.mtimeMs));
    const sidecar = `${originalPath}.xmp`;
    await unlink(sidecar).catch(() => {});
    if (item.sidecar) {
      await this.repeats.moveFile(item.sidecar, sidecar);
    }
    await this.replacementRepository.setSidecar(id, item.sidecar ? sidecar : null);
    await unlink(item.file);
  }

  private async getFacesBack({ id, faces, lost, matrix, photo }: ReplacementItem): Promise<FaceState[]> {
    const known = new Map(faces.map((face) => [face.id, face]));
    const inverse = invertMatrix(matrix);
    const frame = { width: photo.width ?? 1, height: photo.height ?? 1 };
    const result: FaceState[] = [];
    for (const face of await this.replacementRepository.getFaces(id)) {
      const before = known.get(face.id);
      if (before) {
        result.push({ ...before, deletedAt: lost.includes(face.id) ? before.deletedAt : face.deletedAt });
        continue;
      }
      const box = moveBox(face, inverse, frame);
      result.push(box ? { ...face, ...box } : { ...face, deletedAt: face.deletedAt ?? new Date().toISOString() });
    }
    return result;
  }

  private async writeDataBack(
    asset: ReplaceableAsset,
    item: ReplacementItem,
    before: AssetSnapshot,
    current: AssetSnapshot,
  ) {
    const { id } = item;
    const expected = { ...before, ...item.written } as AssetSnapshot;
    const edited = REPEAT_FIELDS.filter((field) => getKey(current, field) !== getKey(expected, field));
    const locked = REPEAT_FIELDS.filter((field) =>
      item.lockedProperties.includes(field === 'location' ? 'latitude' : field),
    );
    const others = REPEAT_FIELDS.filter((field) => !edited.includes(field));
    await this.assetRepository.unlockProperties(id, [
      'dateTimeOriginal',
      'timeZone',
      'latitude',
      'longitude',
      'description',
      'rating',
      'tags',
    ]);
    const tags = (current.tags ?? []).filter((tag) => !item.tags.includes(tag));
    const hasOtherTags = tags.toSorted().join('\n') !== (before.tags ?? []).toSorted().join('\n');
    await this.assetRepository.upsertExif({
      exif: { assetId: id, tags, ...getUndoExif(before, others) },
      lockedPropertiesBehavior: 'append',
    });
    const kept = {
      ...getUndoExif(before, locked),
      ...getUndoExif(current, edited),
      ...((hasOtherTags || item.lockedProperties.includes('tags')) && { tags }),
    };
    const hasChanges = Object.keys(kept).length > 0;
    if (hasChanges) {
      await this.assetRepository.upsertExif({
        exif: updateLockedColumns({ assetId: id, ...kept }),
        lockedPropertiesBehavior: 'append',
      });
    }
    if (item.tags.length > 0) {
      await this.folders.applyTagValues(asset.ownerId, [id], [], item.tags);
    }
    return hasChanges || item.tags.length > 0;
  }
}

const pickValues = ({ dateTimeOriginal, timeZone, description, rating, latitude, longitude }: Values) => ({
  dateTimeOriginal,
  timeZone,
  description,
  rating,
  latitude,
  longitude,
});

const toPhotoState = ({ width, height, exifImageWidth, exifImageHeight, orientation }: ReplaceableAsset) => ({
  width,
  height,
  exifImageWidth,
  exifImageHeight,
  orientation,
});

const overwrite = (source: string, target: string) => pipeline(createReadStream(source), createWriteStream(target));

const getPixels = ({ width, height }: RepeatRow) => (width ?? 0) * (height ?? 0);

/** Positions from 0 to 1 */
const toShare = (box: Box | null) =>
  box && [box.x1 / box.imageWidth, box.y1 / box.imageHeight, box.x2 / box.imageWidth, box.y2 / box.imageHeight];

const getKey = (snapshot: AssetSnapshot, field: RepeatField) => {
  switch (field) {
    case 'dateTimeOriginal': {
      return snapshot.dateTimeOriginal ? Math.floor(new Date(snapshot.dateTimeOriginal).getTime() / 1000) : null;
    }
    case 'location': {
      return snapshot.latitude === null || snapshot.longitude === null
        ? null
        : `${snapshot.latitude.toFixed(4)},${snapshot.longitude.toFixed(4)}`;
    }
    case 'description': {
      return snapshot.description?.trim() || null;
    }
    case 'rating': {
      return snapshot.rating || null;
    }
  }
};
