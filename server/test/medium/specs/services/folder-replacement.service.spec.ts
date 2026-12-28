import { Reflector } from '@nestjs/core';
import { Kysely } from 'kysely';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetFileType, AssetStatus, AssetVisibility, JobName, MetadataKey } from 'src/enum.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { FolderMetadataRepository } from 'src/folder-permissions/file-metadata.repository.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { FolderRenameRepository } from 'src/folder-permissions/folder-rename.repository.js';
import { FolderRenameService } from 'src/folder-permissions/folder-rename.service.js';
import { RepeatsRepository } from 'src/folder-permissions/repeats.repository.js';
import { RepeatsService } from 'src/folder-permissions/repeats.service.js';
import { FolderReplacementAdminController } from 'src/folder-permissions/replacement.controller.js';
import { FrameMatrix } from 'src/folder-permissions/replacement.js';
import { FolderReplacementRepository } from 'src/folder-permissions/replacement.repository.js';
import { FolderReplacementService } from 'src/folder-permissions/replacement.service.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MetadataRepository } from 'src/repositories/metadata.repository.js';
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
import { MetadataService } from 'src/services/metadata.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const env = vi.hoisted(() => {
  const base = `/tmp/folder-replacement-${process.pid}`;
  process.env.FOLDER_PERMISSIONS_FILE = `${base}/permissions.yaml`;
  process.env.FOLDER_PERMISSIONS_LOG = `${base}/changes.jsonl`;
  process.env.FOLDER_PERMISSIONS_TRASH = `${base}/trash`;
  process.env.FOLDER_PERMISSIONS_BACKUPS = `${base}/backups`;
  return { base };
});

const real = [
  AlbumRepository,
  AlbumUserRepository,
  AssetJobRepository,
  AssetRepository,
  ClusterGroupRepository,
  ConfigRepository,
  CryptoRepository,
  LibraryRepository,
  MetadataRepository,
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

const exiftool = new FolderExifRepository();

const TINY_JPEG =
  '/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAAGAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AH//Z';

const newJpeg = (width: number, height: number) => {
  const data = Buffer.from(TINY_JPEG, 'base64');
  const position = data.indexOf(Buffer.from([0xff, 0xc0]));
  data.writeUInt16BE(height, position + 5);
  data.writeUInt16BE(width, position + 7);
  return data;
};

type PhotoOptions = { width: number; height: number; tags?: Record<string, unknown> };

const mirrored: FrameMatrix = [
  [-1, 0, 1],
  [0, 1, 0],
];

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
  const { ctx: writerContext, sut: writer } = newMediumService(FolderMetadataService, options);
  writer.folder = join(env.base, 'metadata');
  writer.metadataFileRepository = folders.metadataFileRepository;
  writer.exifFileRepository = exiftool;
  const { ctx: context, sut } = newMediumService(FolderReplacementService, options);
  const replacementRepository = new FolderReplacementRepository(database);
  Object.assign(sut, { folders, repeats, metadataWriter: writer, exifFileRepository: exiftool, replacementRepository });
  sut.onAppBootstrap();
  const { ctx: renameContext, sut: renamer } = newMediumService(FolderRenameService, options);
  Object.assign(renamer, { folders, metadataWriter: writer, renameRepository: new FolderRenameRepository(database) });
  const { ctx: metadataContext, sut: metadata } = newMediumService(MetadataService, options);
  const { ctx: libraryContext, sut: scanner } = newMediumService(LibraryService, options);

  for (const item of [ctx, repeatsContext, context, renameContext, metadataContext, writerContext, libraryContext]) {
    item.getMock(EventRepository).emit.mockResolvedValue();
    item.getMock(JobRepository).queue.mockResolvedValue();
    item.getMock(JobRepository).queueAll.mockResolvedValue();
    item.getMock(JobRepository).searchJobs.mockResolvedValue([]);
    item.getMock(JobRepository).getJobCounts.mockResolvedValue({ active: 0, waiting: 0, delayed: 0 } as any);
  }

  const { user: admin } = await ctx.newUser({ isAdmin: true, name: 'Víctor' });
  const { user: aunt } = await ctx.newUser({ clusterGroupId: admin.clusterGroupId, name: 'Carmen' });
  for (const name of ['Camera Scan', 'Cena', 'Navidades']) {
    await mkdir(join(root, name), { recursive: true });
  }
  await writeFile(
    process.env.FOLDER_PERMISSIONS_FILE!,
    `root: ${root}\nunits:\n  Camera Scan:\n    groups: {}\n  Cena:\n    groups: {}\n  Navidades:\n    people:\n      ${aunt.email}: view\ngroups: {}\n`,
  );
  await expect(folders.apply()).resolves.toMatchObject({ errors: [] });
  const libraries = await ctx.get(LibraryRepository).getAll();

  /** What Immich does by itself with a photo that changed */
  const read = async (id: string) => {
    const jobs = context.getMock(JobRepository);
    const names = jobs.queue.mock.calls.map(([job]) => job.name);
    jobs.queue.mockClear();
    if (names.includes(JobName.SidecarWrite)) {
      await metadata.handleSidecarWrite({ id });
    }
    await metadata.handleMetadataExtraction({ id, source: 'sidecar-write' });
  };

  const newPhoto = async (path: string, { width, height, tags }: PhotoOptions) => {
    const library = libraries.find(({ importPaths }) => importPaths.includes(join(root, path.split('/', 1)[0])))!;
    const originalPath = join(root, path);
    await writeFile(originalPath, newJpeg(width, height));
    if (tags) {
      await exiftool.write(originalPath, tags);
    }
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
    });
    await ctx.newExif({ assetId: asset.id, description: '' });
    await read(asset.id);
    return { id: asset.id, ownerId: library.ownerId, path: originalPath };
  };

  const newFace = async (
    { id, ownerId }: { id: string; ownerId: string },
    name: string,
    [x1, y1, x2, y2]: number[],
    [imageWidth, imageHeight]: number[],
  ) => {
    const { result } = await ctx.newPerson({ ownerId, name });
    const { assetFace } = await ctx.newAssetFace({
      assetId: id,
      personGroupId: result.personGroupId,
      boundingBoxX1: x1,
      boundingBoxY1: y1,
      boundingBoxX2: x2,
      boundingBoxY2: y2,
      imageWidth,
      imageHeight,
    });
    return { id: assetFace.id, personGroupId: result.personGroupId };
  };

  const getData = async (id: string) => {
    const asset = await getAsset(id);
    const [snapshot] = await folders.snapshotAssets(asset.ownerId, [id], { withTags: true });
    const faces = await repeats.repeatsRepository.getFaces([id]);
    const { updatedAt: _, updateId: __, ...rest } = asset;
    return { snapshot, faces, asset: rest };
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
  return {
    ctx,
    context,
    sut,
    renamer,
    writer,
    folders,
    auth,
    metadata,
    writerContext,
    newPhoto,
    newFace,
    read,
    getAsset,
    getData,
    getCover,
    scan,
  };
};

