import { Kysely } from 'kysely';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AssetFileType, AssetStatus, AssetVisibility } from 'src/enum.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { FolderMetadataRepository } from 'src/folder-permissions/file-metadata.repository.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { RepeatsRepository } from 'src/folder-permissions/repeats.repository.js';
import { RepeatsService } from 'src/folder-permissions/repeats.service.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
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
import { SearchRepository } from 'src/repositories/search.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { ViewRepository } from 'src/repositories/view-repository.js';
import { DB } from 'src/schema/index.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const decodeImage = async (path: string) => {
  const shade = Number(await readFile(path, 'utf8'));
  const pixels = { data: Buffer.alloc(8 * 6 * 4, shade), width: 8, height: 6 };
  return { pixels: () => Promise.resolve(pixels), [Symbol.dispose]: () => {} };
};

const env = vi.hoisted(() => {
  const base = `/tmp/folder-repeats-${process.pid}`;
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
  CryptoRepository,
  LibraryRepository,
  MetadataRepository,
  PartnerRepository,
  PersonRepository,
  PersonUserRepository,
  StorageRepository,
  TagRepository,
  UserRepository,
  ViewRepository,
];
const mock = [EventRepository, JobRepository, LoggingRepository, ResourceRepository];

let database: Kysely<DB>;
let root: string;

const segment = (marker: number, body: Buffer) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, body]);
};

/** A small file with the structure of a JPG, enough for ExifTool to read the description written inside */
const jpg = (pixels: string, comment?: string) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...(comment ? [segment(0xfe, Buffer.from(comment))] : []),
    segment(0xc0, Buffer.from([8, 0, 8, 0, 8, 1, 1, 0x11, 0])),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from(pixels),
    Buffer.from([0xff, 0xd9]),
  ]);

const embedding = (value: number) =>
  `[${Array.from({ length: 512 }, (_, index) => (index === value ? 1 : 0.001)).join(',')}]`;

const setup = async () => {
  const { ctx, sut: folders } = newMediumService(FolderPermissionsService, { database, real, mock });
  folders.movableAssetRepository = new FolderPermissionsAssetRepository(database);
  folders.faceRepository = new FolderPermissionsFaceRepository(database);
  folders.albumRefreshDelayMs = 60_000;
  folders.metadataFileRepository = new FolderMetadataRepository(database);
  const { ctx: repeatsContext, sut } = newMediumService(RepeatsService, { database, real, mock });
  sut.folders = folders;
  sut.repeatsRepository = new RepeatsRepository(database);
  sut.statePath = join(env.base, 'repeats.json');
  sut.onAppBootstrap();

  for (const context of [ctx, repeatsContext]) {
    context.getMock(EventRepository).emit.mockResolvedValue();
    context.getMock(JobRepository).queue.mockResolvedValue();
    context.getMock(JobRepository).queueAll.mockResolvedValue();
    context.getMock(JobRepository).searchJobs.mockResolvedValue([]);
  }
  Object.assign(sut, { mediaRepository: { decodeImage } });

  const { user: admin } = await ctx.newUser({ isAdmin: true, name: 'Víctor' });
  const { clusterGroupId } = admin;
  const { user: aunt } = await ctx.newUser({ clusterGroupId, name: 'Carmen' });
  await mkdir(join(root, 'Cena'), { recursive: true });
  await mkdir(join(root, 'Navidades'), { recursive: true });
  await writeFile(
    process.env.FOLDER_PERMISSIONS_FILE!,
    `root: ${root}\nunits:\n  Cena:\n    groups: {}\n  Navidades:\n    people:\n      ${aunt.email}: view\ngroups: {}\n`,
  );
  await expect(folders.apply()).resolves.toMatchObject({ errors: [] });
  const libraries = await ctx.get(LibraryRepository).getAll();
  const getLibrary = (name: string) => libraries.find(({ importPaths }) => importPaths.includes(join(root, name)))!;

  const newPhoto = async (
    path: string,
    content: Buffer,
    dto: { width?: number; height?: number; shade?: number; look?: number; description?: string; date?: Date } = {},
  ) => {
    const { width = 4000, height = 3000, shade = 100, look = 1, description = '', date } = dto;
    const library = getLibrary(path.split('/', 1)[0]);
    const originalPath = join(root, path);
    await mkdir(dirname(originalPath), { recursive: true });
    await writeFile(originalPath, content);
    await utimes(originalPath, new Date('2020-01-01'), new Date('2020-01-01'));
    const { asset } = await ctx.newAsset({
      ownerId: library.ownerId,
      libraryId: library.id,
      isExternal: true,
      originalPath,
      originalFileName: path.split('/').at(-1)!,
      visibility: AssetVisibility.Timeline,
      width,
      height,
      thumbhash: Buffer.from([shade, width % 256]),
    });
    await ctx.newExif({
      assetId: asset.id,
      description,
      dateTimeOriginal: date ?? new Date('2020-01-01'),
      ...(date && { lockedProperties: ['dateTimeOriginal'] }),
    });
    await ctx.get(SearchRepository).upsert(asset.id, embedding(look));
    const thumbnail = join(env.base, 'thumbs', asset.id);
    await mkdir(dirname(thumbnail), { recursive: true });
    await writeFile(thumbnail, String(shade));
    await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Thumbnail, path: thumbnail });
    return { id: asset.id, ownerId: library.ownerId, path: originalPath };
  };

  const auth = factory.auth({ user: { ...admin, isAdmin: true } as any });
  const getAsset = (id: string) =>
    database.selectFrom('asset').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  return { ctx, sut, folders, auth, newPhoto, getAsset, repeatsContext };
};

