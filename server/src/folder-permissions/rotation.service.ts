import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { stat, utimes } from 'node:fs/promises';
import { OnEvent } from 'src/decorators.js';
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType, AssetVisibility, ExifOrientation, ImmichWorker, JobName } from 'src/enum.js';
import { ChangeSummary, REDO_METHOD, UNDO_METHOD, summarizeChanges } from 'src/folder-permissions/change-log.js';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { isRawFile } from 'src/folder-permissions/raw-files.js';
import {
  Box,
  ROTATE_METHOD,
  ROTATION_TAGS,
  RotationBody,
  RotationSkipReason,
  UnsupportedRotationError,
  getOppositeTurn,
  getOverlap,
  getTurnBelow,
  isRotationAngle,
  planImageRotation,
  rotateOrientation,
  rotateVideoFile,
  toTurn,
} from 'src/folder-permissions/rotation.js';
import { FolderRotationRepository, RotatedFile, RotationAsset } from 'src/folder-permissions/rotation.repository.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import { JobItem } from 'src/types.js';
import { handlePromiseError, isFacialRecognitionEnabled } from 'src/utils/misc.js';

export const ROTATION_WAIT_MS = 15_000;

export type RotationSkip = { id: string; reason: RotationSkipReason };

export type RotationResult = { running: boolean; rotated: number; skipped: RotationSkip[] };

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

@Injectable()
export class FolderRotationService extends BaseService {
  private queue: Promise<unknown> = Promise.resolve();
  private faceQueue: Promise<unknown> = Promise.resolve();
  private restoring = new Set<string>();

  @Inject(FolderPermissionsService)
  folders!: FolderPermissionsService;

  @Inject(FolderMetadataService)
  metadataWriter!: FolderMetadataService;

  @Inject(FolderRotationRepository)
  rotationRepository!: FolderRotationRepository;

  @Inject(FolderExifRepository)
  exifFileRepository!: FolderExifRepository;

  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  onAppBootstrap() {
    this.folders.restoreRotation = (auth, change, undo) => this.restore(auth, change, undo);
  }

  @OnEvent({ name: 'AppShutdown' })
  async onShutdown() {
    await this.queue;
  }

  @OnEvent({ name: 'JobSuccess', workers: [ImmichWorker.Microservices] })
  onJobSuccess({ job }: ArgOf<'JobSuccess'>) {
    if (job.name === JobName.AssetGenerateThumbnails && job.data.source === 'edit') {
      handlePromiseError(this.finish(job.data.id), this.logger);
    }
  }

  async rotate(auth: AuthDto, body: unknown): Promise<RotationResult> {
    const { assetIds, angle, mirror } = (body ?? {}) as Record<string, unknown>;
    if (
      (mirror === true ? angle !== undefined : mirror !== undefined || !isRotationAngle(angle)) ||
      !Array.isArray(assetIds) ||
      assetIds.length === 0 ||
      assetIds.length > 1000 ||
      assetIds.some((id) => typeof id !== 'string' || !UUID.test(id))
    ) {
      throw new BadRequestException('Expected up to 1000 photos and an angle of 90, 180 or 270, or to mirror them');
    }

    const change = (mirror ? { mirror } : { angle }) as Omit<RotationBody, 'assetIds'>;
    const turn = toTurn(change);
    const ids = [...new Set(assetIds as string[])];
    const assets = await this.rotationRepository.getAssets(ids);
    const editable = await this.folders.getEditableOwnerIds(auth.user.id);
    if (assets.some(({ ownerId }) => ownerId !== auth.user.id && !editable.has(ownerId))) {
      throw new ForbiddenException('You cannot edit this folder');
    }
    await this.requireIdleFiles();

    const skipped: RotationSkip[] = [];
    const rotatable: string[] = [];
    for (const id of ids) {
      const reason = await this.getSkipReason(
        assets.find((asset) => asset.id === id),
        turn,
      );
      if (reason) {
        skipped.push({ id, reason });
      } else {
        rotatable.push(id);
      }
    }
    if (rotatable.length === 0) {
      return { running: false, rotated: 0, skipped };
    }

    const work = this.enqueue(async () => {
      const { rotatedIds, failedIds } = await this.rotateAssets(rotatable, () => turn);
      if (rotatedIds.length > 0) {
        const rotated = new Set(rotatedIds);
        await this.folders.appendChange({
          at: new Date().toISOString(),
          userId: auth.user.id,
          email: auth.user.email,
          ownerId: assets.find(({ id }) => rotated.has(id))!.ownerId,
          method: ROTATE_METHOD,
          path: '',
          body: { ...change, assetIds: rotatedIds },
          before: [],
        });
      }
      return {
        running: false,
        rotated: rotatedIds.length,
        skipped: [...skipped, ...failedIds.map((id) => ({ id, reason: 'failed' as const }))],
      };
    });
    return this.waitFor(work, { running: true, rotated: rotatable.length, skipped });
  }

