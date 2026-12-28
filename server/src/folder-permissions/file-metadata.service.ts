import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { OnEvent } from 'src/decorators.js';
import { AssetFileType, ImmichWorker, JobName, QueueName } from 'src/enum.js';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import {
  FieldHashes,
  FieldValues,
  FileBaseline,
  ForeignData,
  MetadataField,
  MetadataTarget,
  getFieldValues,
  getFileBaseline,
  getImmichSidecar,
  getMetadataTarget,
  getPersonTags,
  getUnreadBaseline,
  getWritePath,
  isEmbedded,
  isUntouched,
  planFileMetadata,
} from 'src/folder-permissions/file-metadata.js';
import { FolderMetadataRepository, MetadataAssetRow } from 'src/folder-permissions/file-metadata.repository.js';
import {
  FOLDER_PERMISSIONS_FILE,
  FOLDER_PERMISSIONS_TRASH,
} from 'src/folder-permissions/folder-permissions.service.js';
import { BaseService } from 'src/services/base.service.js';
import { firstDateTime } from 'src/services/metadata.service.js';
import { updateLockedColumns } from 'src/utils/database.js';
import { handlePromiseError } from 'src/utils/misc.js';

export const FOLDER_METADATA_CRON = process.env.FOLDER_METADATA_CRON ?? '0 5 * * *';
export const FOLDER_METADATA_DIR = process.env.FOLDER_METADATA_DIR ?? '/data/folder-permissions';

const BATCH_SIZE = 200;
const SAMPLE_LIMIT = 50;
const ERROR_LIMIT = 20;
const LOCK_STALE_MS = 6 * 60 * 60 * 1000;
const SAVE_INTERVAL_MS = 30_000;
const legacyTarget = (target: MetadataTarget) => (target === MetadataTarget.Video ? MetadataTarget.Sidecar : target);

const BUSY_QUEUES = [
  QueueName.MetadataExtraction,
  QueueName.ThumbnailGeneration,
  QueueName.FaceDetection,
  QueueName.FacialRecognition,
  QueueName.Sidecar,
  QueueName.Library,
  QueueName.StorageTemplateMigration,
  QueueName.VideoConversion,
];

export type MetadataRunMode = 'nightly' | 'manual';

export type MetadataSample = {
  path: string;
  fields: MetadataField[];
  removeSidecar: boolean;
  personTags: string[];
};

export type MetadataCounts = {
  checked: number;
  written: number;
  sidecarsRemoved: number;
  personTagsRemoved: number;
  failed: number;
};

export type MetadataRunStatus = MetadataCounts & {
  state: 'idle' | 'running' | 'finished' | 'stopped-busy' | 'failed';
  mode?: MetadataRunMode;
  startedAt?: string;
  finishedAt?: string;
  errors: string[];
};

export type MetadataPreview = MetadataCounts & {
  busy: boolean;
  running: boolean;
  samples: MetadataSample[];
};

type StoredHashes = FieldHashes & { target?: MetadataTarget; foreign?: ForeignData };
type MetadataState = { assets: Record<string, StoredHashes> };

type AssetOutcome = { sample: MetadataSample | null; failed?: string };

const emptyCounts = (): MetadataCounts => ({
  checked: 0,
  written: 0,
  sidecarsRemoved: 0,
  personTagsRemoved: 0,
  failed: 0,
});

@Injectable()
export class FolderMetadataService extends BaseService {
  folder = FOLDER_METADATA_DIR;
  trashFolder = FOLDER_PERMISSIONS_TRASH;

  @Inject(FolderMetadataRepository)
  metadataFileRepository!: FolderMetadataRepository;

  @Inject(FolderExifRepository)
  exifFileRepository!: FolderExifRepository;

  private get statePath() {
    return posix.join(this.folder, 'metadata-state.json');
  }

  private get statusPath() {
    return posix.join(this.folder, 'metadata-status.json');
  }

  private get lockPath() {
    return posix.join(this.folder, 'metadata.lock');
  }

  @OnEvent({ name: 'ConfigInit', workers: [ImmichWorker.Microservices] })
  async onConfigInit() {
    if (!(await this.storageRepository.checkFileExists(FOLDER_PERMISSIONS_FILE))) {
      return;
    }
    this.cronRepository.create({
      name: 'folderMetadataWrite',
      expression: FOLDER_METADATA_CRON,
      onTick: () =>
        handlePromiseError(
          this.run('nightly').then(() => {}),
          this.logger,
        ),
      start: true,
    });
  }

