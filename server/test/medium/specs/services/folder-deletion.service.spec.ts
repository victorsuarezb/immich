import { Reflector } from '@nestjs/core';
import { Kysely } from 'kysely';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetFileType, AssetStatus, AssetVisibility, JobName, MetadataKey } from 'src/enum.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { FolderDeletionAdminController } from 'src/folder-permissions/deletion.controller.js';
import { FolderDeletionService } from 'src/folder-permissions/deletion.service.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { FolderMetadataRepository } from 'src/folder-permissions/file-metadata.repository.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { FolderRenameRepository } from 'src/folder-permissions/folder-rename.repository.js';
import { FolderRenameService } from 'src/folder-permissions/folder-rename.service.js';
import { RepeatsRepository } from 'src/folder-permissions/repeats.repository.js';
import { RepeatsService } from 'src/folder-permissions/repeats.service.js';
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
import { DB } from 'src/schema/index.js';
import { LibraryService } from 'src/services/library.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const env = vi.hoisted(() => {
  const base = `/tmp/folder-deletion-${process.pid}`;
  process.env.FOLDER_PERMISSIONS_FILE = `${base}/permissions.yaml`;
  process.env.FOLDER_PERMISSIONS_LOG = `${base}/changes.jsonl`;
  process.env.FOLDER_PERMISSIONS_TRASH = `${base}/trash`;
  process.env.FOLDER_PERMISSIONS_BACKUPS = `${base}/backups`;
  return { base };
});