  /** Undoes a rotation or, when it was undone, does it again. Later rotations of the same photos stay */
  async restore(auth: AuthDto, change: ChangeSummary, undo?: ChangeSummary): Promise<{ restored: number }> {
    const { angle, mirror } = change.body as RotationBody;
    const { assetIds } = (undo ?? change).body as RotationBody;
    if (this.restoring.has(change.at)) {
      throw new ConflictException('This change is still being undone');
    }
    await this.requireIdleFiles();
    this.restoring.add(change.at);
    const work = this.enqueue(async () => {
      const turn = toTurn({ angle, mirror });
      const later = await this.getLaterTurns(change.at);
      const { rotatedIds } = await this.rotateAssets(assetIds, (id) =>
        getTurnBelow(undo ? turn : getOppositeTurn(turn), later.get(id) ?? []),
      );
      if (rotatedIds.length === 0) {
        throw new BadRequestException('The photos could not be rotated, see the server log');
      }
      const body: RotationBody = { ...(mirror ? { mirror } : { angle }), assetIds: rotatedIds };
      await this.folders.appendChange({
        at: new Date().toISOString(),
        userId: auth.user.id,
        email: auth.user.email,
        ownerId: change.ownerId,
        method: undo ? REDO_METHOD : UNDO_METHOD,
        path: '',
        body,
        before: [],
        ...(undo ? { redoOf: change.at } : { undoOf: change.at }),
      });
      return { restored: rotatedIds.length };
    }).finally(() => this.restoring.delete(change.at));
    return this.waitFor(work, { restored: assetIds.length });
  }

  /** The rotations after a change that are still there, by photo */
  private async getLaterTurns(at: string) {
    const changes = summarizeChanges(await this.folders.readChanges());
    const later = new Map<string, ExifOrientation[]>();
    for (const { fields, undone, body } of changes.slice(changes.findIndex((change) => change.at === at) + 1)) {
      if (undone || !fields.includes('rotation')) {
        continue;
      }
      const { assetIds, ...change } = body as RotationBody;
      for (const id of assetIds) {
        later.set(id, [...(later.get(id) ?? []), toTurn(change)]);
      }
    }
    return later;
  }

  private async requireIdleFiles() {
    const { running } = await this.metadataWriter.getStatus();
    if (running) {
      throw new ConflictException('The data of the photos is being written into the files. Try again when it finishes');
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const work = this.queue.then(task);
    this.queue = work.catch(() => {});
    return work;
  }

  /** Many photos take longer than a browser waits, so they go on after the answer */
  private async waitFor<T>(work: Promise<T>, pending: T): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'pending'>((resolve) => {
      timer = setTimeout(() => resolve('pending'), ROTATION_WAIT_MS);
    });
    const result = await Promise.race([work, timeout]).finally(() => clearTimeout(timer));
    if (result === 'pending') {
      handlePromiseError(work, this.logger);
      return pending;
    }
    return result as T;
  }