  @OnEvent({ name: 'AppShutdown' })
  async onShutdown() {
    await this.exifFileRepository.end();
  }

  async getStatus(): Promise<MetadataRunStatus & { running: boolean }> {
    const status = await this.readJson<MetadataRunStatus>(this.statusPath, {
      state: 'idle',
      errors: [],
      ...emptyCounts(),
    });
    return { ...status, running: await this.isLocked() };
  }

  async preview(): Promise<MetadataPreview> {
    const state = await this.readState();
    const counts = emptyCounts();
    const samples: MetadataSample[] = [];
    for await (const assets of this.getBatches()) {
      for (const asset of assets.rows) {
        const outcome = await this.processAsset(asset, assets, state, true);
        counts.checked++;
        if (!outcome.sample) {
          continue;
        }
        this.count(counts, outcome.sample);
        if (samples.length < SAMPLE_LIMIT) {
          samples.push(outcome.sample);
        }
      }
    }
    return { ...counts, busy: await this.isBusy(), running: await this.isLocked(), samples };
  }

  async start() {
    if (await this.isLocked()) {
      throw new BadRequestException('Metadata is already being written');
    }
    if (await this.isBusy()) {
      throw new BadRequestException('Immich is busy processing photos. Try again when its jobs have finished');
    }
    handlePromiseError(
      this.run('manual').then(() => {}),
      this.logger,
    );
    return { started: true };
  }

  async run(mode: MetadataRunMode): Promise<MetadataRunStatus> {
    if (!(await this.lock())) {
      this.logger.log('Folder metadata: another run is still writing, skipping');
      return this.getStatus();
    }
    const status: MetadataRunStatus = {
      state: 'running',
      mode,
      startedAt: new Date().toISOString(),
      errors: [],
      ...emptyCounts(),
    };
    try {
      if (await this.isBusy()) {
        status.state = 'stopped-busy';
        return status;
      }
      await this.writeJson(this.statusPath, status);
      const state = await this.readState();
      const recovered: string[] = [];
      let savedAt = Date.now();
      for await (const batch of this.getBatches()) {
        if (await this.isBusy()) {
          status.state = 'stopped-busy';
          break;
        }
        for (const asset of batch.rows) {
          status.checked++;
          if (await this.recoverSidecar(asset)) {
            recovered.push(asset.id);
            continue;
          }
          const outcome = await this.processAsset(asset, batch, state, false);
          if (outcome.failed) {
            status.failed++;
            status.errors = [...status.errors, outcome.failed].slice(-ERROR_LIMIT);
          } else if (outcome.sample) {
            this.count(status, outcome.sample);
          }
        }
        if (Date.now() - savedAt < SAVE_INTERVAL_MS) {
          continue;
        }
        await this.writeJson(this.statePath, state);
        await this.writeJson(this.statusPath, status);
        await utimes(this.lockPath, new Date(), new Date()).catch(() => {});
        savedAt = Date.now();
      }
      await this.writeJson(this.statePath, state);
      // Immich reads them again, and the next run writes them inside the photos
      await this.jobRepository.queueAll(recovered.map((id) => ({ name: JobName.SidecarCheck, data: { id } })));
      if (status.personTagsRemoved > 0) {
        await this.tagRepository.deleteEmptyTags();
      }
      if (status.state === 'running') {
        status.state = 'finished';
      }
    } catch (error) {
      status.state = 'failed';
      status.errors = [...status.errors, (error as Error).message].slice(-ERROR_LIMIT);
      this.logger.error(`Folder metadata: writing failed: ${(error as Error).message}`);
    } finally {
      status.finishedAt = new Date().toISOString();
      await this.writeJson(this.statusPath, status).catch(() => {});
      await this.unlock();
    }
    this.logger.log(
      `Folder metadata: ${status.state}, checked ${status.checked}, wrote ${status.written}, removed ${status.sidecarsRemoved} sidecar(s), failed ${status.failed}`,
    );
    return status;
  }