beforeAll(async () => {
  database = await getKyselyDB();
});

beforeEach(async () => {
  await rm(env.base, { recursive: true, force: true });
  await mkdir(env.base, { recursive: true });
  root = await mkdtemp(join(tmpdir(), 'archive-'));
  await database.deleteFrom('user').execute();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(env.base, { recursive: true, force: true });
});

describe(RepeatsService.name, () => {
  it('finds identical and forwarded photos in folders of different accounts', async () => {
    const { sut, newPhoto } = await setup();
    const first = await newPhoto('Cena/20161229-WA0002.jpg', jpg('same'), { look: 1 });
    const second = await newPhoto('Navidades/20161229-WA0002.jpg', jpg('same', 'other data'), { look: 1 });
    const original = await newPhoto('Navidades/IMG_7.jpg', jpg('original'), {
      look: 200,
      shade: 50,
      date: new Date('2016-12-29T20:00:00Z'),
    });
    const forwarded = await newPhoto('Cena/IMG-20190101-WA0009.jpg', jpg('small'), {
      look: 200,
      shade: 51,
      width: 1600,
      height: 1200,
    });
    await newPhoto('Cena/IMG_8.jpg', jpg('other'), { look: 200, shade: 150 });

    await sut.runScan();
    const identical = await sut.getGroups({ kind: 'identical' });
    expect(identical.counts).toEqual({ identical: 1, smaller: 1, similar: 0 });
    expect(identical.pairs).toEqual([{ folders: ['Cena', 'Navidades'], count: 1 }]);
    expect(identical.groups[0].copies.map(({ id }) => id).toSorted()).toEqual([first.id, second.id].toSorted());
    expect(identical.viewers).toEqual({
      [first.ownerId]: ['Víctor'],
      [second.ownerId]: expect.arrayContaining(['Víctor', 'Carmen']),
    });

    const smaller = await sut.getGroups({ kind: 'smaller' });
    expect(smaller.groups).toHaveLength(1);
    expect(smaller.groups[0].suggestion.id).toBe(original.id);
    expect(smaller.groups[0].suggestion.reasons).toEqual(expect.arrayContaining(['resolution', 'original', 'date']));
    expect(smaller.groups[0].copies.find(({ id }) => id === forwarded.id)).toMatchObject({
      folder: 'Cena',
      isForwarded: true,
      hasFileDate: false,
      size: jpg('small').length,
    });
  });

  it('keeps the data of the removed copy, moves its files to the trash and puts everything back', async () => {
    const { ctx, sut, folders, auth, newPhoto, getAsset } = await setup();
    const keep = await newPhoto('Cena/a.jpg', jpg('same'));
    const gone = await newPhoto('Navidades/a.jpg', jpg('same'), {
      description: 'Cena de Navidad',
      date: new Date('2016-12-29T20:00:00Z'),
    });
    await writeFile(`${gone.path}.xmp`, 'own sidecar');
    await writeFile(join(root, 'Navidades/a.ARW'), 'raw');
    await writeFile(join(root, 'Navidades/a.xmp'), 'raw sidecar');
    const { result } = await ctx.newPerson({ ownerId: gone.ownerId, name: 'Luis' });
    await ctx.newAssetFace({ assetId: gone.id, personGroupId: result.personGroupId });
    const { tag } = await ctx.newTag({ userId: gone.ownerId, value: 'Navidad' });
    await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [gone.id] });
    const { album } = await ctx.newAlbum({ ownerId: auth.user.id, albumName: 'Favoritas' }, [gone.id]);

    await sut.runScan();
    await expect(sut.resolve(auth, { choices: [{ keepId: keep.id, removeIds: [gone.id] }] })).resolves.toEqual({
      removed: 1,
      skipped: [],
    });

    expect(existsSync(gone.path)).toBe(false);
    expect(existsSync(`${gone.path}.xmp`)).toBe(false);
    expect(existsSync(join(root, 'Navidades/a.ARW'))).toBe(true);
    expect(existsSync(join(root, 'Navidades/a.xmp'))).toBe(true);
    const trashed = await getAsset(gone.id);
    expect(trashed).toMatchObject({ status: AssetStatus.Trashed, isOffline: true });
    expect(trashed.originalPath.startsWith(join(env.base, 'trash/repeats'))).toBe(true);
    expect(existsSync(trashed.originalPath)).toBe(true);

    const [kept] = await folders.snapshotAssets(keep.ownerId, [keep.id], { withTags: true });
    expect(kept).toMatchObject({ description: 'Cena de Navidad', tags: ['Navidad'] });
    expect(new Date(kept.dateTimeOriginal!)).toEqual(new Date('2016-12-29T20:00:00Z'));
    const faces = await sut.repeatsRepository.getFaces([keep.id]);
    expect(faces.map(({ name }) => name)).toEqual(['Luis']);
    await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [keep.id])).resolves.toEqual(new Set([keep.id]));
    await expect(sut.getGroups({ kind: 'identical' })).resolves.toMatchObject({ total: 0 });

    const [change] = await folders.getChanges();
    expect(change.fields[0]).toBe('repeat');
    await expect(folders.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });

    expect(existsSync(`${gone.path}.xmp`)).toBe(true);
    const { mtime } = await stat(gone.path);
    expect(mtime).toEqual(new Date('2020-01-01'));
    await expect(getAsset(gone.id)).resolves.toMatchObject({
      status: AssetStatus.Active,
      deletedAt: null,
      isOffline: false,
      originalPath: gone.path,
    });
    const [back] = await folders.snapshotAssets(keep.ownerId, [keep.id], { withTags: true });
    expect(back).toMatchObject({ description: '', tags: [] });
    await expect(sut.repeatsRepository.getFaces([keep.id])).resolves.toEqual([]);
    await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [keep.id])).resolves.toEqual(new Set());
    await expect(sut.getGroups({ kind: 'identical' })).resolves.toMatchObject({ total: 1 });
    await expect(folders.redoChange(auth, change.at)).rejects.toThrow('Look for repeated photos again');
  });

  it('removes nothing when a file changed after the search or was not repeated', async () => {
    const { sut, auth, newPhoto } = await setup();
    const keep = await newPhoto('Cena/a.jpg', jpg('same'));
    const changed = await newPhoto('Navidades/a.jpg', jpg('same'));
    const other = await newPhoto('Navidades/b.jpg', jpg('other'), { shade: 9, look: 300 });
    await sut.runScan();
    await writeFile(changed.path, jpg('edited'));

    const choose = (id: string) => sut.resolve(auth, { choices: [{ keepId: keep.id, removeIds: [id] }] });
    await expect(choose(changed.id)).resolves.toEqual({
      removed: 0,
      skipped: [{ keepId: keep.id, reason: 'changed' }],
    });
    await expect(choose(other.id)).resolves.toEqual({
      removed: 0,
      skipped: [{ keepId: keep.id, reason: 'not-repeated' }],
    });
    await rm(keep.path);
    await expect(choose(changed.id)).resolves.toEqual({
      removed: 0,
      skipped: [{ keepId: keep.id, reason: 'missing' }],
    });
    expect(existsSync(changed.path)).toBe(true);
    expect(existsSync(other.path)).toBe(true);
  });

  it('leaves the best photo in the folder of the removed one when asked', async () => {
    const { sut, auth, newPhoto, getAsset } = await setup();
    const original = await newPhoto('Cena/IMG_7.jpg', jpg('original'), { shade: 50 });
    const forwarded = await newPhoto('Navidades/IMG-20190101-WA0009.jpg', jpg('small'), {
      shade: 51,
      width: 1600,
      height: 1200,
    });
    await sut.runScan();
    await sut.resolve(auth, {
      choices: [{ keepId: original.id, removeIds: [forwarded.id], folderOf: forwarded.id }],
    });
    await expect(getAsset(original.id)).resolves.toMatchObject({
      originalPath: join(root, 'Navidades/IMG_7.jpg'),
      ownerId: forwarded.ownerId,
      deletedAt: null,
    });
    expect(existsSync(join(root, 'Navidades/IMG_7.jpg'))).toBe(true);
    expect(existsSync(forwarded.path)).toBe(false);
  });

  it('does not lose the date that only the name of a copy has', async () => {
    const { sut, folders, auth, newPhoto, getAsset } = await setup();
    const named = await newPhoto('Cena/20120812-WA0004.jpg', jpg('same'));
    const other = await newPhoto('Navidades/[468337].jpg', jpg('same'));
    await sut.runScan();
    const { groups } = await sut.getGroups({ kind: 'identical' });
    expect(groups[0].suggestion).toMatchObject({ id: named.id, reasons: expect.arrayContaining(['name']) });

    const getDate = async () => {
      const [{ dateTimeOriginal }] = await folders.snapshotAssets(other.ownerId, [other.id], { withTags: true });
      return new Date(dateTimeOriginal!);
    };
    await sut.resolve(auth, { choices: [{ keepId: other.id, removeIds: [named.id] }] });
    await expect(getDate()).resolves.toEqual(new Date('2012-08-12T12:00:00Z'));
    const [change] = await folders.getChanges();
    await folders.undoChange(auth, change.at);
    await expect(getDate()).resolves.toEqual(new Date('2020-01-01'));
    const [row] = await sut.repeatsRepository.getCopies([other.id]);
    expect(row.lockedProperties ?? []).not.toContain('dateTimeOriginal');

    await sut.resolve(auth, {
      choices: [{ keepId: named.id, removeIds: [other.id], folderOf: other.id }],
      batch: 'all-at-once',
    });
    await expect(getAsset(named.id)).resolves.toMatchObject({
      originalPath: join(root, 'Navidades/20120812-WA0004.jpg'),
      ownerId: other.ownerId,
    });

    const changes = await folders.getChanges();
    const batch = changes.filter(({ body }) => (body as { batch?: string }).batch === 'all-at-once');
    expect(batch.map(({ fields }) => fields[0])).toEqual(['move', 'repeat']);
    for (const { at } of batch) {
      await folders.undoChange(auth, at);
    }
    await expect(getAsset(named.id)).resolves.toMatchObject({ originalPath: named.path, ownerId: named.ownerId });
    await expect(getAsset(other.id)).resolves.toMatchObject({ originalPath: other.path, deletedAt: null });
  });

  it('stops showing the groups to keep', async () => {
    const { sut, newPhoto } = await setup();
    const first = await newPhoto('Cena/a.jpg', jpg('same'));
    const second = await newPhoto('Navidades/a.jpg', jpg('same'));
    await sut.runScan();
    await sut.dismiss({ ids: [first.id, second.id] });
    await expect(sut.getGroups({})).resolves.toMatchObject({ total: 0, counts: { identical: 0 } });
    await sut.runScan();
    await expect(sut.getGroups({})).resolves.toMatchObject({ total: 0 });
  });

  it('empties only the expired trash', async () => {
    const { sut } = await setup();
    for (const name of ['20200101T000000000Z', '29990101T000000000Z']) {
      await mkdir(join(sut.trashFolder, name), { recursive: true });
      await writeFile(join(sut.trashFolder, name, 'a.jpg'), 'x');
    }
    await sut.purge();
    expect(existsSync(join(sut.trashFolder, '20200101T000000000Z'))).toBe(false);
    expect(existsSync(join(sut.trashFolder, '29990101T000000000Z/a.jpg'))).toBe(true);
  });
});
