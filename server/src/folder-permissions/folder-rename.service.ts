import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { readdir, rename, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { OnEvent } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { ImmichWorker, QueueName } from 'src/enum.js';
import { isUnitEmail } from 'src/folder-permissions/applier-plan.js';
import { ChangeEntry, REDO_METHOD, UNDO_METHOD } from 'src/folder-permissions/change-log.js';
import { cleanWrittenName, toRelativeFolder } from 'src/folder-permissions/contributions.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import {
  FOLDER_RIGHTS_RESOURCE,
  FOLDER_VIEW_RESOURCE,
  FolderPermissionsService,
} from 'src/folder-permissions/folder-permissions.service.js';
import {
  FolderRenameBody,
  RENAME_FOLDER_METHOD,
  RenameProblem,
  getRenameProblem,
  isNameTaken,
  renameUnits,
  replaceFolder,
} from 'src/folder-permissions/folder-rename.js';
import { FolderRenameRepository, RenamedLibrary } from 'src/folder-permissions/folder-rename.repository.js';
import { escapeGlob } from 'src/folder-permissions/permission-table.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';

type LogEntry = Pick<ChangeEntry, 'method' | 'undoOf' | 'redoOf'>;
type Step = { undo: () => Promise<unknown> };

@Injectable()
export class FolderRenameService extends BaseService {
  private queue: Promise<unknown> = Promise.resolve();

  @Inject(FolderPermissionsService)
  folders!: FolderPermissionsService;

  @Inject(FolderMetadataService)
  metadataWriter!: FolderMetadataService;

  @Inject(FolderRenameRepository)
  renameRepository!: FolderRenameRepository;

  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  onAppBootstrap() {
    this.folders.undoFolderRename = async (auth, change, undo) => {
      const { from, to } = (change.body as FolderRenameBody).folderRename;
      const { photos } = await (undo
        ? this.enqueue(auth, from, to, { method: REDO_METHOD, redoOf: change.at })
        : this.enqueue(auth, to, from, { method: UNDO_METHOD, undoOf: change.at }));
      return { restored: photos };
    };
  }

  @OnEvent({ name: 'AppShutdown' })
  async onShutdown() {
    await this.queue;
  }

  async rename(auth: AuthDto, body: unknown) {
    const { folder, name } = (body ?? {}) as Record<string, unknown>;
    const from = typeof folder === 'string' ? toRelativeFolder(folder) : '';
    const wanted = typeof name === 'string' ? cleanWrittenName(name) : '';
    if (!from || !wanted) {
      throw new BadRequestException(RenameProblem.Invalid);
    }
    return this.enqueue(auth, from, posix.join(posix.dirname(from), wanted), { method: RENAME_FOLDER_METHOD });
  }

  private enqueue(auth: AuthDto, from: string, to: string, entry: LogEntry) {
    const work = this.queue.then(() => this.renameFolder(auth, from, to, entry));
    this.queue = work.catch(() => {});
    return work;
  }

