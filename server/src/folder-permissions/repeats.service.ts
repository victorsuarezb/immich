import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { OnEvent } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { Colorspace, ImmichWorker, JobName } from 'src/enum.js';
import { getAlbumName } from 'src/folder-permissions/album-plan.js';
import { AssetSnapshot, ChangeSummary, UNDO_METHOD, getUndoExif } from 'src/folder-permissions/change-log.js';
import { getFreeFileName } from 'src/folder-permissions/contributions.js';
import {
  FOLDER_PERMISSIONS_FILE,
  FOLDER_PERMISSIONS_TRASH,
  FOLDER_VIEW_RESOURCE,
  FolderPermissionsService,
} from 'src/folder-permissions/folder-permissions.service.js';
import { hashImageContent } from 'src/folder-permissions/image-content.js';
import { isRawFile, isRawSidecar } from 'src/folder-permissions/raw-files.js';
import {
  REPEAT_METHOD,
  RemovedCopy,
  RemovedFile,
  RepeatBody,
  RepeatChoice,
  RepeatCopy,
  RepeatFile,
  RepeatItem,
  RepeatKind,
  canBeSamePhoto,
  findContentCandidates,
  getConflicts,
  getNameDate,
  getRepeatKind,
  groupRepeats,
  hasSameShape,
  isDismissed,
  isExpiredTrash,
  isForwardedName,
  isSamePicture,
  isTemporaryFolder,
  parseBatch,
  parseChoices,
  planFaces,
  planFields,
  planNameDate,
  suggestCopy,
  toPicture,
  toTrashName,
} from 'src/folder-permissions/repeats.js';
import { RepeatRow, RepeatsRepository } from 'src/folder-permissions/repeats.repository.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import { firstDateTime } from 'src/services/metadata.service.js';
import { updateLockedColumns } from 'src/utils/database.js';
import { handlePromiseError } from 'src/utils/misc.js';

export const FOLDER_REPEATS_STATE = process.env.FOLDER_REPEATS_STATE ?? '/data/folder-permissions/repeats.json';
export const FOLDER_REPEATS_CRON = process.env.FOLDER_REPEATS_CRON ?? '15 4 * * *';

const MAX_DISTANCE = 0.05;
const BATCH_SIZE = 100;
const PICTURE_CACHE = 5000;
const PAGE_LIMIT = 50;

type KnownFile = { size: number; mtime: number; hash?: string; hasDate?: boolean };

type RepeatState = {
  scannedAt: string | null;
  failed: number;
  groups: string[][];
  dismissed: string[][];
  files: Record<string, KnownFile>;
};

export type RepeatScan = {
  running: boolean;
  step?: 'content' | 'similar' | 'dates';
  done?: number;
  total?: number;
  scannedAt: string | null;
  failed: number;
  error?: string;
};

export type RepeatSkip = { keepId: string; reason: 'missing' | 'changed' | 'not-repeated' | 'failed' };

const emptyState = (): RepeatState => ({ scannedAt: null, failed: 0, groups: [], dismissed: [], files: {} });

@Injectable()
export class RepeatsService extends BaseService {
  statePath = FOLDER_REPEATS_STATE;
  trashFolder = posix.join(FOLDER_PERMISSIONS_TRASH, 'repeats');
  private state?: RepeatState;
  private scan: Omit<RepeatScan, 'scannedAt' | 'failed'> = { running: false };
  private isResolving = false;

  @Inject(FolderPermissionsService)
  folders!: FolderPermissionsService;

  @Inject(RepeatsRepository)
  repeatsRepository!: RepeatsRepository;

  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  onAppBootstrap() {
    this.folders.undoRepeats = (auth, change) => this.undo(auth, change);
  }

  @OnEvent({ name: 'ConfigInit', workers: [ImmichWorker.Microservices] })
  async onConfigInit() {
    if (!(await this.storageRepository.checkFileExists(FOLDER_PERMISSIONS_FILE))) {
      return;
    }
    this.cronRepository.create({
      name: 'folderRepeatsPurge',
      expression: FOLDER_REPEATS_CRON,
      onTick: () => handlePromiseError(this.purge(), this.logger),
      start: true,
    });
  }