beforeAll(async () => {
  database = await getKyselyDB();
  StorageCore.setMediaLocation(env.base);
});

afterAll(() => exiftool.end());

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

describe(FolderReplacementService.name, () => {
  it('is only for the administrator', () => {
    for (const method of ['previewReplacements', 'replaceFolderAssets'] as const) {
      const handler = FolderReplacementAdminController.prototype[method];
      expect(new Reflector().get(MetadataKey.AuthRoute, handler)).toMatchObject({ admin: true });
    }
  });

  it('gives an old photo a better file, with everything that its copies had, and back', async () => {
    const { ctx, sut, writer, folders, auth, newPhoto, newFace, read, getAsset, getData, getCover, scan } =
      await setup();
    const old = await newPhoto('Navidades/Scan_1.JPG', {
      width: 1800,
      height: 1200,
      tags: { 'EXIF:DateTimeOriginal': '1987:12:25 21:00:00', 'IFD0:ImageDescription': 'Cena de Navidad' },
    });
    const copy = await newPhoto('Cena/Scan10007.JPG', { width: 900, height: 600, tags: { 'XMP-xmp:Rating': 4 } });
    const fresh = await newPhoto('Camera Scan/CAM_SCAN_1.jpg', {
      width: 6000,
      height: 4000,
      tags: { 'EXIF:DateTimeOriginal': '2026:12:20 11:00:00', 'IFD0:Make': 'SONY' },
    });
    const luis = await newFace(old, 'Luis', [180, 120, 360, 360], [1800, 1200]);
    const ana = await newFace(copy, 'Ana', [450, 60, 540, 180], [900, 600]);
    const { tag } = await ctx.newTag({ userId: copy.ownerId, value: 'Navidad' });
    await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [copy.id] });
    const { album } = await ctx.newAlbum({ ownerId: auth.user.id, albumName: 'Favoritas' }, [copy.id]);
    await ctx.get(AlbumRepository).update(album.id, { albumThumbnailAssetId: copy.id }, auth.user.id);
    const { album: own } = await ctx.newAlbum({ ownerId: auth.user.id, albumName: 'Años 80' }, [old.id]);
    // The names and the data are already inside the old file, as they are after the first night
    await expect(writer.run('nightly')).resolves.toMatchObject({ state: 'finished', failed: 0 });
    await read(old.id);
    await scan();
    for (const { id } of [old, copy, fresh]) {
      const { originalPath } = await getAsset(id);
      const { mtime } = await stat(originalPath);
      await database.updateTable('asset').set({ fileModifiedAt: mtime }).where('id', '=', id).execute();
    }
    const before = await Promise.all([old, copy, fresh].map(({ id }) => getData(id)));
    const file = await readFile(old.path);

    const items = [
      {
        newPath: 'Camera Scan/CAM_SCAN_1.jpg',
        old: [
          { path: 'Navidades/Scan_1.JPG', matrix: mirrored },
          { path: 'Cena/Scan10007.JPG', matrix: mirrored },
        ],
      },
    ];
    const [preview] = await sut.preview({ items });
    expect(preview).toMatchObject({
      missing: [],
      fresh: { folder: 'Camera Scan' },
      old: { folder: 'Navidades', name: 'Scan_1.JPG' },
      others: [{ folder: 'Cena' }],
      name: 'CAM_SCAN_1.jpg',
      faces: [{ name: 'Luis', before: [0.1, 0.1, 0.2, 0.3], after: [0.8, 0.1, 0.9, 0.3] }],
      addedPeople: ['Ana'],
      date: '1987-12-25T21:00:00.000Z',
      hasDate: true,
      description: 'Cena de Navidad',
      rating: 4,
      tags: ['Navidad'],
    });
    expect(preview.problem).toBeUndefined();

    await expect(sut.replace(auth, { items, batch: 'test' })).resolves.toEqual({
      replaced: [{ newPath: 'Camera Scan/CAM_SCAN_1.jpg', id: old.id }],
      skipped: [],
    });
    const path = join(root, 'Navidades/CAM_SCAN_1.jpg');
    const check = async () => {
      const { snapshot, faces, asset } = await getData(old.id);
      expect(snapshot).toMatchObject({ description: 'Cena de Navidad', rating: 4, tags: ['Navidad'] });
      expect(new Date(snapshot.dateTimeOriginal!)).toEqual(new Date('1987-12-25T21:00:00.000Z'));
      expect(asset).toMatchObject({
        originalPath: path,
        originalFileName: 'CAM_SCAN_1.jpg',
        status: AssetStatus.Active,
      });
      expect(asset).toMatchObject({ width: 6000, height: 4000 });
      expect(faces.toSorted((a, b) => a.name.localeCompare(b.name))).toMatchObject([
        { name: 'Ana', x1: 2400, y1: 400, x2: 3000, y2: 1200, imageWidth: 6000, imageHeight: 4000 },
        { id: luis.id, name: 'Luis', x1: 4800, y1: 400, x2: 5400, y2: 1200, imageWidth: 6000, imageHeight: 4000 },
      ]);
    };
    await check();
    await read(old.id);
    await check();
    // The next night everything goes inside the new file, and reading it again changes nothing
    await expect(writer.run('nightly')).resolves.toMatchObject({ state: 'finished', failed: 0 });
    expect(existsSync(`${path}.xmp`)).toBe(false);
    const written = await ctx.get(MetadataRepository).readTags(path);
    expect(written).toMatchObject({
      Make: 'SONY',
      ImageDescription: 'Cena de Navidad',
      ImageWidth: 6000,
      TagsList: ['Navidad'],
      RegionInfo: {
        RegionList: [
          { Name: 'Ana', Area: { X: 0.45, Y: 0.2, W: 0.1, H: 0.2 } },
          { Name: 'Luis', Area: { X: 0.85, Y: 0.2, W: 0.1, H: 0.2 } },
        ],
      },
    });
    expect(String(written.DateTimeOriginal)).toMatch(/^1987-12-25T21:00:00/);
    await read(old.id);
    await check();

    for (const { id, path } of [copy, fresh]) {
      expect(existsSync(path)).toBe(false);
      await expect(getAsset(id)).resolves.toMatchObject({ status: AssetStatus.Trashed, isOffline: true });
    }
    await expect(getCover(album.id)).resolves.toBe(old.id);
    await expect(ctx.get(AlbumRepository).getAssetIds(own.id, [old.id])).resolves.toEqual(new Set([old.id]));
    await expect(readdir(join(root, 'Navidades'))).resolves.toEqual(['CAM_SCAN_1.jpg']);
    await expect(scan()).resolves.toEqual([]);
    await expect(sut.getRenames()).resolves.toEqual([]);

    const [change] = await folders.getChanges();
    expect(change).toMatchObject({ fields: ['replacement'], assetIds: [old.id], undone: false });
    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });
    await expect(readFile(old.path)).resolves.toEqual(file);
    await read(old.id);
    const after = await Promise.all([old, copy, fresh].map(({ id }) => getData(id)));
    expect(after).toEqual(before);
    // The data to write the next night
    await expect(readdir(join(root, 'Navidades'))).resolves.toEqual(['Scan_1.JPG', 'Scan_1.JPG.xmp']);
    await expect(getCover(album.id)).resolves.toBe(copy.id);
    await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [old.id])).resolves.toEqual(new Set());
    await expect(repeatedFaces(ana.personGroupId)).resolves.toBe(1);
    await expect(scan()).resolves.toEqual([]);
    await expect(folders.redoChange(auth, change.at)).rejects.toThrow('Open the list');
  });

  it('puts the old photos back when their folders have other names now', async () => {
    const { sut, renamer, folders, auth, newPhoto, getAsset, scan } = await setup();
    for (const name of ['Navidades/Casa', 'Cena/Copias', 'Camera Scan/Rollo']) {
      await mkdir(join(root, name));
    }
    const old = await newPhoto('Navidades/Casa/Scan_1.JPG', { width: 1800, height: 1200 });
    const copy = await newPhoto('Cena/Copias/Scan10007.JPG', { width: 900, height: 600 });
    const fresh = await newPhoto('Camera Scan/Rollo/CAM_SCAN_1.jpg', { width: 6000, height: 4000 });
    await newPhoto('Cena/Copias/otra.jpg', { width: 900, height: 600 });
    await newPhoto('Camera Scan/Rollo/otra.jpg', { width: 900, height: 600 });
    const file = await readFile(old.path);
    const { replaced } = await sut.replace(auth, {
      items: [
        {
          newPath: 'Camera Scan/Rollo/CAM_SCAN_1.jpg',
          old: [
            { path: 'Navidades/Casa/Scan_1.JPG', matrix: mirrored },
            { path: 'Cena/Copias/Scan10007.JPG', matrix: mirrored },
          ],
        },
      ],
    });
    expect(replaced).toHaveLength(1);
    const [change] = await folders.getChanges();
    await renamer.rename(auth, { folder: 'Navidades/Casa', name: 'Casa 2' });
    await renamer.rename(auth, { folder: 'Cena/Copias', name: 'Copias 2' });
    await renamer.rename(auth, { folder: 'Camera Scan/Rollo', name: 'Rollo 2' });

    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });

    await expect(readFile(join(root, 'Navidades/Casa 2/Scan_1.JPG'))).resolves.toEqual(file);
    for (const [id, path] of [
      [old.id, 'Navidades/Casa 2/Scan_1.JPG'],
      [copy.id, 'Cena/Copias 2/Scan10007.JPG'],
      [fresh.id, 'Camera Scan/Rollo 2/CAM_SCAN_1.jpg'],
    ]) {
      await expect(getAsset(id)).resolves.toMatchObject({ originalPath: join(root, path), deletedAt: null });
      expect(existsSync(join(root, path))).toBe(true);
    }
    for (const path of ['Navidades/Casa', 'Cena/Copias', 'Camera Scan/Rollo']) {
      expect(existsSync(join(root, path))).toBe(false);
    }
    await expect(scan()).resolves.toEqual([]);
  });

  it('does not give the day of the scan to a photo without a date', async () => {
    const { sut, folders, auth, newPhoto, read, getData } = await setup();
    const old = await newPhoto('Navidades/a.jpg', { width: 1800, height: 1200 });
    await newPhoto('Camera Scan/b.jpg', {
      width: 6000,
      height: 4000,
      tags: {
        'EXIF:DateTimeOriginal': '2026:12:20 11:00:00',
        'EXIF:CreateDate': '2026:12:20 11:00:00',
        'XMP-xmp:CreateDate': '2026:12:20 11:00:00',
        'XMP-photoshop:DateCreated': '2026:12:20 11:00:00',
        'IPTC:DateCreated': '2026:12:20',
      },
    });
    const before = await getData(old.id);
    const items = [{ newPath: 'Camera Scan/b.jpg', old: [{ path: 'Navidades/a.jpg', matrix: mirrored }] }];
    await expect(sut.preview({ items })).resolves.toMatchObject([{ hasDate: false }]);
    await expect(sut.replace(auth, { items })).resolves.toMatchObject({ skipped: [] });
    await read(old.id);
    const { snapshot, asset } = await getData(old.id);
    expect(snapshot.dateTimeOriginal).toEqual(before.snapshot.dateTimeOriginal);
    expect(asset).toMatchObject({ width: 6000, localDateTime: before.asset.localDateTime });

    // What someone writes afterwards stays when the replacement is undone
    await database.updateTable('asset_exif').set({ description: 'En casa' }).where('assetId', '=', old.id).execute();
    const [change] = await folders.getChanges();
    await folders.undoChange(auth, change.at);
    await read(old.id);
    await expect(getData(old.id)).resolves.toMatchObject({
      snapshot: { ...before.snapshot, description: 'En casa' },
      asset: { width: 1800 },
    });
  });

  it('only takes the date of the scan when someone corrected it', async () => {
    const { sut, newPhoto, read } = await setup();
    const scanned = { 'EXIF:DateTimeOriginal': '2006:03:15 18:20:30', 'EXIF:CreateDate': '2006:03:15 18:20:30' };
    const photos = {
      scan: scanned,
      written: { ...scanned, 'EXIF:DateTimeOriginal': '1987:12:25 21:00:00' },
    };
    for (const [name, tags] of Object.entries(photos)) {
      await newPhoto(`Navidades/${name}.jpg`, { width: 1800, height: 1200 });
      await newPhoto(`Camera Scan/${name}.jpg`, { width: 6000, height: 4000, tags });
    }
    await newPhoto('Navidades/edited.jpg', { width: 1800, height: 1200 });
    const edited = await newPhoto('Camera Scan/edited.jpg', { width: 6000, height: 4000, tags: scanned });
    await exiftool.write(`${edited.path}.xmp`, { 'XMP-exif:DateTimeOriginal': '1990:01:01 10:00:00' });
    await database
      .insertInto('asset_file')
      .values({ assetId: edited.id, type: AssetFileType.Sidecar, path: `${edited.path}.xmp` })
      .execute();
    await read(edited.id);

    const items = ['scan', 'written', 'edited'].map((name) =>
      toItem(`Camera Scan/${name}.jpg`, `Navidades/${name}.jpg`),
    );
    await expect(sut.preview({ items })).resolves.toMatchObject([
      { hasDate: false, date: day.toISOString() },
      { hasDate: true, date: '1987-12-25T21:00:00.000Z' },
      { hasDate: true, date: '1990-01-01T10:00:00.000Z' },
    ]);
  });

  it('uses another copy when the old photo is gone, and skips what it cannot replace', async () => {
    const { sut, auth, newPhoto } = await setup();
    const copy = await newPhoto('Cena/copy.jpg', { width: 1800, height: 1200 });
    await newPhoto('Cena/large.jpg', { width: 9000, height: 6000 });
    await newPhoto('Navidades/alone.jpg', { width: 900, height: 600 });
    await newPhoto('Camera Scan/a.jpg', { width: 6000, height: 4000 });
    await newPhoto('Camera Scan/b.jpg', { width: 6000, height: 4000 });
    const items = [
      toItem('Camera Scan/a.jpg', 'Navidades/gone.jpg', 'Cena/copy.jpg'),
      toItem('Camera Scan/b.jpg', 'Cena/large.jpg'),
      toItem('Camera Scan/c.jpg', 'Navidades/alone.jpg'),
    ];
    await expect(sut.preview({ items })).resolves.toMatchObject([
      { missing: ['Navidades/gone.jpg'], old: { id: copy.id } },
      { problem: 'smaller' },
      { problem: 'missing-new' },
    ]);
    await expect(sut.replace(auth, { items })).resolves.toEqual({
      replaced: [{ newPath: 'Camera Scan/a.jpg', id: copy.id }],
      skipped: [
        { newPath: 'Camera Scan/b.jpg', reason: 'smaller' },
        { newPath: 'Camera Scan/c.jpg', reason: 'missing-new' },
      ],
    });
    await expect(sut.replace(auth, { items: [items[0]] })).resolves.toMatchObject({
      skipped: [{ reason: 'missing-new' }],
    });
  });

  it('gives the photos that were replaced before their new name, wherever they are now', async () => {
    const { sut, folders, auth, newPhoto, read, getAsset, getData, scan } = await setup();
    const old = await newPhoto('Navidades/Scan_1.JPG', {
      width: 1800,
      height: 1200,
      tags: { 'IFD0:ImageDescription': 'Cena de Navidad' },
    });
    const fresh = await newPhoto('Camera Scan/CAM_1.jpg', { width: 6000, height: 4000 });
    const taken = await newPhoto('Cena/CAM_1.jpg', { width: 300, height: 200 });
    await newPhoto('Camera Scan/CAM_2.jpg', { width: 6000, height: 4000 });
    const other = await newPhoto('Cena/Scan_2.JPG', { width: 1800, height: 1200 });
    const before = await getData(old.id);
    const file = await readFile(old.path);

    // As the first version did it
    const rename = vi.spyOn(sut as any, 'rename').mockImplementation((asset: any) => asset.originalPath);
    await sut.replace(auth, { items: [toItem('Camera Scan/CAM_1.jpg', 'Navidades/Scan_1.JPG')] });
    rename.mockRestore();
    const log = await readFile(process.env.FOLDER_PERMISSIONS_LOG!, 'utf8');
    await writeFile(process.env.FOLDER_PERMISSIONS_LOG!, log.replace('"fileName":"Scan_1.JPG",', ''));
    await sut.replace(auth, { items: [toItem('Camera Scan/CAM_2.jpg', 'Cena/Scan_2.JPG')] });
    await expect(getAsset(other.id)).resolves.toMatchObject({ originalPath: join(root, 'Cena/CAM_2.jpg') });
    await read(old.id);
    expect(existsSync(`${old.path}.xmp`)).toBe(true);

    await expect(folders.moveAssets(auth, { assetIds: [old.id], folder: 'Cena' })).resolves.toMatchObject({ moved: 1 });
    await expect(sut.getRenames()).resolves.toEqual([
      { id: old.id, folder: 'Cena', from: 'Scan_1.JPG', to: 'CAM_1.jpg' },
    ]);
    await expect(sut.renameReplaced(auth)).resolves.toEqual({ renamed: 1 });
    await expect(sut.getRenames()).resolves.toEqual([]);
    await expect(sut.renameReplaced(auth)).resolves.toEqual({ renamed: 0 });
    const path = join(root, 'Cena/CAM_1 (2).jpg');
    await expect(getAsset(old.id)).resolves.toMatchObject({
      originalPath: path,
      originalFileName: 'CAM_1 (2).jpg',
      width: 6000,
    });
    await expect(getAsset(taken.id)).resolves.toMatchObject({ originalPath: taken.path });
    expect(existsSync(`${path}.xmp`)).toBe(true);
    await read(old.id);
    await expect(getData(old.id)).resolves.toMatchObject({ snapshot: { description: 'Cena de Navidad' } });
    await expect(scan()).resolves.toEqual([]);

    const [renamed, moved, , replaced] = await folders.getChanges();
    expect(renamed).toMatchObject({ fields: ['rename'], undone: false });
    await expect(folders.undoChange(auth, renamed.at)).resolves.toEqual({ restored: 1 });
    await expect(getAsset(old.id)).resolves.toMatchObject({
      originalPath: join(root, 'Cena/Scan_1.JPG'),
      originalFileName: 'Scan_1.JPG',
    });
    await expect(folders.redoChange(auth, renamed.at)).rejects.toThrow('from the list of replaced photos');
    await expect(sut.renameReplaced(auth)).resolves.toEqual({ renamed: 1 });

    // The move goes back without taking the new name away, and the replacement goes back with the old one
    await expect(folders.undoChange(auth, moved.at)).resolves.toEqual({ restored: 1 });
    await expect(getAsset(old.id)).resolves.toMatchObject({ originalPath: join(root, 'Navidades/CAM_1 (2).jpg') });
    await expect(folders.undoChange(auth, replaced.at)).resolves.toEqual({ restored: 1 });
    await read(old.id);
    await expect(readFile(old.path)).resolves.toEqual(file);
    await expect(getData(old.id)).resolves.toEqual(before);
    await expect(getAsset(fresh.id)).resolves.toMatchObject({ originalPath: fresh.path, status: AssetStatus.Active });
    await expect(sut.getRenames()).resolves.toEqual([]);
    await expect(scan()).resolves.toEqual([]);
  });

  it('gives a better photo that was already in its folder only what it lacks, and back', async () => {
    const { ctx, sut, writer, folders, auth, newPhoto, newFace, read, getAsset, getData, getCover, scan } =
      await setup();
    const scanned = { 'EXIF:DateTimeOriginal': '2026:12:20 11:00:00', 'EXIF:CreateDate': '2026:12:20 11:00:00' };
    const old = await newPhoto('Navidades/Scan_1.JPG', {
      width: 1800,
      height: 1200,
      tags: {
        'EXIF:DateTimeOriginal': '1987:12:25 21:00:00',
        'IFD0:ImageDescription': 'Lo de antes',
        'XMP-xmp:Rating': 4,
      },
    });
    const copy = await newPhoto('Cena/Scan_1.JPG', { width: 900, height: 600 });
    const fresh = await newPhoto('Navidades/CAM_SCAN_1.jpg', {
      width: 6000,
      height: 4000,
      tags: { ...scanned, 'IFD0:ImageDescription': 'Cena de Navidad' },
    });
    const luis = await newFace(fresh, 'Luis', [4800, 400, 5400, 1200], [6000, 4000]);
    const carmen = await newFace(fresh, 'Carmen', [600, 400, 1200, 1200], [6000, 4000]);
    const eva = await newFace(fresh, 'Eva', [2000, 3000, 2400, 3400], [6000, 4000]);
    const addFace = (assetId: string, personGroupId: string, [x1, y1, x2, y2]: number[]) =>
      ctx.newAssetFace({
        assetId,
        personGroupId,
        boundingBoxX1: x1,
        boundingBoxY1: y1,
        boundingBoxX2: x2,
        boundingBoxY2: y2,
        imageWidth: 1800,
        imageHeight: 1200,
      });
    await addFace(old.id, luis.personGroupId, [190, 130, 370, 370]);
    // The same person, created twice
    await newFace(old, 'Eva', [1090, 900, 1210, 1080], [1800, 1200]);
    await newFace(old, 'Pedro', [1440, 120, 1620, 360], [1800, 1200]);
    const ana = await newFace(old, 'Ana', [720, 120, 900, 360], [1800, 1200]);
    await newFace(copy, 'Rosa', [90, 300, 180, 420], [900, 600]);
    const { tag } = await ctx.newTag({ userId: old.ownerId, value: 'Navidad' });
    await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [old.id] });
    const { album } = await ctx.newAlbum({ ownerId: auth.user.id, albumName: 'Favoritas' }, [old.id]);
    await ctx.get(AlbumRepository).update(album.id, { albumThumbnailAssetId: old.id }, auth.user.id);
    const before = await Promise.all([old, copy, fresh].map(({ id }) => getData(id)));
    const file = await readFile(fresh.path);

    const items = [
      { ...toItem('Navidades/CAM_SCAN_1.jpg', 'Navidades/Scan_1.JPG', 'Cena/Scan_1.JPG'), folder: 'Navidades' },
    ];
    const [preview] = await sut.preview({ items });
    expect(preview).toMatchObject({
      folder: 'Navidades',
      name: 'CAM_SCAN_1.jpg',
      addedPeople: ['Rosa'],
      date: '1987-12-25T21:00:00.000Z',
      hasDate: true,
      description: 'Cena de Navidad',
      rating: 4,
      tags: ['Navidad'],
      unused: [{ field: 'description', description: 'Lo de antes' }],
    });
    expect(preview.problem).toBeUndefined();
    expect(Object.fromEntries(preview.faces.map(({ name, before, after }) => [name, [!!before, after]]))).toEqual({
      Luis: [true, [0.8, 0.1, 0.9, 0.3]],
      Eva: [true, [0.333333, 0.75, 0.4, 0.85]],
      Pedro: [true, null],
      Ana: [true, [0.5, 0.1, 0.6, 0.3]],
      Carmen: [false, [0.1, 0.1, 0.2, 0.3]],
    });

    await expect(sut.replace(auth, { items })).resolves.toEqual({
      replaced: [{ newPath: 'Navidades/CAM_SCAN_1.jpg', id: fresh.id }],
      skipped: [],
    });
    await expect(readFile(fresh.path)).resolves.toEqual(file);
    const check = async () => {
      const { snapshot, faces, asset } = await getData(fresh.id);
      expect(snapshot).toMatchObject({ description: 'Cena de Navidad', rating: 4, tags: ['Navidad'] });
      expect(new Date(snapshot.dateTimeOriginal!)).toEqual(new Date('1987-12-25T21:00:00.000Z'));
      expect(asset).toMatchObject({ originalPath: fresh.path, status: AssetStatus.Active });
      expect(faces.toSorted((a, b) => a.name.localeCompare(b.name))).toMatchObject([
        { name: 'Ana', x1: 3000, y1: 400, x2: 3600, y2: 1200, personGroupId: ana.personGroupId },
        { id: carmen.id, name: 'Carmen' },
        { id: eva.id, name: 'Eva' },
        { id: luis.id, name: 'Luis', x1: 4800, x2: 5400 },
        { name: 'Rosa', x1: 4800, y1: 2000, x2: 5400, y2: 2800 },
      ]);
    };
    await check();
    await read(fresh.id);
    await check();
    await expect(writer.run('nightly')).resolves.toMatchObject({ state: 'finished', failed: 0 });
    await read(fresh.id);
    await check();
    for (const { id, path } of [old, copy]) {
      expect(existsSync(path)).toBe(false);
      await expect(getAsset(id)).resolves.toMatchObject({ status: AssetStatus.Trashed, isOffline: true });
    }
    await expect(getCover(album.id)).resolves.toBe(fresh.id);
    await expect(sut.getRenames()).resolves.toEqual([]);
    await expect(scan()).resolves.toEqual([]);

    const [change] = await folders.getChanges();
    expect(change).toMatchObject({ fields: ['replacement'], assetIds: [fresh.id], undone: false });
    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });
    await read(fresh.id);
    const after = await Promise.all([old, copy, fresh].map(({ id }) => getData(id)));
    expect(after.map(({ snapshot, faces }) => ({ snapshot, faces }))).toEqual(
      before.map(({ snapshot, faces }) => ({ snapshot, faces })),
    );
    await expect(getCover(album.id)).resolves.toBe(old.id);
    await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [fresh.id])).resolves.toEqual(new Set());
    await expect(sut.preview({ items })).resolves.toMatchObject([{ date: '1987-12-25T21:00:00.000Z' }]);
  });

  it('takes a better photo to the folder below, on the day of the old one, and back', async () => {
    const { sut, folders, auth, newPhoto, read, getData } = await setup();
    await mkdir(join(root, 'Navidades/Casa'));
    const old = await newPhoto('Navidades/Casa/a.JPG', { width: 1800, height: 1200 });
    const fresh = await newPhoto('Navidades/b.jpg', {
      width: 6000,
      height: 4000,
      tags: { 'EXIF:DateTimeOriginal': '2026:12:20 11:00:00', 'EXIF:CreateDate': '2026:12:20 11:00:00' },
    });
    const items = [{ ...toItem('Navidades/b.jpg', 'Navidades/Casa/a.JPG'), folder: 'Navidades/Casa' }];
    const expected = { folder: 'Navidades/Casa', name: 'b.jpg', hasDate: false, date: day.toISOString(), unused: [] };
    await expect(sut.preview({ items })).resolves.toMatchObject([expected]);
    await expect(sut.replace(auth, { items, batch: 'test' })).resolves.toMatchObject({ skipped: [] });
    await read(fresh.id);
    const { snapshot, asset } = await getData(fresh.id);
    expect(asset.originalPath).toBe(join(root, 'Navidades/Casa/b.jpg'));
    expect(new Date(snapshot.dateTimeOriginal!)).toEqual(day);
    await expect(readdir(join(root, 'Navidades/Casa'))).resolves.toEqual(['b.jpg', 'b.jpg.xmp']);

    for (const change of await folders.getChanges()) {
      expect(change.body).toMatchObject({ batch: 'test' });
      await folders.undoChange(auth, change.at);
    }
    await read(fresh.id);
    expect(existsSync(old.path)).toBe(true);
    expect(existsSync(fresh.path)).toBe(true);
    // The day of the scan comes back, and is still not taken for the date of the photo
    await expect(sut.preview({ items })).resolves.toMatchObject([expected]);
  });

  it.each(['before', 'after'])(
    'writes the date inside a photo whose sidecar Immich wrote %s it moved',
    async (moment) => {
      const { ctx, sut, folders, metadata, writer, writerContext, auth, newPhoto, getData } = await setup();
      await mkdir(join(root, 'Navidades/Casa'));
      await newPhoto('Navidades/Casa/a.JPG', {
        width: 1800,
        height: 1200,
        tags: { 'EXIF:DateTimeOriginal': '2004:11:21 23:51:37', 'EXIF:OffsetTimeOriginal': '+01:00' },
      });
      const fresh = await newPhoto('Navidades/b.jpg', { width: 6000, height: 4000 });
      const sidecar = `${fresh.path}.xmp`;
      const { movableAssetRepository } = folders;
      const move = movableAssetRepository.move.bind(movableAssetRepository);
      const getForMove = movableAssetRepository.getForMove.bind(movableAssetRepository);
      const write = () => exiftool.write(sidecar, { 'XMP-exif:DateTimeOriginal': '2004:11:21 23:51:37+01:00' });
      vi.spyOn(movableAssetRepository, 'getForMove').mockImplementation(async (ids) => {
        const assets = await getForMove(ids);
        await (moment === 'before' && write());
        return assets;
      });
      // The last steps of the job of Immich, with the path that the photo had when it started
      vi.spyOn(movableAssetRepository, 'move').mockImplementation(async (...args) => {
        await move(...args);
        await (moment === 'after' && write());
        const assets = ctx.get(AssetRepository);
        await assets.upsertFile({ assetId: fresh.id, type: AssetFileType.Sidecar, path: sidecar });
        await assets.unlockProperties(fresh.id, ['dateTimeOriginal', 'timeZone']);
      });
      const items = [{ ...toItem('Navidades/b.jpg', 'Navidades/Casa/a.JPG'), folder: 'Navidades/Casa' }];
      await expect(sut.replace(auth, { items })).resolves.toMatchObject({ skipped: [] });
      const getDate = async () => {
        const { snapshot } = await getData(fresh.id);
        return new Date(snapshot.dateTimeOriginal!);
      };
      const date = new Date('2004-11-21T22:51:37Z');
      await metadata.handleMetadataExtraction({ id: fresh.id, source: 'sidecar-write' });
      await expect(getDate()).resolves.toEqual(moment === 'before' ? day : date);

      const jobs = writerContext.getMock(JobRepository).queueAll;
      await expect(writer.run('nightly')).resolves.toMatchObject({ state: 'finished', written: 0 });
      expect(jobs).toHaveBeenLastCalledWith([{ name: JobName.SidecarCheck, data: { id: fresh.id } }]);
      await metadata.handleSidecarCheck({ id: fresh.id });
      await metadata.handleMetadataExtraction({ id: fresh.id });
      await expect(getDate()).resolves.toEqual(date);

      await expect(writer.run('nightly')).resolves.toMatchObject({ written: 1, sidecarsRemoved: 1, failed: 0 });
      expect(jobs).toHaveBeenLastCalledWith([]);
      await expect(readdir(join(root, 'Navidades/Casa'))).resolves.toEqual(['b.jpg']);
      expect(existsSync(sidecar)).toBe(false);
      await metadata.handleMetadataExtraction({ id: fresh.id });
      await expect(getDate()).resolves.toEqual(date);
    },
  );

  it('waits until Immich writes about a photo before moving it', async () => {
    const { ctx, sut, folders, auth, newPhoto, read, getAsset } = await setup();
    await mkdir(join(root, 'Navidades/Casa'));
    await newPhoto('Navidades/Casa/a.JPG', { width: 1800, height: 1200 });
    const fresh = await newPhoto('Navidades/b.jpg', { width: 6000, height: 4000 });
    ctx.getMock(JobRepository).searchJobs.mockImplementationOnce(async () => {
      await read(fresh.id);
      return [{ id: '1', name: JobName.SidecarWrite, timestamp: 0, data: { id: fresh.id } }];
    });
    const items = [{ ...toItem('Navidades/b.jpg', 'Navidades/Casa/a.JPG'), folder: 'Navidades/Casa' }];
    await expect(sut.replace(auth, { items })).resolves.toMatchObject({ skipped: [] });
    const { originalPath } = await getAsset(fresh.id);
    expect(originalPath).toBe(join(root, 'Navidades/Casa/b.jpg'));
    const [asset] = await folders.metadataFileRepository.getAssetsByIds([fresh.id]);
    expect(asset).toMatchObject({ sidecarPath: `${originalPath}.xmp`, lockedProperties: null });
  });

  it('leaves a photo that stays as it was when something fails halfway', async () => {
    const { sut, auth, newPhoto, newFace, read, getData } = await setup();
    const old = await newPhoto('Navidades/a.JPG', { width: 1800, height: 1200, tags: { 'XMP-xmp:Rating': 4 } });
    const fresh = await newPhoto('Navidades/b.jpg', { width: 6000, height: 4000 });
    await newFace(old, 'Luis', [180, 120, 360, 360], [1800, 1200]);
    const before = await Promise.all([old, fresh].map(({ id }) => getData(id)));
    vi.spyOn(sut.repeats, 'removeCopy').mockRejectedValue(new Error('Disk full'));
    const items = [{ ...toItem('Navidades/b.jpg', 'Navidades/a.JPG'), folder: 'Navidades' }];
    await expect(sut.replace(auth, { items })).resolves.toMatchObject({ skipped: [{ reason: 'failed' }] });
    await read(fresh.id);
    const after = await Promise.all([old, fresh].map(({ id }) => getData(id)));
    expect(after.map(({ snapshot, faces }) => ({ snapshot, faces }))).toEqual(
      before.map(({ snapshot, faces }) => ({ snapshot, faces })),
    );
    expect(existsSync(old.path)).toBe(true);
  });

  it('leaves everything as it was when something fails halfway', async () => {
    const { sut, auth, newPhoto, newFace, read, getData } = await setup();
    const old = await newPhoto('Navidades/a.jpg', { width: 1800, height: 1200 });
    const fresh = await newPhoto('Camera Scan/b.jpg', { width: 6000, height: 4000 });
    await newFace(old, 'Luis', [180, 120, 360, 360], [1800, 1200]);
    const before = await Promise.all([old, fresh].map(({ id }) => getData(id)));
    const file = await readFile(old.path);
    const save = vi.spyOn(sut.replacementRepository, 'rename').mockRejectedValueOnce(new Error('No connection'));
    const items = [toItem('Camera Scan/b.jpg', 'Navidades/a.jpg')];
    const failed = { replaced: [], skipped: [{ newPath: 'Camera Scan/b.jpg', reason: 'failed' }] };
    await expect(sut.replace(auth, { items })).resolves.toEqual(failed);
    expect(save).toHaveBeenCalled();
    await expect(readFile(old.path)).resolves.toEqual(file);
    await read(old.id);
    await expect(Promise.all([old, fresh].map(({ id }) => getData(id)))).resolves.toEqual(before);

    vi.spyOn(sut.repeats, 'removeCopy').mockRejectedValue(new Error('Disk full'));
    await expect(sut.replace(auth, { items })).resolves.toEqual(failed);
    await expect(readFile(old.path)).resolves.toEqual(file);
    await read(old.id);
    await expect(Promise.all([old, fresh].map(({ id }) => getData(id)))).resolves.toEqual(before);
  });
});

const toItem = (newPath: string, ...paths: string[]) => ({
  newPath,
  old: paths.map((path) => ({ path, matrix: mirrored })),
});

const repeatedFaces = async (personGroupId: string) => {
  const faces = await database
    .selectFrom('asset_face')
    .select('id')
    .where('personGroupId', '=', personGroupId)
    .where('deletedAt', 'is', null)
    .execute();
  return faces.length;
};