  private async getSkipReason(
    asset: RotationAsset | undefined,
    turn: ExifOrientation,
  ): Promise<RotationSkipReason | undefined> {
    if (!asset) {
      return 'missing';
    }
    if (!asset.libraryId) {
      return 'own';
    }
    if (asset.isEdited) {
      return 'edited';
    }
    try {
      await this.rotateFile(asset, turn, { dryRun: true });
    } catch (error) {
      if (error instanceof UnsupportedRotationError) {
        return 'format';
      }
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return 'missing';
      }
      this.logger.warn(`Folder rotation: could not read ${asset.originalPath}: ${(error as Error).message}`);
      return 'failed';
    }
  }

  private async rotateAssets(ids: string[], getTurn: (id: string) => ExifOrientation) {
    const assets = await this.rotationRepository.getAssets(ids);
    const rotatedIds: string[] = [];
    const ownerIds = new Set<string>();
    for (const asset of assets) {
      const turn = getTurn(asset.id);
      try {
        await this.requireIdleFiles();
        await this.rotateAsset(asset, turn);
      } catch (error) {
        this.logger.error(`Folder rotation: could not rotate ${asset.originalPath}: ${(error as Error).message}`);
        continue;
      }
      rotatedIds.push(asset.id);
      ownerIds.add(asset.ownerId);
      await this.rotateMotion(asset, turn);
      await this.jobRepository.queue({ name: JobName.AssetGenerateThumbnails, data: { id: asset.id, source: 'edit' } });
    }
    this.resourceRepository.send({ userIds: [...ownerIds], changed: [Resource.faces()] });
    const done = new Set(rotatedIds);
    return { rotatedIds, failedIds: ids.filter((id) => !done.has(id)) };
  }

  private async rotateAsset(asset: RotationAsset, turn: ExifOrientation) {
    const { atime, mtime } = await stat(asset.originalPath);
    const { orientation } = await this.rotateFile(asset, turn);
    try {
      await this.rotateSidecar(asset, orientation);
      // A second later: backups notice the change, and photos without a date stay where they were
      await utimes(asset.originalPath, atime, new Date(mtime.getTime() + 1000));
      const { size, mtime: modifiedAt } = await stat(asset.originalPath);
      const rotated: RotatedFile = { orientation, size, modifiedAt };
      await this.rotationRepository.saveRotation(asset.id, turn, rotated);
    } catch (error) {
      const previous = await this.rotateFile(asset, getOppositeTurn(turn));
      await this.rotateSidecar(asset, previous.orientation);
      await utimes(asset.originalPath, atime, mtime);
      throw error;
    }
    await this.rotateEncodedVideo(asset, turn);
  }

  private async rotateFile(asset: RotationAsset, turn: ExifOrientation, options: { dryRun?: boolean } = {}) {
    if (asset.type === AssetType.Video) {
      const { orientation } = await rotateVideoFile(asset.originalPath, turn, options);
      return { orientation: orientation ?? rotateOrientation(asset.orientation, turn) };
    }

    await stat(asset.originalPath);
    if (isRawFile(asset.originalPath)) {
      throw new UnsupportedRotationError('RAW files are never changed');
    }
    const plan = planImageRotation(await this.exifFileRepository.read(asset.originalPath, ROTATION_TAGS), turn);
    if (!options.dryRun) {
      await this.exifFileRepository.write(asset.originalPath, plan.tags);
      const written = await this.exifFileRepository.read(asset.originalPath, ROTATION_TAGS);
      for (const [tag, value] of Object.entries(plan.tags)) {
        if ([written[tag.replace('#', '')]].flat().some((current) => Number(current) !== value)) {
          throw new Error(`${tag} was not written`);
        }
      }
    }
    return { orientation: plan.orientation };
  }

  /** What the .xmp says wins over the photo, so it cannot keep the old orientation */
  private async rotateSidecar({ sidecarPath }: RotationAsset, orientation: number) {
    if (!sidecarPath || !(await this.storageRepository.checkFileExists(sidecarPath))) {
      return;
    }
    const tags = await this.exifFileRepository.read(sidecarPath, ['XMP-tiff:Orientation']);
    if (tags['XMP-tiff:Orientation'] !== undefined) {
      await this.exifFileRepository.write(sidecarPath, { 'XMP-tiff:Orientation#': orientation });
    }
  }

  private async rotateEncodedVideo({ id, encodedVideoPath }: RotationAsset, turn: ExifOrientation) {
    if (!encodedVideoPath) {
      return;
    }
    try {
      await rotateVideoFile(encodedVideoPath, turn);
    } catch (error) {
      this.logger.warn(`Folder rotation: ${encodedVideoPath} is made again: ${(error as Error).message}`);
      await this.jobRepository.queue({ name: JobName.AssetEncodeVideo, data: { id } });
    }
  }

  private async rotateMotion({ livePhotoVideoId }: RotationAsset, turn: ExifOrientation) {
    if (!livePhotoVideoId) {
      return;
    }
    const [motion] = await this.rotationRepository.getAssets([livePhotoVideoId]);
    if (!motion) {
      return;
    }
    try {
      await this.rotateAsset(motion, turn);
    } catch (error) {
      this.logger.warn(`Folder rotation: could not rotate ${motion.originalPath}: ${(error as Error).message}`);
    }
  }

  /** Once the new thumbnails are ready */
  async finish(id: string) {
    const owner = await this.assetRepository.getById(id);
    if (!owner) {
      return;
    }
    const { ownerId } = owner;
    const [asset] = await this.assetRepository.getByIdsWithAllRelationsButStacks([id], ownerId);
    if (asset) {
      this.websocketRepository.clientSend(
        'on_asset_update',
        ownerId,
        mapAsset(asset, { auth: { user: { id: ownerId } } as AuthDto }),
      );
    }
    const people = await this.rotationRepository.getPicturedPeople(id);
    await this.jobRepository.queueAll([
      ...people.map((data): JobItem => ({ name: JobName.PersonGenerateThumbnail, data })),
      { name: JobName.SmartSearch, data: { id } },
      { name: JobName.Ocr, data: { id } },
    ]);
    // One by one: after rotating hundreds of photos, machine learning would get all of them at once
    const search = this.faceQueue.then(() => this.findNewFaces(id));
    this.faceQueue = search.catch(() => {});
    await search;
  }

  /**
  Faces are found better once the photo is upright. The detection of Immich also drops the faces that it does not find
  again, with their names, so here they are only added.
  */
  private async findNewFaces(id: string) {
    const { machineLearning } = await this.getConfig({ withCache: true });
    const asset = await this.assetJobRepository.getForDetectFacesJob(id);
    if (!isFacialRecognitionEnabled(machineLearning) || !asset?.previewFile) {
      return;
    }
    if (asset.visibility === AssetVisibility.Hidden) {
      return;
    }
    const { imageHeight, imageWidth, faces } = await this.machineLearningRepository.detectFaces(
      asset.previewFile.path,
      machineLearning.facialRecognition,
    );
    const known = await this.rotationRepository.getFaceBoxes(id);
    const found = faces
      .map(({ boundingBox, embedding }) => ({
        id: this.cryptoRepository.randomUUID(),
        embedding,
        box: { ...boundingBox, imageWidth, imageHeight } as Box,
      }))
      .filter(({ box }) => known.every((face) => getOverlap(face, box) <= 0.5));
    if (found.length === 0) {
      return;
    }
    await this.personRepository.refreshFaces(
      found.map(({ id: faceId, box }) => ({
        id: faceId,
        assetId: id,
        imageWidth,
        imageHeight,
        boundingBoxX1: box.x1,
        boundingBoxY1: box.y1,
        boundingBoxX2: box.x2,
        boundingBoxY2: box.y2,
      })),
      [],
      found.map(({ id: faceId, embedding }) => ({ faceId, embedding })),
    );
    await this.jobRepository.queueAll([
      { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
      ...found.map((face): JobItem => ({ name: JobName.FacialRecognition, data: { id: face.id } })),
    ]);
  }
}