  async purge() {
    const names = await readdir(this.trashFolder).catch(() => []);
    for (const name of names) {
      const folder = posix.join(this.trashFolder, name);
      if (!isExpiredTrash(name, new Date()) || (await this.repeatsRepository.hasActiveFiles(folder))) {
        continue;
      }
      await rm(folder, { recursive: true, force: true });
      this.logger.log(`Repeated photos: emptied ${folder}`);
    }
  }

  private async loadState(): Promise<RepeatState> {
    if (!this.state) {
      try {
        this.state = { ...emptyState(), ...(JSON.parse(await readFile(this.statePath, 'utf8')) as RepeatState) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.logger.warn(
            `Repeated photos: starting over, the last result is unreadable: ${(error as Error).message}`,
          );
        }
        this.state = emptyState();
      }
    }
    return this.state;
  }

  private async saveState(state: RepeatState) {
    this.state = state;
    await mkdir(dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.tmp`;
    await writeFile(temporary, JSON.stringify(state));
    await rename(temporary, this.statePath);
  }

  async getScan(): Promise<RepeatScan> {
    const { scannedAt, failed } = await this.loadState();
    return { ...this.scan, scannedAt, failed };
  }

  async startScan(): Promise<RepeatScan> {
    if (this.scan.running) {
      throw new ConflictException('Repeated photos are already being searched');
    }
    this.scan = { running: true };
    handlePromiseError(
      this.runScan()
        .then(() => {
          this.scan = { running: false };
        })
        .catch((error: Error) => {
          this.logger.error(`Repeated photos: the search failed: ${error.message}`, error.stack);
          this.scan = { running: false, error: error.message };
        }),
      this.logger,
    );
    return this.getScan();
  }

  async runScan() {
    const { root } = await this.folders.readTable();
    const { files: known } = await this.loadState();
    const archive = await this.repeatsRepository.getFiles(root);
    const files = archive.filter(({ path }) => !isRawFile(path));
    const byId = new Map(files.map((file) => [file.id, file]));
    const current: Record<string, KnownFile> = {};
    let failed = 0;

    const candidates = findContentCandidates(files);
    const hashes = new Map<string, string>();
    for (const [index, { id, path }] of candidates.entries()) {
      this.scan = { running: true, step: 'content', done: index, total: candidates.length };
      try {
        const file = await this.getKnownFile(path, known[id]);
        file.hash ??= await hashImageContent(path);
        current[id] = file;
        hashes.set(id, file.hash);
      } catch (error) {
        failed++;
        this.logger.warn(`Repeated photos: could not read ${path}: ${(error as Error).message}`);
      }
    }

    const pairs = new Map<string, [string, string]>();
    const pictures = new Map<string, Promise<Uint8Array | null>>();
    for (let index = 0; index < files.length; index += BATCH_SIZE) {
      this.scan = { running: true, step: 'similar', done: index, total: files.length };
      const ids = files.slice(index, index + BATCH_SIZE).map(({ id }) => id);
      const near = await this.repeatsRepository.getLookalikes(ids, MAX_DISTANCE);
      const fresh = near.filter(([a, b]) => {
        const [first, second] = [byId.get(a), byId.get(b)];
        const [hash, otherHash] = [hashes.get(a), hashes.get(b)];
        const isSameContent = hash !== undefined && hash === otherHash;
        return first && second && !isSameContent && !pairs.has(`${a}/${b}`) && canBeSamePhoto(first, second);
      });
      const loaded = new Set(pictures.keys());
      const paths = await this.repeatsRepository.getPictures(
        [...new Set(fresh.flat())].filter((id) => !loaded.has(id)),
      );
      for (const [id, path] of paths) {
        pictures.set(
          id,
          this.readPicture(path).catch(() => null),
        );
      }
      for (const [a, b] of fresh) {
        const [first, second] = [await pictures.get(a), await pictures.get(b)];
        if (first && second && isSamePicture(first, second)) {
          pairs.set(`${a}/${b}`, [a, b]);
        }
      }
      if (pictures.size > PICTURE_CACHE) {
        pictures.clear();
      }
    }

    const groups = groupRepeats(files, hashes, pairs.values().toArray());
    const grouped = groups.flat();
    for (const [index, id] of grouped.entries()) {
      this.scan = { running: true, step: 'dates', done: index, total: grouped.length };
      const { path } = byId.get(id)!;
      try {
        const file = (current[id] ??= await this.getKnownFile(path, known[id]));
        file.hasDate ??= await this.readHasDate(path);
      } catch (error) {
        this.logger.warn(`Repeated photos: could not read the date of ${path}: ${(error as Error).message}`);
      }
    }

    const { dismissed } = await this.loadState();
    await this.saveState({ scannedAt: new Date().toISOString(), failed, groups, dismissed, files: current });
  }

  private async getKnownFile(path: string, known?: KnownFile): Promise<KnownFile> {
    const { size, mtimeMs } = await stat(path);
    return known && known.size === size && known.mtime === mtimeMs ? { ...known } : { size, mtime: mtimeMs };
  }

  async readPicture(path: string) {
    using bitmap = await this.mediaRepository.decodeImage(path, { profile: Colorspace.Srgb, strict: false });
    return toPicture(await bitmap.pixels({ steps: [], size: 256, fit: 'inside' }));
  }

  async readHasDate(path: string) {
    return !!firstDateTime(await this.metadataRepository.readTags(path));
  }

  async getGroups({ kind = 'identical', folders, offset = 0, limit = 20 }: RepeatQuery) {
    const [state, { root }, viewers] = await Promise.all([
      this.loadState(),
      this.folders.readTable(),
      this.folders.getViewers(),
    ]);
    const hashes = this.getHashes(state);
    const files = new Map<string, RepeatFile>();
    if (state.groups.length > 0) {
      for (const file of await this.repeatsRepository.getFiles(root)) {
        files.set(file.id, file);
      }
    }
    const getFolder = (path: string) => posix.relative(root, posix.dirname(path));

    const counts: Record<RepeatKind, number> = { identical: 0, smaller: 0, similar: 0 };
    const pairs = new Map<string, { folders: [string, string]; count: number }>();
    const matching: { ids: string[]; path: string }[] = [];
    for (const group of state.groups) {
      const present = group.map((id) => files.get(id)).filter((file) => file !== undefined);
      const ids = present.map(({ id }) => id);
      if (present.length < 2 || isDismissed(ids, state.dismissed)) {
        continue;
      }
      const groupKind = getRepeatKind(present, hashes);
      counts[groupKind]++;
      if (groupKind !== kind) {
        continue;
      }
      const places = [...new Set(present.map(({ path }) => getFolder(path)))].toSorted();
      for (const [index, first] of places.entries()) {
        for (const second of places.slice(index + 1)) {
          const key = `${first}\n${second}`;
          pairs.set(key, { folders: [first, second], count: (pairs.get(key)?.count ?? 0) + 1 });
        }
      }
      if (!folders || folders.every((folder) => places.includes(folder))) {
        matching.push({ ids, path: present[0].path });
      }
    }

    const page = matching.toSorted((a, b) => a.path.localeCompare(b.path)).slice(offset, offset + limit);
    const copies = await this.describe(
      root,
      page.flatMap(({ ids }) => ids),
      state,
      viewers,
    );
    const groups = page
      .map(({ ids }) => copies.filter(({ id }) => ids.includes(id)))
      .filter((group) => group.length > 1)
      .map((group) => ({
        copies: group.map((copy) => ({
          ...copy,
          folder: getFolder(copy.path),
          name: posix.basename(copy.path),
          isTemporary: isTemporaryFolder(copy.path),
          nameDate: getNameDate(copy.path),
        })),
        suggestion: suggestCopy(group, kind),
        conflicts: getConflicts(group),
      }));

    const ownerIds = new Set(copies.map(({ ownerId }) => ownerId));
    const users = await this.userRepository.getList();
    return {
      counts,
      total: matching.length,
      pairs: pairs
        .values()
        .toArray()
        .toSorted((a, b) => b.count - a.count)
        .slice(0, 200),
      groups,
      viewers: Object.fromEntries(
        [...ownerIds].map((ownerId) => [
          ownerId,
          users.filter(({ id }) => viewers.get(ownerId)?.has(id)).map(({ name }) => name),
        ]),
      ),
    };
  }

  private getHashes(state: RepeatState) {
    return new Map(
      Object.entries(state.files).flatMap(([id, { hash }]): [string, string][] => (hash ? [[id, hash]] : [])),
    );
  }

  private async describe(root: string, ids: string[], state: RepeatState, viewers: Map<string, Set<string>>) {
    const [rows, faces, tags] = await Promise.all([
      this.repeatsRepository.getCopies(ids),
      this.repeatsRepository.getFaces(ids),
      this.folders.metadataFileRepository.getTags(ids),
    ]);
    const listings = new Map<string, Promise<string[]>>();
    const copies: RepeatCopy[] = [];
    for (const row of rows) {
      const folder = posix.dirname(row.path);
      const listing = listings.get(folder) ?? readdir(folder).catch(() => []);
      listings.set(folder, listing);
      const names = await listing;
      const stem = posix.parse(row.path).name.toLowerCase();
      const own = faces.filter(({ assetId }) => assetId === row.id);
      copies.push({
        ...toFieldValues(row, state.files[row.id]?.hasDate ?? false),
        ownerId: row.ownerId,
        path: row.path,
        type: row.type,
        width: row.width,
        height: row.height,
        size: await stat(row.path)
          .then(({ size }) => size)
          .catch(() => 0),
        place: [row.city, row.country].filter(Boolean).join(', ') || null,
        camera: [row.make, row.model].filter(Boolean).join(' ') || null,
        tags: tags.filter(({ assetId }) => assetId === row.id).map(({ value }) => value),
        people: [...new Set(own.map(({ name }) => name).filter(Boolean))].toSorted((a, b) => a.localeCompare(b)),
        hasRaw: names.some((name) => isRawFile(name) && posix.parse(name).name.toLowerCase() === stem),
        hasMotion: !!row.livePhotoVideoId,
        isForwarded: isForwardedName(row.path),
        viewers: viewers.get(row.ownerId)?.size ?? 0,
      });
    }
    return copies;
  }

  async dismiss(body: unknown) {
    const { ids } = (body ?? {}) as { ids?: unknown };
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 1000 || ids.some((id) => typeof id !== 'string')) {
      throw new BadRequestException('Expected the photos to keep');
    }
    const state = await this.loadState();
    await this.saveState({ ...state, dismissed: [...state.dismissed, ids as string[]] });
    return { dismissed: ids.length };
  }

  async resolve(auth: AuthDto, body: unknown) {
    let choices: RepeatChoice[];
    let batch: string | undefined;
    try {
      choices = parseChoices(body);
      batch = parseBatch(body);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    if (this.isResolving) {
      throw new ConflictException('Other repeated photos are still being removed. Wait for them to finish');
    }
    this.isResolving = true;
    try {
      return await this.resolveChoices(auth, choices, batch);
    } finally {
      this.isResolving = false;
    }
  }

  private async resolveChoices(auth: AuthDto, choices: RepeatChoice[], requested?: string) {
    const { root } = await this.folders.readTable();
    const state = await this.loadState();
    const at = new Date().toISOString();
    const batch = requested ?? toTrashName(at);
    const trash = posix.join(this.trashFolder, toTrashName(at));
    const before: AssetSnapshot[] = [];
    const items: RepeatItem[] = [];
    const skipped: RepeatSkip[] = [];
    const moves = new Map<string, string[]>();
    const owners = new Set<string>();
    let folder = '';
    let ownerId = '';

    try {
      for (const choice of choices) {
        const { keepId } = choice;
        const rows = await this.repeatsRepository.getCopies([keepId, ...choice.removeIds]);
        const keep = rows.find(({ id }) => id === keepId);
        const removed = choice.removeIds.map((id) => rows.find((row) => row.id === id)).filter((row) => !!row);
        if (!keep || removed.length !== choice.removeIds.length) {
          skipped.push({ keepId, reason: 'missing' });
          continue;
        }
        const problem = await this.findProblem(state, root, keep, removed);
        if (problem) {
          skipped.push({ keepId, reason: problem });
          continue;
        }

        const [snapshot] = await this.folders.snapshotAssets(keep.ownerId, [keepId], { withTags: true });
        const item: RepeatItem = {
          keepId,
          removed: [],
          fields: [],
          tags: [],
          assigned: [],
          copiedFaces: [],
          albums: [],
        };
        before.push(snapshot);
        items.push(item);
        folder ||= posix.relative(root, posix.dirname(keep.path));
        ownerId ||= keep.ownerId;
        owners.add(keep.ownerId);
        try {
          await this.keepData(root, keep, removed, snapshot, choice, item);
          for (const row of removed) {
            item.removed.push(...(await this.removeCopy(root, trash, row)));
            owners.add(row.ownerId);
          }
        } catch (error) {
          this.logger.error(
            `Repeated photos: could not remove the copies of ${keep.path}: ${(error as Error).message}`,
          );
          skipped.push({ keepId, reason: 'failed' });
          continue;
        }
        const target = removed.find(({ id }) => id === choice.folderOf);
        if (!target || posix.dirname(target.path) === posix.dirname(keep.path)) {
          continue;
        }
        const destination = posix.relative(root, posix.dirname(target.path));
        moves.set(destination, [...(moves.get(destination) ?? []), keepId]);
      }
    } finally {
      if (items.length > 0) {
        const change: RepeatBody = { folder, trash, items, batch };
        await this.folders.appendChange({
          at,
          userId: auth.user.id,
          email: auth.user.email,
          ownerId,
          method: REPEAT_METHOD,
          path: '',
          body: change,
          before,
        });
      }
    }

    const removedIds = items.flatMap((item) => item.removed.map(({ id }) => id));
    if (removedIds.length > 0) {
      await this.eventRepository.emit('AssetTrashAll', { assetIds: removedIds, userId: auth.user.id });
    }
    for (const [folder, assetIds] of moves) {
      await this.folders.moveAssets(auth, { assetIds, folder }, batch);
    }
    await this.notify(auth, owners);
    return { removed: items.reduce((total, item) => total + item.removed.length, 0), skipped };
  }

  /** Reads the files again right before removing anything: they may have changed since the search */
  private async findProblem(
    state: RepeatState,
    root: string,
    keep: RepeatRow,
    removed: RepeatRow[],
  ): Promise<RepeatSkip['reason'] | undefined> {
    const group = state.groups.find((ids) => ids.includes(keep.id));
    const rows = [keep, ...removed];
    if (rows.some(({ id, path }) => !group?.includes(id) || !path.startsWith(`${root}/`))) {
      return 'not-repeated';
    }
    for (const { path } of rows) {
      const found = await stat(path).catch(() => null);
      if (!found?.isFile() || found.size === 0) {
        return 'missing';
      }
    }
    const wanted = state.files[keep.id]?.hash;
    const identical = removed.filter(({ id }) => wanted && state.files[id]?.hash === wanted);
    if (identical.length === 0) {
      return;
    }
    try {
      const content = await hashImageContent(keep.path);
      for (const { path } of identical) {
        if ((await hashImageContent(path)) !== content) {
          return 'changed';
        }
      }
    } catch {
      return 'changed';
    }
  }

  /** Gives the kept photo what only the removed copies have */
  private async keepData(
    root: string,
    keep: RepeatRow,
    removed: RepeatRow[],
    snapshot: AssetSnapshot,
    choice: RepeatChoice,
    item: RepeatItem,
  ) {
    const values = await Promise.all(
      [keep, ...removed].map(async (row) => toFieldValues(row, await this.readHasDate(row.path).catch(() => false))),
    );
    const [keepValues, ...removedValues] = values;
    const fields = planFields(keepValues, removedValues, choice.values);
    const exif: Record<string, unknown> = {};
    for (const [field, sourceId] of Object.entries(fields) as [RepeatItem['fields'][number], string][]) {
      const source = values.find(({ id }) => id === sourceId)!;
      Object.assign(exif, getUndoExif(source, [field]));
      item.fields.push(field);
    }
    const [keepDate, ...removedDates] = [keep, ...removed].map(({ path }, index) => ({ ...values[index], path }));
    const nameDate = planNameDate(keepDate, removedDates);
    if (nameDate) {
      Object.assign(exif, { dateTimeOriginal: new Date(nameDate), timeZone: 'UTC' });
      item.fields.push('dateTimeOriginal');
    }
    item.isDateFree = item.fields.includes('dateTimeOriginal') && !keep.lockedProperties?.includes('dateTimeOriginal');
    if (item.fields.length > 0) {
      await this.assetRepository.upsertExif({
        exif: updateLockedColumns({ assetId: keep.id, ...exif }),
        lockedPropertiesBehavior: 'append',
      });
      await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id: keep.id } });
    }

    const tags = new Set<string>();
    for (const { id } of removed) {
      for (const value of await this.folders.getTagValues(id)) {
        if (!snapshot.tags?.includes(value)) {
          tags.add(value);
        }
      }
    }
    if (tags.size > 0) {
      item.tags = [...tags];
      await this.folders.applyTagValues(keep.ownerId, [keep.id], item.tags, []);
    }

    await this.keepFaces(keep, removed, item);

    item.albums.push(...(await this.keepAlbums(root, keep, removed)));
  }

  /** Puts the kept photo in the albums of the removed copies, except those of their folders */
  async keepAlbums(root: string, keep: RepeatRow, removed: RepeatRow[]): Promise<string[]> {
    const added: string[] = [];
    const albums = await this.repeatsRepository.getAlbums([keep.id, ...removed.map(({ id }) => id)]);
    const own = new Set(albums.filter(({ assetId }) => assetId === keep.id).map(({ id }) => id));
    for (const { assetId, id, name, ownerId } of albums) {
      const source = removed.find((row) => row.id === assetId);
      const isFolderAlbum = ownerId === source?.ownerId && name === getAlbumName(root, posix.dirname(source.path));
      if (!source || isFolderAlbum || own.has(id)) {
        continue;
      }
      own.add(id);
      await this.albumRepository.addAssetIds(id, [keep.id]);
      added.push(id);
    }
    return added;
  }

  private async keepFaces(keep: RepeatRow, removed: RepeatRow[], item: RepeatItem) {
    const sources = removed.filter((row) => hasSameShape(row, keep));
    const faces = await this.repeatsRepository.getFaces([keep.id, ...sources.map(({ id }) => id)]);
    const plan = planFaces(
      faces.filter(({ assetId }) => assetId === keep.id),
      faces.filter(({ assetId }) => assetId !== keep.id),
    );
    const named: { id: string; personGroupId: string; ownerId: string }[] = [];
    for (const step of plan.assign) {
      await this.folders.faceRepository.assign(step.faceId, step.personGroupId);
      item.assigned.push(step);
      const source = faces.find(
        ({ assetId, personGroupId }) => assetId !== keep.id && personGroupId === step.personGroupId,
      );
      named.push({
        id: step.faceId,
        personGroupId: step.personGroupId,
        ownerId: this.getOwner(sources, source?.assetId),
      });
    }
    for (const face of plan.copy) {
      const id = await this.repeatsRepository.copyFace(face.id, keep.id);
      item.copiedFaces.push(id);
      named.push({ id, personGroupId: face.personGroupId!, ownerId: this.getOwner(sources, face.assetId) });
    }
    for (const { id, personGroupId, ownerId } of named) {
      await this.folders.ensureFacePeople(ownerId, keep.ownerId, [{ id, personGroupId }]);
    }
    if (named.length > 0) {
      await this.folders.shareUnitPeople(keep.ownerId);
    }
  }

  private getOwner(rows: RepeatRow[], id?: string) {
    return rows.find((row) => row.id === id)!.ownerId;
  }

  /** Moves a photo to the trash of the folders, with its .xmp and its motion video. Its RAW file stays */
  async removeCopy(root: string, trash: string, row: RepeatRow): Promise<RemovedCopy[]> {
    const removed = [await this.moveToTrash(root, trash, row)];
    if (!row.livePhotoVideoId) {
      return removed;
    }
    const motion = await this.repeatsRepository.getMotionPart(row.livePhotoVideoId);
    if (motion.uses === 1 && motion.libraryId && motion.path.startsWith(`${root}/`)) {
      try {
        removed.push(await this.moveToTrash(root, trash, { ...motion, sidecarPath: null }));
      } catch (error) {
        this.logger.warn(`Repeated photos: the motion part ${motion.path} stays: ${(error as Error).message}`);
      }
    }
    return removed;
  }

  private async moveToTrash(
    root: string,
    trash: string,
    { id, libraryId, path, sidecarPath }: Pick<RepeatRow, 'id' | 'libraryId' | 'path' | 'sidecarPath'>,
  ): Promise<RemovedCopy> {
    const target = posix.join(trash, posix.relative(root, path));
    const files: RemovedFile[] = [];
    let sidecarTarget: string | null = null;
    try {
      await this.moveFile(path, target);
      files.push({ from: path, to: target });
      // The .xmp of a RAW file belongs to the RAW file, which stays
      for (const sidecar of new Set([`${path}.xmp`, ...(sidecarPath ? [sidecarPath] : [])])) {
        if (isRawSidecar(sidecar, path) || !(await this.storageRepository.checkFileExists(sidecar))) {
          continue;
        }
        const to = posix.join(trash, posix.relative(root, sidecar));
        await this.moveFile(sidecar, to);
        files.push({ from: sidecar, to });
        if (sidecar === sidecarPath) {
          sidecarTarget = to;
        }
      }
      await this.repeatsRepository.trash(id, {
        originalPath: target,
        checksum: this.getChecksum(target),
        sidecarPath: sidecarTarget,
      });
    } catch (error) {
      for (const { from, to } of files) {
        await this.moveFile(to, from);
      }
      throw error;
    }
    return { id, libraryId: libraryId!, path, sidecarPath: sidecarTarget && (sidecarPath ?? null), files };
  }

  private getChecksum(path: string) {
    return this.cryptoRepository.hashSha1(`path:${path}`);
  }

  /** The trash may be on another volume, where moving is copying: the dates of the file have to survive */
  async moveFile(source: string, target: string) {
    const { atime, mtime } = await stat(source);
    await this.folders.moveFile(source, target);
    await utimes(target, atime, mtime);
  }

  async notify(auth: AuthDto, owners: Set<string>) {
    this.folders.scheduleAlbumRefresh();
    const viewers = await this.folders.getViewers();
    const userIds = new Set([auth.user.id, ...owners]);
    for (const ownerId of owners) {
      for (const userId of viewers.get(ownerId) ?? []) {
        userIds.add(userId);
      }
    }
    this.resourceRepository.send({
      userIds: [...userIds],
      changed: [Resource.assets(), Resource.albums(), Resource.people(), Resource.tags(), FOLDER_VIEW_RESOURCE],
    });
  }

  async undo(auth: AuthDto, change: ChangeSummary) {
    const { items } = change.body as RepeatBody;
    const copies = items.flatMap(({ removed }) => removed);
    const { restored, ownerIds: owners } =
      copies.length > 0 ? await this.restoreCopies(copies) : { restored: [], ownerIds: new Set<string>() };
    if (restored.length === 0 && copies.length > 0) {
      throw new BadRequestException('The photos could not be put back, see the server log');
    }

    for (const item of items) {
      const snapshot = change.before.find(({ id }) => id === item.keepId);
      const ownerId = snapshot && (await this.restoreKept(item, snapshot));
      if (ownerId) {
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
    if (restored.length > 0) {
      await this.eventRepository.emit('AssetRestoreAll', { assetIds: restored, userId: auth.user.id });
    }
    await this.notify(auth, owners);
    return { restored: restored.length };
  }

  /** Takes what the removed copies gave to the kept photo. Returns its owner */
  async restoreKept(item: RepeatItem, snapshot: AssetSnapshot) {
    const keep = await this.assetRepository.getById(item.keepId);
    if (!keep) {
      return;
    }
    await this.takeDataBack(keep.ownerId, item, snapshot);
    if (item.isDateFree && !(await this.isDateWritten(keep.originalPath))) {
      await this.assetRepository.unlockProperties(keep.id, ['dateTimeOriginal', 'timeZone']);
    }
    return keep.ownerId;
  }

  /** Puts files of the trash back in their folders, and their photos with all their data */
  async restoreCopies(copies: RemovedCopy[]): Promise<{ restored: string[]; failed: number; ownerIds: Set<string> }> {
    const present = [];
    for (const copy of copies) {
      if (await this.storageRepository.checkFileExists(copy.files[0].to)) {
        present.push(copy);
      }
    }
    if (present.length === 0) {
      throw new BadRequestException('The removed photos are no longer in the trash');
    }

    const ownerIds = new Set<string>();
    const trashed = await this.repeatsRepository.getTrashed(present.map(({ id }) => id));
    const restored: string[] = [];
    for (const copy of present) {
      const row = trashed.find(({ id }) => id === copy.id);
      try {
        const files = await this.restoreFiles(copy);
        if (row) {
          await this.repeatsRepository.restore(copy.id, {
            originalPath: files.path,
            checksum: this.getChecksum(files.path),
            sidecarPath: files.sidecarPath,
          });
          ownerIds.add(row.ownerId);
        } else {
          await this.jobRepository.queue({
            name: JobName.LibrarySyncFiles,
            data: { libraryId: copy.libraryId, paths: [files.path] },
          });
        }
        restored.push(copy.id);
      } catch (error) {
        this.logger.error(`Folder trash: could not restore ${copy.path}: ${(error as Error).message}`);
      }
    }
    return { restored, failed: present.length - restored.length, ownerIds };
  }

  private async isDateWritten(path: string) {
    return (
      (await this.storageRepository.checkFileExists(`${path}.xmp`)) || (await this.readHasDate(path).catch(() => true))
    );
  }

  private async restoreFiles({ path, sidecarPath, files }: RemovedCopy) {
    const folder = posix.dirname(path);
    await mkdir(folder, { recursive: true });
    const name = getFreeFileName(posix.basename(path), new Set(await readdir(folder)));
    const target = posix.join(folder, name);
    let sidecarTarget: string | null = null;
    for (const { from, to } of files) {
      if (from === path) {
        await this.moveFile(to, target);
        continue;
      }
      const sidecar = `${target}.xmp`;
      if (await this.storageRepository.checkFileExists(sidecar)) {
        this.logger.warn(`Repeated photos: ${sidecar} already exists, ${to} stays in the trash`);
        continue;
      }
      await this.moveFile(to, sidecar);
      if (from === sidecarPath) {
        sidecarTarget = sidecar;
      }
    }
    return { path: target, sidecarPath: sidecarTarget };
  }

  private async takeDataBack(ownerId: string, item: RepeatItem, snapshot: AssetSnapshot) {
    const { keepId, fields, tags, assigned, copiedFaces, albums } = item;
    if (fields.length > 0) {
      await this.assetRepository.upsertExif({
        exif: updateLockedColumns({ assetId: keepId, ...getUndoExif(snapshot, fields) }),
        lockedPropertiesBehavior: 'append',
      });
      await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id: keepId } });
    }
    if (tags.length > 0) {
      await this.folders.applyTagValues(ownerId, [keepId], [], tags);
    }
    for (const { faceId, previous } of assigned) {
      await this.folders.faceRepository.assign(faceId, previous);
    }
    for (const faceId of copiedFaces) {
      await this.folders.faceRepository.remove(faceId);
    }
    for (const albumId of albums) {
      await this.albumRepository.removeAssetIds(albumId, [keepId]);
    }
  }
}

export type RepeatQuery = { kind?: RepeatKind; folders?: [string, string]; offset?: number; limit?: number };

const isKind = (value: unknown): value is RepeatKind =>
  ['identical', 'smaller', 'similar'].includes(value as RepeatKind);

const toCount = (value: unknown, fallback: number) => {
  const count = Number(value ?? fallback);
  return Number.isSafeInteger(count) && count >= 0 ? count : fallback;
};

export const parseRepeatQuery = (query: Record<string, unknown>): RepeatQuery => {
  const { kind, first, second, offset, limit } = query;
  return {
    kind: isKind(kind) ? kind : 'identical',
    folders: typeof first === 'string' && typeof second === 'string' ? [first, second] : undefined,
    offset: toCount(offset, 0),
    limit: Math.min(toCount(limit, 20), PAGE_LIMIT),
  };
};

export const toFieldValues = (row: RepeatRow, hasFileDate: boolean) => ({
  id: row.id,
  hasFileDate: hasFileDate || !!row.lockedProperties?.includes('dateTimeOriginal'),
  dateTimeOriginal: row.dateTimeOriginal ? new Date(row.dateTimeOriginal as unknown as string).toISOString() : null,
  timeZone: row.timeZone ?? null,
  latitude: row.latitude ?? null,
  longitude: row.longitude ?? null,
  description: row.description ?? null,
  rating: row.rating ?? null,
});
