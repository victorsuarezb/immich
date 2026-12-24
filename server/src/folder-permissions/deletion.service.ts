import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { readdir, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { OnEvent } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { ImmichWorker } from 'src/enum.js';
import { ChangeSummary, UNDO_METHOD } from 'src/folder-permissions/change-log.js';
import { CoverChange, DELETE_METHOD, DeletionBody, parseDeletionIds } from 'src/folder-permissions/deletion.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { isRawFile } from 'src/folder-permissions/raw-files.js';
import { RemovedCopy, TRASH_DAYS, parseBatch, toTrashName } from 'src/folder-permissions/repeats.js';
import { RepeatRow } from 'src/folder-permissions/repeats.repository.js';
import { RepeatsService } from 'src/folder-permissions/repeats.service.js';
import { BaseService } from 'src/services/base.service.js';
import { handlePromiseError } from 'src/utils/misc.js';

/** Photos are logged and announced in small groups, so that whatever is already deleted can be undone */
const GROUP_SIZE = 25;
const GROUP_MS = 10_000;

export type DeletionPreview = {
  /** Photos and videos that would be deleted */
  count: number;
  skipped: number;
  /** RAW files with the same name, which stay in the folder */
  raws: string[];
  /** Days in the trash */
  days: number;
};

export type DeletionResult = { running: boolean; deletedIds: string[]; skipped: number; failed: number };

type DeletionGroup = {
  at: string;
  startedAt: number;
  ownerIds: Set<string>;
  body: DeletionBody;
};

@Injectable()
export class FolderDeletionService extends BaseService {
  waitMs = 15_000;
  private queue: Promise<unknown> = Promise.resolve();
  private isStopping = false;

  @Inject(FolderPermissionsService)
  folders!: FolderPermissionsService;

  @Inject(FolderMetadataService)
  metadataWriter!: FolderMetadataService;

  @Inject(RepeatsService)
  repeats!: RepeatsService;

  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  onAppBootstrap() {
    this.folders.undoDeletion = (auth, change) => this.enqueue(() => this.undo(auth, change));
  }

  @OnEvent({ name: 'AppShutdown' })
  async onShutdown() {
    this.isStopping = true;
    await this.queue;
  }

  async preview(body: unknown): Promise<DeletionPreview> {
    const ids = this.parse(parseDeletionIds, body);
    const days = await this.getTrashDays();
    const { root } = await this.folders.readTable();
    const rows: RepeatRow[] = [];
    for (const row of await this.repeats.repeatsRepository.getCopies(ids)) {
      if (await this.isDeletable(root, row)) {
        rows.push(row);
      }
    }
    return { count: rows.length, skipped: ids.length - rows.length, raws: await this.getRaws(rows), days };
  }

  async delete(auth: AuthDto, body: unknown): Promise<DeletionResult> {
    const ids = this.parse(parseDeletionIds, body);
    const batch = this.parse(parseBatch, body) ?? toTrashName(new Date().toISOString());
    await this.getTrashDays();
    await this.requireIdleFiles();
    const work = this.enqueue(() => this.deleteAssets(auth, ids, batch));
    return this.waitFor(work, { running: true, deletedIds: [], skipped: 0, failed: 0 });
  }

  private parse<T>(parser: (body: unknown) => T, body: unknown): T {
    try {
      return parser(body);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  /** Immich forgets the data of trashed photos on its own schedule. Without its trash, that is the same night */
  private async getTrashDays() {
    const { trash } = await this.getConfig({ withCache: false });
    if (!trash.enabled || trash.days < 1) {
      throw new BadRequestException('Turn on the trash in the settings of Immich first, or this could not be undone');
    }
    return Math.min(trash.days, TRASH_DAYS);
  }

  /** ExifTool writes a new file and renames it, which would bring a deleted photo back */
  private async requireIdleFiles() {
    const { running } = await this.metadataWriter.getStatus();
    if (running) {
      throw new ConflictException('The data of the photos is being written into the files. Try again when it finishes');
    }
  }

  private async isDeletable(root: string, { path }: RepeatRow) {
    if (!path.startsWith(`${root}/`)) {
      return false;
    }
    const file = await stat(path).catch(() => null);
    return !!file?.isFile();
  }

  private async getRaws(rows: RepeatRow[]) {
    const stemsByFolder = new Map<string, Set<string>>();
    for (const { path } of rows) {
      const { dir, name } = posix.parse(path);
      if (!isRawFile(path)) {
        stemsByFolder.set(dir, (stemsByFolder.get(dir) ?? new Set()).add(name.toLowerCase()));
      }
    }
    const selected = new Set(rows.map(({ path }) => path));
    const raws: string[] = [];
    for (const [folder, stems] of stemsByFolder) {
      for (const file of await readdir(folder)) {
        const isSelected = selected.has(posix.join(folder, file));
        if (isRawFile(file) && stems.has(posix.parse(file).name.toLowerCase()) && !isSelected) {
          raws.push(file);
        }
      }
    }
    return raws.toSorted((a, b) => a.localeCompare(b));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const work = this.queue.then(task);
    this.queue = work.catch(() => {});
    return work;
  }

  /** The trash may be on another volume, where big videos take longer than a browser waits */
  private async waitFor(work: Promise<DeletionResult>, pending: DeletionResult) {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.waitMs);
    });
    const result = await Promise.race([work, timeout]).finally(() => clearTimeout(timer));
    if (!result) {
      handlePromiseError(work, this.logger);
      return pending;
    }
    return result;
  }

  private async deleteAssets(auth: AuthDto, ids: string[], batch: string): Promise<DeletionResult> {
    const { root } = await this.folders.readTable();
    const result: DeletionResult = { running: false, deletedIds: [], skipped: 0, failed: 0 };
    let group = this.newGroup(batch);
    for (const id of ids) {
      if (this.isStopping) {
        result.failed++;
        continue;
      }
      // Read again: it may have been moved or deleted while waiting
      const [row] = await this.repeats.repeatsRepository.getCopies([id]);
      if (!row || !(await this.isDeletable(root, row))) {
        result.skipped++;
        continue;
      }
      try {
        await this.requireIdleFiles();
        const covers = await this.folders.movableAssetRepository.getCoveredAlbums(id);
        group.body.removed.push(...(await this.repeats.removeCopy(root, group.body.trash, row)));
        group.body.covers.push(...covers.map((albumId) => ({ albumId, from: id, to: null })));
      } catch (error) {
        this.logger.error(`Folder deletion: could not delete ${row.path}: ${(error as Error).message}`);
        result.failed++;
        continue;
      }
      group.body.assetIds.push(id);
      group.ownerIds.add(row.ownerId);
      result.deletedIds.push(id);
      if (group.body.assetIds.length < GROUP_SIZE && Date.now() - group.startedAt < GROUP_MS) {
        continue;
      }
      await this.finishGroup(auth, group);
      group = this.newGroup(batch);
    }
    await this.finishGroup(auth, group);
    return result;
  }

  private newGroup(batch: string): DeletionGroup {
    const at = new Date().toISOString();
    const trash = posix.join(this.repeats.trashFolder, toTrashName(at));
    return {
      at,
      startedAt: Date.now(),
      ownerIds: new Set(),
      body: { trash, batch, assetIds: [], removed: [], covers: [] },
    };
  }

  private async finishGroup(auth: AuthDto, { at, ownerIds, body }: DeletionGroup) {
    if (body.assetIds.length === 0) {
      return;
    }
    const covers = await this.replaceCovers(body.covers);
    await this.folders.appendChange({
      at,
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: [...ownerIds][0],
      method: DELETE_METHOD,
      path: '',
      body: { ...body, covers },
      before: [],
    });
    await this.eventRepository.emit('AssetTrashAll', { assetIds: getIds(body.removed), userId: auth.user.id });
    await this.repeats.notify(auth, ownerIds);
  }

  /** Immich would choose the new covers later: doing it now tells them from the ones that people choose */
  private async replaceCovers(covers: CoverChange[]): Promise<CoverChange[]> {
    if (covers.length === 0) {
      return covers;
    }
    try {
      await this.albumRepository.updateThumbnails();
      const current = await this.folders.movableAssetRepository.getCovers(covers.map(({ albumId }) => albumId));
      return covers.map((cover) => ({ ...cover, to: current.get(cover.albumId) ?? null }));
    } catch (error) {
      this.logger.warn(`Folder deletion: could not choose new album covers: ${(error as Error).message}`);
      return covers;
    }
  }

  private async undo(auth: AuthDto, change: ChangeSummary) {
    const { assetIds, removed, covers } = change.body as DeletionBody;
    const { restored, failed, ownerIds } = await this.repeats.restoreCopies(removed);
    for (const cover of covers) {
      if (restored.includes(cover.from)) {
        await this.folders.movableAssetRepository.restoreCover(cover);
      }
    }
    if (restored.length > 0) {
      await this.eventRepository.emit('AssetRestoreAll', { assetIds: restored, userId: auth.user.id });
      await this.repeats.notify(auth, ownerIds);
    }
    // Without this entry the change can be undone again, which brings back the rest
    if (failed > 0) {
      throw new BadRequestException(`${failed} photos could not be put back. Try again, or see the server log`);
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
    return { restored: assetIds.filter((id) => restored.includes(id)).length };
  }
}

const getIds = (copies: RemovedCopy[]) => copies.map(({ id }) => id);