  private async renameFolder(auth: AuthDto, from: string, to: string, entry: LogEntry) {
    const table = await this.folders.readTable();
    const problem = getRenameProblem(table, from, to);
    if (problem) {
      throw new BadRequestException(problem);
    }
    const [source, target] = [posix.join(table.root, from), posix.join(table.root, to)];
    const found = await stat(source).catch(() => null);
    if (!found?.isDirectory()) {
      throw new BadRequestException(RenameProblem.Missing);
    }
    if (isNameTaken(await readdir(posix.dirname(source)), posix.basename(from), posix.basename(to))) {
      throw new BadRequestException(RenameProblem.Exists);
    }
    if (await this.renameRepository.hasLeftovers(target, to)) {
      throw new BadRequestException(RenameProblem.Leftovers);
    }
    // A scan of the library halfway would take the photos for missing
    const { active, waiting } = await this.jobRepository.getJobCounts(QueueName.Library);
    if (active + waiting > 0 || this.folders.getSaveStatus().running) {
      throw new ConflictException(RenameProblem.Busy);
    }

    const { table: renamedTable, renamed: units } = renameUnits(table, from, to);
    const libraries = await this.libraryRepository.getAll();
    const changed = this.getChangedLibraries(libraries, source, target, units);
    const unchanged = libraries.filter(({ id }) => changed.some((library) => library.id === id));
    const plan = { hash: (path: string) => this.cryptoRepository.hashSha1(`path:${path}`) };

    const photos = await this.withFilesLocked(async () => {
      const done: Step[] = [];
      try {
        await rename(source, target);
        done.push({ undo: () => rename(target, source) });

        const count = await this.renameRepository.rename({
          ...plan,
          from: source,
          to: target,
          albumFrom: from,
          albumTo: to,
          units,
          libraries: changed,
        });
        done.push({
          undo: () =>
            this.renameRepository.rename({
              ...plan,
              from: target,
              to: source,
              albumFrom: to,
              albumTo: from,
              units: units.map((unit) => ({ from: unit.to, to: unit.from })),
              libraries: unchanged,
            }),
        });

        if (units.length > 0) {
          done.push({ undo: () => this.folders.writeTable(table) });
          await this.folders.writeTable(renamedTable);
        }
        const body: FolderRenameBody = { folderRename: { root: table.root, from, to }, photos: count };
        await this.folders.appendChange({
          ...entry,
          at: new Date().toISOString(),
          userId: auth.user.id,
          email: auth.user.email,
          ownerId: auth.user.id,
          path: '',
          body,
          before: [],
        });
        return count;
      } catch (error) {
        this.logger.error(`Folder rename: ${from} could not become ${to}: ${(error as Error).message}`);
        for (const { undo } of done.toReversed()) {
          await undo().catch((undoError: Error) =>
            this.logger.error(`Folder rename: could not go back to ${from}: ${undoError.message}`),
          );
        }
        throw new BadRequestException(RenameProblem.Failed);
      } finally {
        this.folders.forgetRights();
      }
    });

    this.logger.log(`Folder rename: ${from} is now ${to} (${photos} photos)`);
    await this.announce(changed.length > 0);
    return { folder: to, photos };
  }

  private async withFilesLocked<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await this.metadataWriter.replaceFiles([], work);
    } catch (error) {
      throw error instanceof ConflictException ? new ConflictException(RenameProblem.Writing) : error;
    }
  }

  private getChangedLibraries(
    libraries: RenamedLibrary[],
    from: string,
    to: string,
    units: { from: string; to: string }[],
  ): RenamedLibrary[] {
    const changed: RenamedLibrary[] = [];
    for (const { id, name, importPaths, exclusionPatterns } of libraries) {
      const library = {
        id,
        name: units.find((unit) => unit.from === name)?.to ?? name,
        importPaths: importPaths.map((path) => replaceFolder(path, from, to) ?? path),
        exclusionPatterns: exclusionPatterns.map(
          (pattern) => replaceFolder(pattern, escapeGlob(from), escapeGlob(to)) ?? pattern,
        ),
      };
      if (JSON.stringify(library) !== JSON.stringify({ id, name, importPaths, exclusionPatterns })) {
        changed.push(library);
      }
    }
    return changed;
  }

  private async announce(hasLibraries: boolean) {
    try {
      const users = await this.userRepository.getList();
      this.resourceRepository.send({
        userIds: users.filter(({ email }) => !isUnitEmail(email)).map(({ id }) => id),
        changed: [Resource.assets(), Resource.albums(), FOLDER_VIEW_RESOURCE, FOLDER_RIGHTS_RESOURCE],
      });
      if (hasLibraries) {
        await this.eventRepository.emit('LibraryUpdate');
        this.resourceRepository.send({
          userIds: await this.userRepository.getAdminIds(),
          changed: [Resource.libraries()],
        });
      }
    } catch (error) {
      this.logger.warn(`Folder rename: the open pages were not told: ${(error as Error).message}`);
    }
  }
}