const real = [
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
const mock = [EventRepository, JobRepository, LoggingRepository, ResourceRepository];
const day = new Date('2007-09-29T10:00:00.000Z');

let database: Kysely<DB>;
let root: string;

const setup = async () => {
  const options = { database, real, mock };
  const { ctx, sut: folders } = newMediumService(FolderPermissionsService, options);
  folders.movableAssetRepository = new FolderPermissionsAssetRepository(database);
  folders.faceRepository = new FolderPermissionsFaceRepository(database);
  folders.albumRefreshDelayMs = 60_000;
  folders.metadataFileRepository = new FolderMetadataRepository(database);
  const { ctx: repeatsContext, sut: repeats } = newMediumService(RepeatsService, options);
  repeats.folders = folders;
  repeats.repeatsRepository = new RepeatsRepository(database);
  const { sut: writer } = newMediumService(FolderMetadataService, options);
  writer.folder = join(env.base, 'metadata');
  const { ctx: context, sut } = newMediumService(FolderDeletionService, options);
  Object.assign(sut, { folders, repeats, metadataWriter: writer });
  sut.onAppBootstrap();
  const { ctx: renameContext, sut: renamer } = newMediumService(FolderRenameService, options);
  Object.assign(renamer, { folders, metadataWriter: writer, renameRepository: new FolderRenameRepository(database) });
  const { ctx: libraryContext, sut: scanner } = newMediumService(LibraryService, options);

  for (const item of [ctx, repeatsContext, context, renameContext, libraryContext]) {
    item.getMock(EventRepository).emit.mockResolvedValue();
    item.getMock(JobRepository).queue.mockResolvedValue();
    item.getMock(JobRepository).queueAll.mockResolvedValue();
    item.getMock(JobRepository).searchJobs.mockResolvedValue([]);
    item.getMock(JobRepository).getJobCounts.mockResolvedValue({ active: 0, waiting: 0, delayed: 0 } as any);
  }

  const { user: admin } = await ctx.newUser({ isAdmin: true, name: 'Víctor' });
  const { user: aunt } = await ctx.newUser({ clusterGroupId: admin.clusterGroupId, name: 'Carmen' });
  await mkdir(join(root, 'Cena'), { recursive: true });
  await mkdir(join(root, 'Navidades'), { recursive: true });
  await writeFile(
    process.env.FOLDER_PERMISSIONS_FILE!,
    `root: ${root}\nunits:\n  Cena:\n    groups: {}\n  Navidades:\n    people:\n      ${aunt.email}: view\ngroups: {}\n`,
  );
  await expect(folders.apply()).resolves.toMatchObject({ errors: [] });
  const libraries = await ctx.get(LibraryRepository).getAll();

  const newPhoto = async (path: string, dto: Record<string, unknown> = {}) => {
    const library = libraries.find(({ importPaths }) => importPaths.includes(join(root, path.split('/', 1)[0])))!;
    const originalPath = join(root, path);
    await mkdir(dirname(originalPath), { recursive: true });
    await writeFile(originalPath, path);
    await utimes(originalPath, day, day);
    const { asset } = await ctx.newAsset({
      ownerId: library.ownerId,
      libraryId: library.id,
      isExternal: true,
      originalPath,
      originalFileName: path.split('/').at(-1)!,
      checksum: ctx.get(CryptoRepository).hashSha1(`path:${originalPath}`),
      visibility: AssetVisibility.Timeline,
      fileCreatedAt: day,
      fileModifiedAt: day,
      createdAt: day,
      ...dto,
    });
    await ctx.newExif({ assetId: asset.id, description: '', dateTimeOriginal: day });
    return { id: asset.id, ownerId: library.ownerId, path: originalPath };
  };

  const auth = factory.auth({ user: { ...admin, isAdmin: true } as any });
  const getAsset = (id: string) =>
    database.selectFrom('asset').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const getCover = async (id: string) => {
    const covers = await folders.movableAssetRepository.getCovers([id]);
    return covers.get(id);
  };
  /** The real scan of Immich. Returns the files that it takes for new */
  const scan = async () => {
    const jobs = libraryContext.getMock(JobRepository);
    jobs.queue.mockClear();
    for (const { id } of libraries) {
      await scanner.handleQueueSyncFiles({ id });
    }
    return jobs.queue.mock.calls.flatMap(([job]) =>
      job.name === JobName.LibrarySyncFiles ? (job.data as { paths: string[] }).paths : [],
    );
  };
  return { ctx, context, sut, renamer, repeats, writer, folders, auth, newPhoto, getAsset, getCover, scan };
};

beforeAll(async () => {
  database = await getKyselyDB();
  StorageCore.setMediaLocation(env.base);
});

beforeEach(async () => {
  await rm(env.base, { recursive: true, force: true });
  await mkdir(env.base, { recursive: true });
  root = await mkdtemp(join(tmpdir(), 'archive-'));
  await database.deleteFrom('system_metadata').execute();
  await database.deleteFrom('user').execute();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(env.base, { recursive: true, force: true });
});

describe(FolderDeletionService.name, () => {
  it('is only for the administrator', () => {
    for (const method of ['previewFolderDeletion', 'deleteFolderAssets'] as const) {
      const handler = FolderDeletionAdminController.prototype[method];
      expect(new Reflector().get(MetadataKey.AuthRoute, handler)).toMatchObject({ admin: true });
    }
  });

  it('brings a photo back with everything it had, even after a scan', async () => {
    const { ctx, context, sut, repeats, folders, auth, newPhoto, getAsset, getCover, scan } = await setup();
    const photo = await newPhoto('Navidades/a.jpg');
    const other = await newPhoto('Navidades/b.jpg', { fileCreatedAt: new Date('2000-01-01') });
    await writeFile(`${photo.path}.xmp`, 'sidecar');
    await ctx.newAssetFile({ assetId: photo.id, type: AssetFileType.Sidecar, path: `${photo.path}.xmp` });
    await ctx.newExif({ assetId: photo.id, description: 'Cena de Navidad', rating: 4, latitude: 28, longitude: -16 });
    const { result } = await ctx.newPerson({ ownerId: photo.ownerId, name: 'Luis' });
    await ctx.newAssetFace({ assetId: photo.id, personGroupId: result.personGroupId });
    const { tag } = await ctx.newTag({ userId: photo.ownerId, value: 'Navidad' });
    await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [photo.id] });
    const { album } = await ctx.newAlbum({ ownerId: auth.user.id, albumName: 'Favoritas' }, [photo.id, other.id]);
    await ctx.get(AlbumRepository).update(album.id, { albumThumbnailAssetId: photo.id }, auth.user.id);
    const getData = async () => ({
      data: await folders.snapshotAssets(photo.ownerId, [photo.id], { withTags: true, withFaces: true }),
      faces: await repeats.repeatsRepository.getFaces([photo.id]),
      asset: await getAsset(photo.id).then(({ updatedAt: _, updateId: __, ...asset }) => asset),
    });
    const before = await getData();
    expect(before.faces.map(({ name }) => name)).toEqual(['Luis']);
    await expect(scan()).resolves.toEqual([]);

    await expect(sut.delete(auth, { assetIds: [photo.id] })).resolves.toEqual({
      running: false,
      deletedIds: [photo.id],
      skipped: 0,
      failed: 0,
    });
    expect(existsSync(photo.path)).toBe(false);
    expect(existsSync(`${photo.path}.xmp`)).toBe(false);
    await expect(getAsset(photo.id)).resolves.toMatchObject({ status: AssetStatus.Trashed, isOffline: true });
    await expect(getCover(album.id)).resolves.toBe(other.id);
    expect(context.getMock(EventRepository).emit).toHaveBeenCalledWith('AssetTrashAll', {
      assetIds: [photo.id],
      userId: auth.user.id,
    });

    await expect(scan()).resolves.toEqual([]);
    await folders.apply();
    await repeats.purge();

    const [change] = await folders.getChanges();
    expect(change).toMatchObject({ fields: ['deletion'], undone: false });
    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });

    await expect(getData()).resolves.toEqual(before);
    await expect(getCover(album.id)).resolves.toBe(photo.id);
    await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [photo.id])).resolves.toEqual(new Set([photo.id]));
    expect(existsSync(`${photo.path}.xmp`)).toBe(true);
    await expect(stat(photo.path)).resolves.toMatchObject({ mtime: day });
    await expect(scan()).resolves.toEqual([]);
    await expect(getAsset(photo.id)).resolves.toMatchObject({ status: AssetStatus.Active, deletedAt: null });
    await expect(folders.undoChange(auth, change.at)).rejects.toThrow('already undone');
    await expect(folders.redoChange(auth, change.at)).rejects.toThrow('Select the photos again');
  });

  it('brings a photo back to its folder when the folder has another name now', async () => {
    const { ctx, sut, renamer, folders, auth, newPhoto, getAsset, scan } = await setup();
    const photo = await newPhoto('Navidades/Casa/a.jpg');
    const other = await newPhoto('Navidades/Casa/b.jpg');
    await writeFile(`${photo.path}.xmp`, 'sidecar');
    await ctx.newAssetFile({ assetId: photo.id, type: AssetFileType.Sidecar, path: `${photo.path}.xmp` });
    await sut.delete(auth, { assetIds: [photo.id] });
    const [change] = await folders.getChanges();
    await renamer.rename(auth, { folder: 'Navidades/Casa', name: 'Casa del a\u{F1}o 90' });

    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });

    const folder = join(root, 'Navidades/Casa del a\u{F1}o 90');
    await expect(getAsset(photo.id)).resolves.toMatchObject({ originalPath: join(folder, 'a.jpg'), deletedAt: null });
    await expect(getAsset(other.id)).resolves.toMatchObject({ originalPath: join(folder, 'b.jpg') });
    const files = await readdir(folder);
    expect(files.toSorted()).toEqual(['a.jpg', 'a.jpg.xmp', 'b.jpg']);
    expect(existsSync(join(root, 'Navidades/Casa'))).toBe(false);
    await expect(scan()).resolves.toEqual([]);
  });

  it('tells about the RAW files with the same name and leaves them, with their .xmp', async () => {
    const { ctx, sut, auth, newPhoto } = await setup();
    const photo = await newPhoto('Cena/IMG_1.jpg');
    await newPhoto('Cena/IMG_2.jpg');
    for (const name of ['img_1.ARW', 'IMG_1.xmp', 'IMG_2.ARW']) {
      await writeFile(join(root, 'Cena', name), 'raw');
    }
    await ctx.newAssetFile({ assetId: photo.id, type: AssetFileType.Sidecar, path: join(root, 'Cena/IMG_1.xmp') });

    await expect(sut.preview({ assetIds: [photo.id] })).resolves.toEqual({
      count: 1,
      skipped: 0,
      raws: ['img_1.ARW'],
      days: 30,
    });
    expect(existsSync(photo.path)).toBe(true);
    await sut.delete(auth, { assetIds: [photo.id] });
    expect(existsSync(photo.path)).toBe(false);
    expect(existsSync(join(root, 'Cena/img_1.ARW'))).toBe(true);
    expect(existsSync(join(root, 'Cena/IMG_1.xmp'))).toBe(true);
  });

  it('hides the album of a folder while all its photos are in the trash', async () => {
    const { ctx, sut, folders, auth, newPhoto } = await setup();
    const photo = await newPhoto('Navidades/Casa/a.jpg');
    await folders.apply();
    folders.albumRefreshDelayMs = 0;
    await ctx.get(AlbumRepository).updateThumbnails();
    const getSeen = async () => {
      const albums = await ctx.get(AlbumRepository).getAll(auth.user.id, { isOwned: false });
      return albums.map(({ id, albumName, albumThumbnailAssetId }) => ({ id, albumName, albumThumbnailAssetId }));
    };
    const before = await getSeen();
    expect(before).toEqual([expect.objectContaining({ albumName: 'Navidades/Casa', albumThumbnailAssetId: photo.id })]);

    await sut.delete(auth, { assetIds: [photo.id] });

    await vi.waitFor(() => expect(getSeen()).resolves.toEqual([]), 5000);

    const [change] = await folders.getChanges();
    await folders.undoChange(auth, change.at);

    await vi.waitFor(() => expect(getSeen()).resolves.toEqual(before), 5000);
  });

  it('takes the video of a motion photo with it, and back', async () => {
    const { sut, folders, auth, newPhoto, getAsset } = await setup();
    const motion = await newPhoto('Cena/IMG_1.mov', { visibility: AssetVisibility.Hidden });
    const photo = await newPhoto('Cena/IMG_1.heic', { livePhotoVideoId: motion.id });
    await expect(sut.delete(auth, { assetIds: [photo.id] })).resolves.toMatchObject({ deletedIds: [photo.id] });
    expect(existsSync(motion.path)).toBe(false);
    const [change] = await folders.getChanges();
    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });
    expect(existsSync(motion.path)).toBe(true);
    await expect(getAsset(photo.id)).resolves.toMatchObject({ livePhotoVideoId: motion.id, deletedAt: null });
    await expect(getAsset(motion.id)).resolves.toMatchObject({ visibility: AssetVisibility.Hidden, deletedAt: null });
  });

  it('never touches photos out of the shared folders, nor missing files', async () => {
    const { ctx, sut, folders, auth, newPhoto, getAsset } = await setup();
    const { asset: own } = await ctx.newAsset({ ownerId: auth.user.id, visibility: AssetVisibility.Timeline });
    const missing = await newPhoto('Cena/a.jpg');
    await rm(missing.path);
    const assetIds = [own.id, missing.id];
    await expect(sut.preview({ assetIds })).resolves.toMatchObject({ count: 0, skipped: 2 });
    await expect(sut.delete(auth, { assetIds })).resolves.toMatchObject({ deletedIds: [], skipped: 2 });
    await expect(getAsset(own.id)).resolves.toMatchObject({ deletedAt: null });
    await expect(folders.getChanges()).resolves.toEqual([]);
  });

  it('logs many photos in groups of the same batch, and undoes each one', async () => {
    const { ctx, sut, folders, auth, newPhoto, getCover } = await setup();
    const photos = [];
    for (let index = 0; index < 30; index++) {
      photos.push(await newPhoto(`Cena/${index}.jpg`, { fileCreatedAt: new Date(day.getTime() - index * 1000) }));
    }
    const kept = await newPhoto('Cena/kept.jpg', { fileCreatedAt: new Date('2000-01-01') });
    const ids = photos.map(({ id }) => id);
    const { album } = await ctx.newAlbum({ ownerId: auth.user.id }, [...ids, kept.id]);
    await ctx.get(AlbumRepository).update(album.id, { albumThumbnailAssetId: ids[0] }, auth.user.id);

    await expect(sut.delete(auth, { assetIds: ids, batch: 'all' })).resolves.toMatchObject({ deletedIds: ids });
    await expect(getCover(album.id)).resolves.toBe(kept.id);
    const changes = await folders.getChanges();
    expect(changes.map(({ body }) => [body.batch, (body.assetIds as string[]).length])).toEqual([
      ['all', 5],
      ['all', 25],
    ]);
    for (const { at } of changes) {
      await folders.undoChange(auth, at);
    }
    expect(photos.every(({ path }) => existsSync(path))).toBe(true);
    await expect(getCover(album.id)).resolves.toBe(ids[0]);
  });

  it('keeps the cover that someone chose in the meantime', async () => {
    const { ctx, sut, folders, auth, newPhoto, getCover } = await setup();
    const [first, second, third] = [
      await newPhoto('Cena/a.jpg'),
      await newPhoto('Cena/b.jpg', { fileCreatedAt: new Date('2001-01-01') }),
      await newPhoto('Cena/c.jpg', { fileCreatedAt: new Date('2000-01-01') }),
    ];
    const { album } = await ctx.newAlbum({ ownerId: auth.user.id }, [first.id, second.id, third.id]);
    const choose = (id: string) =>
      ctx.get(AlbumRepository).update(album.id, { albumThumbnailAssetId: id }, auth.user.id);
    await choose(first.id);
    await sut.delete(auth, { assetIds: [first.id] });
    await expect(getCover(album.id)).resolves.toBe(second.id);
    await choose(third.id);
    const [change] = await folders.getChanges();
    await folders.undoChange(auth, change.at);
    await expect(getCover(album.id)).resolves.toBe(third.id);
  });

  it('does not replace a new file with the same name when undoing', async () => {
    const { sut, folders, auth, newPhoto, getAsset } = await setup();
    const photo = await newPhoto('Cena/a.jpg');
    await sut.delete(auth, { assetIds: [photo.id] });
    await writeFile(photo.path, 'new');
    const [change] = await folders.getChanges();
    await folders.undoChange(auth, change.at);
    const { originalPath } = await getAsset(photo.id);
    expect(originalPath).not.toBe(photo.path);
    await expect(stat(photo.path)).resolves.toMatchObject({ size: 3 });
    await expect(stat(originalPath)).resolves.toMatchObject({ size: 'Cena/a.jpg'.length });
  });

  it('can undo again when some photos could not be put back', async () => {
    const { sut, folders, repeats, auth, newPhoto } = await setup();
    const [first, second] = [await newPhoto('Cena/a.jpg'), await newPhoto('Cena/b.jpg')];
    await sut.delete(auth, { assetIds: [first.id, second.id] });
    const [change] = await folders.getChanges();
    vi.spyOn(folders, 'moveFile').mockRejectedValueOnce(new Error('busy'));
    await expect(folders.undoChange(auth, change.at)).rejects.toThrow('1 photos could not be put back');
    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });
    expect([first, second].every(({ path }) => existsSync(path))).toBe(true);
    await expect(repeats.repeatsRepository.getCopies([first.id, second.id])).resolves.toHaveLength(2);
  });

  it('answers before the end when it takes long, and goes on', async () => {
    const { sut, auth, newPhoto } = await setup();
    const photo = await newPhoto('Cena/a.jpg');
    sut.waitMs = 0;
    await expect(sut.delete(auth, { assetIds: [photo.id] })).resolves.toMatchObject({ running: true, deletedIds: [] });
    await vi.waitFor(() => expect(existsSync(photo.path)).toBe(false));
    await sut.onShutdown();
  });

  it('refuses without the trash of Immich or while the files are being written', async () => {
    const { ctx, sut, writer, auth, newPhoto } = await setup();
    const { id, path } = await newPhoto('Cena/a.jpg');
    vi.spyOn(writer, 'getStatus').mockResolvedValueOnce({ running: true } as any);
    await expect(sut.delete(auth, { assetIds: [id] })).rejects.toThrow('being written');
    await ctx.get(SystemMetadataRepository).set('system-config' as any, { trash: { enabled: false } } as any);
    await expect(sut.preview({ assetIds: [id] })).rejects.toThrow('Turn on the trash');
    await expect(sut.delete(auth, { assetIds: [id] })).rejects.toThrow('Turn on the trash');
    expect(existsSync(path)).toBe(true);
  });
});