  private count(counts: MetadataCounts, sample: MetadataSample) {
    if (sample.fields.length > 0) {
      counts.written++;
    }
    if (sample.removeSidecar) {
      counts.sidecarsRemoved++;
    }
    counts.personTagsRemoved += sample.personTags.length;
  }

  private async *getBatches() {
    let afterId: string | null = null;
    while (true) {
      const rows = await this.metadataFileRepository.getAssets(afterId, BATCH_SIZE);
      if (rows.length === 0) {
        return;
      }
      const ids = rows.map(({ id }) => id);
      const [tags, faces] = await Promise.all([
        this.metadataFileRepository.getTags(ids),
        this.metadataFileRepository.getFaces(ids),
      ]);
      yield { rows, tags, faces };
      afterId = rows.at(-1)!.id;
      if (rows.length < BATCH_SIZE) {
        return;
      }
    }
  }

  private async processAsset(
    asset: MetadataAssetRow,
    batch: {
      tags: Awaited<ReturnType<FolderMetadataRepository['getTags']>>;
      faces: Awaited<ReturnType<FolderMetadataRepository['getFaces']>>;
    },
    state: MetadataState,
    dryRun: boolean,
  ): Promise<AssetOutcome> {
    const target = getMetadataTarget(asset.originalPath);
    if (!target) {
      return { sample: null };
    }
    const faces = batch.faces.filter((face) => face.assetId === asset.id);
    const stored = state.assets[asset.id];
    if (isUntouched({ ...asset, faces }, stored)) {
      return { sample: null };
    }
    const allTags = batch.tags.filter((tag) => tag.assetId === asset.id);
    const personTags = getPersonTags(
      allTags.map(({ value }) => value),
      faces.map(({ name }) => name),
    );
    const tags = allTags.filter(({ value }) => !personTags.includes(value));
    const immichSidecar = isEmbedded(target) ? getImmichSidecar(asset) : null;
    const previous = (stored?.target ?? legacyTarget(target)) === target ? stored : undefined;
    const path = getWritePath(asset, target);
    const sample = (fields: MetadataField[]): MetadataSample | null =>
      fields.length > 0 || immichSidecar || personTags.length > 0
        ? { path: asset.originalPath, fields, removeSidecar: immichSidecar !== null, personTags }
        : null;

    try {
      const values = getFieldValues(
        { ...asset, tags: tags.map(({ value }) => value), faces },
        { manageDate: immichSidecar !== null && (await this.hasDate(asset.originalPath, immichSidecar)) },
      );
      if (dryRun) {
        const isEdited = asset.sidecarPath !== null || !!asset.lockedProperties?.length;
        const baseline =
          previous ?? (isEdited ? await this.readBaseline(asset, path, values) : getUnreadBaseline(values)).hashes;
        return { sample: sample(planFileMetadata(values, target, baseline).fields) };
      }
      const { hashes, foreign }: FileBaseline = previous
        ? { hashes: previous, foreign: stored?.foreign }
        : await this.readBaseline(asset, path, values);
      const plan = planFileMetadata(values, target, hashes, foreign);
      if (personTags.length > 0) {
        await this.metadataFileRepository.removeTags(
          asset.id,
          allTags.filter(({ value }) => personTags.includes(value)).map(({ tagId }) => tagId),
        );
      }
      if (plan.fields.length > 0) {
        await this.exifFileRepository.write(path, plan.tags);
        if (!isEmbedded(target) && !asset.sidecarPath) {
          await this.assetRepository.upsertFile({ assetId: asset.id, type: AssetFileType.Sidecar, path });
        }
      }
      if (plan.fields.includes('keywords') || personTags.length > 0) {
        await this.assetRepository.upsertExif({
          exif: updateLockedColumns({ assetId: asset.id, tags: tags.map(({ value }) => value) }),
          lockedPropertiesBehavior: 'append',
        });
      }
      if (immichSidecar) {
        await this.moveToTrash(immichSidecar);
        await this.assetRepository.deleteFile({ assetId: asset.id, type: AssetFileType.Sidecar, edited: false });
      }
      state.assets[asset.id] = { ...plan.hashes, target, ...(foreign && { foreign }) };
      return { sample: sample(plan.fields) };
    } catch (error) {
      this.logger.warn(`Folder metadata: could not write ${path}: ${(error as Error).message}`);
      return { sample: null, failed: `${asset.originalPath}: ${(error as Error).message}` };
    }
  }

