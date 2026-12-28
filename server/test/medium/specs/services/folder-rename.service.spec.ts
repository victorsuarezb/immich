import { Kysely } from 'kysely';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetFileType, JobName } from 'src/enum.js';
import { getUnitEmail } from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { FolderRenameRepository } from 'src/folder-permissions/folder-rename.repository.js';
import { FolderRenameService } from 'src/folder-permissions/folder-rename.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonUserRepository } from 'src/repositories/person-user.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { ViewRepository } from 'src/repositories/view-repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { LibraryService } from 'src/services/library.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const env = vi.hoisted(() => {
  const base = `/tmp/folder-rename-${process.pid}`;
  process.env.FOLDER_PERMISSIONS_FILE = `${base}/permissions.yaml`;
  process.env.FOLDER_PERMISSIONS_LOG = `${base}/changes.jsonl`;
  process.env.FOLDER_PERMISSIONS_BACKUPS = `${base}/backups`;
  return { base };
});

const real = [
  AccessRepository,
  AlbumRepository,
  AlbumUserRepository,
  AssetRepository,
  ClusterGroupRepository,
  ConfigRepository,
  CryptoRepository,
  LibraryRepository,
  PartnerRepository,
  PersonRepository,
  PersonUserRepository,
  StorageRepository,
  SystemMetadataRepository,
  TagRepository,
  UserRepository,
  ViewRepository,
];
const mock = [EventRepository, JobRepository, LoggingRepository, ResourceRepository, WebsocketRepository];

let database: Kysely<DB>;
let root: string;