  /**
  Immich loses track of what it was writing about a photo that moves at that moment. Returns whether it was found and
  has to be read again
  */
  private async recoverSidecar({ originalPath, sidecarPath }: MetadataAssetRow): Promise<boolean> {
    const own = `${originalPath}.xmp`;
    if (sidecarPath === own) {
      return false;
    }
    try {
      const hasOwn = await this.storageRepository.checkFileExists(own, constants.R_OK);
      if (!sidecarPath || !(await this.storageRepository.checkFileExists(sidecarPath, constants.R_OK))) {
        return hasOwn;
      }
      const photo = sidecarPath.replace(/\.xmp$/, '');
      const isLeftBehind = dirname(sidecarPath) !== dirname(originalPath);
      if (hasOwn || !isLeftBehind || (await this.storageRepository.checkFileExists(photo))) {
        return false;
      }
      await this.moveFile(sidecarPath, own);
      return true;
    } catch (error) {
      this.logger.warn(`Folder metadata: could not recover the data of ${originalPath}: ${(error as Error).message}`);
      return false;
    }
  }

  private async hasDate(...paths: string[]) {
    for (const path of paths) {
      if (!(await this.storageRepository.checkFileExists(path))) {
        continue;
      }
      const tags = await this.metadataRepository.readTags(path);
      if (!('SourceFile' in tags)) {
        throw new Error('Could not read the date already in the file');
      }
      if (firstDateTime(tags)) {
        return true;
      }
    }
    return false;
  }

  private async readBaseline(asset: MetadataAssetRow, path: string, values: FieldValues): Promise<FileBaseline> {
    const source = (await this.storageRepository.checkFileExists(path)) ? path : asset.originalPath;
    const tags = (await this.metadataRepository.readTags(source)) as Record<string, unknown>;
    return getFileBaseline(tags, values);
  }

  private async moveToTrash(path: string) {
    const target = posix.join(this.trashFolder, 'metadata-sidecars', path);
    await mkdir(dirname(target), { recursive: true });
    await this.moveFile(path, target);
  }

  private async moveFile(path: string, target: string) {
    try {
      await rename(path, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
        throw error;
      }
      await copyFile(path, target);
      await unlink(path);
    }
  }

  private async isBusy() {
    for (const queue of BUSY_QUEUES) {
      const counts = await this.jobRepository.getJobCounts(queue);
      if (counts.active + counts.waiting + counts.delayed > 0) {
        return true;
      }
    }
    return false;
  }

  private async lock(): Promise<boolean> {
    await mkdir(this.folder, { recursive: true });
    try {
      await writeFile(this.lockPath, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), {
        flag: 'wx',
      });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
    const info = await stat(this.lockPath).catch(() => null);
    if (info && Date.now() - info.mtimeMs < LOCK_STALE_MS) {
      return false;
    }
    await unlink(this.lockPath).catch(() => {});
    return this.lock();
  }

  private async unlock() {
    await unlink(this.lockPath).catch(() => {});
  }

  private async isLocked() {
    const info = await stat(this.lockPath).catch(() => null);
    return !!info && Date.now() - info.mtimeMs < LOCK_STALE_MS;
  }

  /**
  Changes the files of some photos while nothing else writes in them. What was written in the previous files is
  forgotten, so the next run writes it in the new ones
  */
  async replaceFiles<T>(assetIds: string[], work: () => Promise<T>): Promise<T> {
    if (!(await this.lock())) {
      throw new ConflictException('The data of the photos is being written into the files. Try again when it finishes');
    }
    try {
      const result = await work();
      const state = await this.readState();
      for (const id of assetIds) {
        delete state.assets[id];
      }
      await this.writeJson(this.statePath, state);
      return result;
    } finally {
      await this.unlock();
    }
  }

  private async readState(): Promise<MetadataState> {
    const state = await this.readJson<MetadataState>(this.statePath, { assets: {} });
    return { assets: state.assets ?? {} };
  }

  private async readJson<T>(path: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  private async writeJson(path: string, value: unknown) {
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.tmp`;
    await writeFile(temporary, JSON.stringify(value));
    await rename(temporary, path);
  }
}