const setup = async () => {
  const options = { database, real, mock };
  const { ctx, sut: folders } = newMediumService(FolderPermissionsService, options);
  folders.movableAssetRepository = new FolderPermissionsAssetRepository(database);
  folders.faceRepository = new FolderPermissionsFaceRepository(database);
  const { sut: writer } = newMediumService(FolderMetadataService, options);
  writer.folder = join(env.base, 'metadata');
  const { ctx: context, sut } = newMediumService(FolderRenameService, options);
  Object.assign(sut, { folders, metadataWriter: writer, renameRepository: new FolderRenameRepository(database) });
  sut.onAppBootstrap();
  const { ctx: libraryContext, sut: scanner } = newMediumService(LibraryService, options);
  for (const item of [ctx, context, libraryContext]) {
    item.getMock(EventRepository).emit.mockResolvedValue();
    item.getMock(JobRepository).queue.mockResolvedValue();
    item.getMock(JobRepository).queueAll.mockResolvedValue();
    item.getMock(JobRepository).searchJobs.mockResolvedValue([]);
    item.getMock(JobRepository).getJobCounts.mockResolvedValue({ active: 0, waiting: 0, delayed: 0 } as any);
  }
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: padre } = await ctx.newUser();
  const auth = factory.auth({ user: { id: admin.id, email: admin.email, isAdmin: true } });

  const apply = async (units?: string[]) => {
    if (units) {
      const lines = units.map((path) => `  ${path}:\n    people:\n      ${padre.email}: view\n`);
      await writeFile(join(env.base, 'permissions.yaml'), `root: ${root}\nunits:\n${lines.join('')}groups: {}\n`);
    }
    folders.forgetRights();
    return folders.apply();
  };
  const newPhoto = async (path: string, unit: string, sidecar = false) => {
    const account = await ctx.get(UserRepository).getByEmail(getUnitEmail({ path: unit }));
    const libraries = await ctx.get(LibraryRepository).getAll();
    const originalPath = join(root, path);
    await mkdir(dirname(originalPath), { recursive: true });
    await writeFile(originalPath, path);
    const { asset } = await ctx.newAsset({
      ownerId: account!.id,
      libraryId: libraries.find(({ ownerId }) => ownerId === account!.id)!.id,
      originalPath,
      checksum: ctx.get(CryptoRepository).hashSha1(`path:${originalPath}`),
      isExternal: true,
    });
    if (sidecar) {
      await writeFile(`${originalPath}.xmp`, 'xmp');
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Sidecar, path: `${originalPath}.xmp` });
    }
    return asset.id;
  };
  /** Everything that depends on the paths, to compare it before and after */
  const getState = async () => {
    const assets = await database
      .selectFrom('asset')
      .leftJoin('asset_file', 'asset_file.assetId', 'asset.id')
      .select(['asset.id', 'ownerId', 'originalPath', 'checksum', 'isOffline', 'asset_file.path as sidecar'])
      .orderBy('asset.id')
      .execute();
    const albums = await database.selectFrom('album').select(['id', 'albumName']).orderBy('id').execute();
    const accounts = await database.selectFrom('user').select(['id', 'email', 'name']).orderBy('id').execute();
    const libraries = await ctx.get(LibraryRepository).getAll();
    return {
      assets,
      albums,
      accounts,
      libraries: libraries
        .map(({ id, name, importPaths, exclusionPatterns }) => ({ id, name, importPaths, exclusionPatterns }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      table: await readFile(join(env.base, 'permissions.yaml'), 'utf8'),
      present: assets.every(
        ({ originalPath, sidecar }) => existsSync(originalPath) && (!sidecar || existsSync(sidecar)),
      ),
    };
  };
  /** What a scan of every library would change */
  const scan = async () => {
    const queue = libraryContext.getMock(JobRepository).queue;
    queue.mockClear();
    for (const { id } of await ctx.get(LibraryRepository).getAll()) {
      await scanner.handleQueueSyncFiles({ id });
    }
    const offline = await database.selectFrom('asset').select('id').where('isOffline', '=', true).execute();
    return {
      imported: queue.mock.calls.flatMap(([job]) =>
        job.name === JobName.LibrarySyncFiles ? (job.data as { paths: string[] }).paths : [],
      ),
      offline: offline.length,
    };
  };
  const undoLast = async () => {
    const changes = await folders.getChanges();
    return folders.undoChange(auth, changes.find(({ undoOf, redoOf }) => !undoOf && !redoOf)!.at);
  };
  return { ctx, context, sut, folders, auth, padre, apply, newPhoto, getState, scan, undoLast };
};

const nothing = { imported: [], offline: 0 };

beforeEach(async () => {
  database = await getKyselyDB();
  root = await mkdtemp(join(tmpdir(), 'folder-rename-nas-'));
  await mkdir(env.base, { recursive: true });
  StorageCore.setMediaLocation('/data');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(env.base, { recursive: true, force: true });
});

describe('renaming a folder', () => {
  it('renames one without an album of its own, undoes it and does it again', async () => {
    const { sut, folders, auth, apply, newPhoto, getState, scan, undoLast } = await setup();
    await apply(['Familia']);
    const id = await newPhoto('Familia/0 Volcados DVD/DVD 17/a.jpg', 'Familia', true);
    await newPhoto('Familia/0 Volcados DVD/DVD 32/ñandú 🎉.jpg', 'Familia');
    await newPhoto('Familia/0 Volcados DVD 2/b.jpg', 'Familia');
    await writeFile(join(root, 'Familia/0 Volcados DVD/notas.txt'), 'notas');
    await apply();
    await database
      .updateTable('album')
      .set({ description: 'mine', albumThumbnailAssetId: id })
      .where('albumName', '=', 'Familia/0 Volcados DVD/DVD 17')
      .execute();
    const before = await getState();

    await expect(sut.rename(auth, { folder: 'Familia/0 Volcados DVD', name: 'ZZ Volcados DVD' })).resolves.toEqual({
      folder: 'Familia/ZZ Volcados DVD',
      photos: 2,
    });

    const after = await getState();
    expect(after.present).toBe(true);
    expect(after.albums.map(({ id }) => id)).toEqual(before.albums.map(({ id }) => id));
    expect(after.albums.map(({ albumName }) => albumName).toSorted()).toEqual([
      'Familia/0 Volcados DVD 2',
      'Familia/ZZ Volcados DVD/DVD 17',
      'Familia/ZZ Volcados DVD/DVD 32',
    ]);
    expect(after.assets.find((asset) => asset.id === id)?.sidecar).toBe(
      join(root, 'Familia/ZZ Volcados DVD/DVD 17/a.jpg.xmp'),
    );
    expect(existsSync(join(root, 'Familia/0 Volcados DVD'))).toBe(false);
    await expect(readFile(join(root, 'Familia/ZZ Volcados DVD/notas.txt'), 'utf8')).resolves.toBe('notas');
    await expect(scan()).resolves.toEqual(nothing);
    await expect(apply()).resolves.toMatchObject({ actions: [], errors: [] });
    await expect(getState()).resolves.toEqual(after);

    await expect(undoLast()).resolves.toEqual({ restored: 2 });
    await expect(getState()).resolves.toEqual(before);

    const changes = await folders.getChanges();
    const change = changes.find(({ undone }) => undone)!;
    await expect(folders.redoChange(auth, change.at)).resolves.toEqual({ restored: 2 });
    await expect(getState()).resolves.toEqual(after);
  });

  it('keeps the accounts, the albums and who sees them when folders have their own permissions', async () => {
    const { sut, folders, auth, padre, apply, newPhoto, getState, scan, undoLast } = await setup();
    const units = ['Familia', 'Familia/1994 Boda', 'Familia/1994 Boda/[Baile]'];
    await apply(units);
    await newPhoto('Familia/a.jpg', 'Familia');
    await newPhoto('Familia/1994 Boda/b.jpg', 'Familia/1994 Boda');
    await newPhoto('Familia/1994 Boda/[Baile]/c.jpg', 'Familia/1994 Boda/[Baile]', true);
    await apply();
    const before = await getState();
    const visible = await folders.getVisibleOwnerIds(padre.id);

    await sut.rename(auth, { folder: 'Familia/1994 Boda', name: '1995 Boda' });

    const after = await getState();
    expect(after.present).toBe(true);
    expect(after.assets.map(({ id, ownerId }) => ({ id, ownerId }))).toEqual(
      before.assets.map(({ id, ownerId }) => ({ id, ownerId })),
    );
    expect(after.albums.map(({ id }) => id)).toEqual(before.albums.map(({ id }) => id));
    const table = await folders.readTable();
    expect(table.units.map(({ path }) => path)).toEqual(['Familia', 'Familia/1995 Boda', 'Familia/1995 Boda/[Baile]']);
    await expect(folders.getVisibleOwnerIds(padre.id)).resolves.toEqual(visible);
    await expect(scan()).resolves.toEqual(nothing);
    // Nothing is left for the next run to correct
    await expect(apply()).resolves.toMatchObject({ actions: [], warnings: [], errors: [] });
    await expect(getState()).resolves.toEqual(after);

    await undoLast();
    await expect(getState()).resolves.toEqual(before);
    await expect(apply()).resolves.toMatchObject({ actions: [], errors: [] });
  });

  it('takes a name that an earlier folder with its own permissions had', async () => {
    const { sut, auth, apply, newPhoto, getState, scan, undoLast } = await setup();
    await apply(['Familia', 'Familia/B']);
    await apply(['Familia', 'Familia/A']);
    await newPhoto('Familia/A/a.jpg', 'Familia/A');
    await apply();
    const before = await getState();

    await sut.rename(auth, { folder: 'Familia/A', name: 'B' });

    await expect(apply()).resolves.toMatchObject({ errors: [] });
    await expect(scan()).resolves.toEqual(nothing);
    const { assets, accounts } = await getState();
    expect(accounts.find(({ id }) => id === assets[0].ownerId)).toMatchObject({ name: 'Carpeta: Familia/B' });
    await undoLast();
    await expect(getState()).resolves.toMatchObject({ assets: before.assets, accounts: before.accounts });
  });

  it('changes only the capital letters', async () => {
    const { sut, auth, apply, newPhoto, getState } = await setup();
    await apply(['Familia', 'Familia/boda']);
    await newPhoto('Familia/boda/a.jpg', 'Familia/boda');
    await apply();
    await sut.rename(auth, { folder: 'Familia/boda', name: 'Boda' });
    await expect(getState()).resolves.toMatchObject({ present: true, albums: [{ albumName: 'Familia/Boda' }] });
    await expect(apply()).resolves.toMatchObject({ actions: [], errors: [] });
  });

  it('undoes an earlier move to the folder with the name it has now', async () => {
    const { sut, folders, auth, apply, newPhoto, getState } = await setup();
    await apply(['Familia']);
    const id = await newPhoto('Familia/Boda/a.jpg', 'Familia');
    await newPhoto('Familia/Boda/b.jpg', 'Familia');
    await newPhoto('Familia/Playa/c.jpg', 'Familia');
    await apply();
    await folders.moveAssets(auth, { assetIds: [id], folder: 'Familia/Playa' });
    const [move] = await folders.getChanges();
    await sut.rename(auth, { folder: 'Familia/Boda', name: '1995 Boda' });

    await folders.undoChange(auth, move.at);

    const { assets, present } = await getState();
    expect(present).toBe(true);
    expect(assets.find((asset) => asset.id === id)?.originalPath).toBe(join(root, 'Familia/1995 Boda/a.jpg'));
    expect(existsSync(join(root, 'Familia/Boda'))).toBe(false);
  });

  it('undoes the name of a folder after the one above got another', async () => {
    const { sut, folders, auth, apply, newPhoto, getState } = await setup();
    await apply(['Familia']);
    await newPhoto('Familia/A/B/a.jpg', 'Familia');
    await apply();
    await sut.rename(auth, { folder: 'Familia/A/B', name: 'C' });
    const [change] = await folders.getChanges();
    await sut.rename(auth, { folder: 'Familia/A', name: 'Z' });

    await folders.undoChange(auth, change.at);

    await expect(getState()).resolves.toMatchObject({ present: true, albums: [{ albumName: 'Familia/Z/B' }] });
    await folders.redoChange(auth, change.at);
    await expect(getState()).resolves.toMatchObject({ present: true, albums: [{ albumName: 'Familia/Z/C' }] });
  });

  it.each(['database', 'table', 'log'])('leaves everything as it was when the %s fails', async (step) => {
    const { sut, folders, auth, apply, newPhoto, getState } = await setup();
    await apply(['Familia', 'Familia/Boda']);
    await newPhoto('Familia/Boda/a.jpg', 'Familia/Boda', true);
    await apply();
    const before = await getState();
    if (step === 'database') {
      vi.spyOn(sut.renameRepository as any, 'renameAccount').mockRejectedValueOnce(new Error('down'));
    } else {
      vi.spyOn(folders, step === 'table' ? 'writeTable' : 'appendChange').mockRejectedValueOnce(new Error('full'));
    }

    await expect(sut.rename(auth, { folder: 'Familia/Boda', name: 'Otra' })).rejects.toThrow('rename_folder_failed');

    await expect(getState()).resolves.toEqual(before);
    await expect(folders.getChanges()).resolves.toEqual([]);
    await expect(apply()).resolves.toMatchObject({ actions: [], errors: [] });
  });

  it('refuses what it cannot rename and touches nothing', async () => {
    const { ctx, context, sut, folders, auth, padre, apply, newPhoto, getState } = await setup();
    await apply(['Familia', 'Familia/Lista']);
    await newPhoto('Familia/Boda/a.jpg', 'Familia');
    await newPhoto('Familia/Playa/b.jpg', 'Familia');
    await mkdir(join(root, 'Aportaciones/Ana'), { recursive: true });
    const gone = await newPhoto('Familia/Borrada/c.jpg', 'Familia');
    await rm(join(root, 'Familia/Borrada'), { recursive: true });
    await database
      .updateTable('asset')
      .set({ isOffline: true, deletedAt: new Date() })
      .where('id', '=', gone)
      .execute();
    const before = await getState();

    for (const [folder, name, problem] of [
      ['Familia', 'Otra', 'shared'],
      ['Aportaciones/Ana', 'Eva', 'inbox'],
      ['Familia/Nada', 'Otra', 'missing'],
      ['Familia/Boda', 'Boda', 'same'],
      ['Familia/Boda', 'playa', 'exists'],
      ['Familia/Boda', 'Lista', 'exists'],
      ['Familia/Boda', 'Borrada', 'leftovers'],
      ['Familia/Boda', ' ../ ', 'invalid'],
      ['../etc', 'x', 'invalid'],
    ]) {
      await expect(sut.rename(auth, { folder, name })).rejects.toThrow(`rename_folder_${problem}`);
    }
    context.getMock(JobRepository).getJobCounts.mockResolvedValueOnce({ active: 1, waiting: 0 } as any);
    await expect(sut.rename(auth, { folder: 'Familia/Boda', name: 'X' })).rejects.toThrow('rename_folder_busy');
    await mkdir(join(env.base, 'metadata'), { recursive: true });
    await writeFile((sut.metadataWriter as any).lockPath, '');
    await expect(sut.rename(auth, { folder: 'Familia/Boda', name: 'X' })).rejects.toThrow('rename_folder_writing');

    await expect(getState()).resolves.toEqual(before);
    await expect(folders.getChanges()).resolves.toEqual([]);
    // An album that a person called like the folder is theirs
    await rm((sut.metadataWriter as any).lockPath);
    const { result: album } = await ctx.newAlbum({ ownerId: padre.id, albumName: 'Familia/Boda' });
    await sut.rename(auth, { folder: 'Familia/Boda', name: 'X' });
    const { albums } = await getState();
    expect(albums.find(({ id }) => id === album.id)?.albumName).toBe('Familia/Boda');
  });
});
