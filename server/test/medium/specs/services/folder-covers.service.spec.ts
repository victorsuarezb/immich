import { Kysely } from 'kysely';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AssetVisibility } from 'src/enum.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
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
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { ViewRepository } from 'src/repositories/view-repository.js';
import { DB } from 'src/schema/index.js';
import { AlbumService } from 'src/services/album.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const env = vi.hoisted(() => {
  const base = `/tmp/folder-covers-${process.pid}`;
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
  CryptoRepository,
  LibraryRepository,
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

const setup = async () => {
  const { ctx, sut: folders } = newMediumService(FolderPermissionsService, { database, real, mock });
  folders.movableAssetRepository = new FolderPermissionsAssetRepository(database);
  folders.faceRepository = new FolderPermissionsFaceRepository(database);
  const { sut: albums } = newMediumService(AlbumService, { database, real, mock });
  ctx.getMock(EventRepository).emit.mockResolvedValue();
  ctx.getMock(JobRepository).queue.mockResolvedValue();
  ctx.getMock(JobRepository).queueAll.mockResolvedValue();

  const { user: admin } = await ctx.newUser({ isAdmin: true, name: 'Víctor' });
  const { clusterGroupId } = admin;
  const { user: aunt } = await ctx.newUser({ clusterGroupId, name: 'Carmen' });
  const { user: cousin } = await ctx.newUser({ clusterGroupId, name: 'Luis' });
  const people = `    people:\n      ${aunt.email}: view\n      ${cousin.email}: edit\n`;
  const applyUnits = async (...units: string[]) => {
    const table = units.map((unit) => `  ${unit}:\n${people}`).join('');
    await writeFile(process.env.FOLDER_PERMISSIONS_FILE!, `root: ${root}\nunits:\n${table}groups: {}\n`);
    await expect(folders.apply()).resolves.toMatchObject({ errors: [] });
    (folders as any).snapshot = undefined;
  };

  await mkdir(join(root, 'Familia/Boda'), { recursive: true });
  await applyUnits('Familia');
  const [library] = await ctx.get(LibraryRepository).getAll();
  const newPhoto = async (path: string, day: string) => {
    const originalPath = join(root, path);
    await mkdir(dirname(originalPath), { recursive: true });
    await writeFile(originalPath, path);
    const { asset } = await ctx.newAsset({
      ownerId: library.ownerId,
      libraryId: library.id,
      isExternal: true,
      originalPath,
      originalFileName: path.split('/').at(-1)!,
      visibility: AssetVisibility.Timeline,
      fileCreatedAt: new Date(day),
    });
    return asset.id;
  };
  const chosen = await newPhoto('Familia/Boda/a.jpg', '2007-09-29');
  const latest = await newPhoto('Familia/Boda/b.jpg', '2012-11-30');
  const other = await newPhoto('Familia/Playa/c.jpg', '2015-08-01');
  await applyUnits('Familia');

  const session = { id: 'session', hasElevatedPermission: false, explicit: false };
  const toAuth = (user: typeof admin, isAdmin = false) => ({
    ...factory.auth({ user: { ...user, isAdmin } as any }),
    session,
  });
  const auths = { admin: toAuth(admin, true), viewer: toAuth(aunt), editor: toAuth(cousin) };
  const getAlbum = async (auth: typeof auths.admin, name = 'Familia/Boda') => {
    const found = await albums.getAll(auth, {});
    return found.find(({ albumName, assetCount }) => albumName === name && assetCount > 0)!;
  };
  const update = async (auth: typeof auths.admin, body: Record<string, unknown>) => {
    const { id } = await getAlbum(auth);
    const request = { method: 'PATCH', path: `/api/albums/${id}`, body, header: undefined };
    return albums.update(await folders.delegate(request, auth), id, body);
  };
  return { ...auths, folders, chosen, latest, other, applyUnits, getAlbum, update };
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

describe('covers of folder albums', () => {
  it('lets the administrator and editors choose the cover, and nothing else', async () => {
    const { admin, editor, viewer, chosen, latest, other, getAlbum, update } = await setup();
    await expect(getAlbum(admin)).resolves.toMatchObject({ albumThumbnailAssetId: latest });

    await update(admin, { albumThumbnailAssetId: chosen });
    await expect(getAlbum(viewer)).resolves.toMatchObject({ albumThumbnailAssetId: chosen });
    await update(editor, { albumThumbnailAssetId: latest });
    await expect(getAlbum(viewer)).resolves.toMatchObject({ albumThumbnailAssetId: latest });

    await expect(update(admin, { albumThumbnailAssetId: other })).rejects.toThrow('Invalid album thumbnail');
    await expect(update(viewer, { albumThumbnailAssetId: chosen })).rejects.toThrow('album.update');
    await expect(update(editor, { albumName: 'Otra' })).rejects.toThrow('album.update');
    await expect(update(admin, { albumThumbnailAssetId: chosen, albumName: 'Otra' })).rejects.toThrow('album.update');
  });

  it('keeps the chosen cover when the permissions are applied or change', async () => {
    const { admin, chosen, applyUnits, getAlbum, update } = await setup();
    await update(admin, { albumThumbnailAssetId: chosen });
    const { id } = await getAlbum(admin);

    await applyUnits('Familia');
    await expect(getAlbum(admin)).resolves.toMatchObject({ id, albumThumbnailAssetId: chosen });

    await applyUnits('Familia', 'Familia/Boda');
    const own = await getAlbum(admin);
    expect(own.id).not.toBe(id);
    expect(own.albumThumbnailAssetId).toBe(chosen);

    await applyUnits('Familia');
    await expect(getAlbum(admin)).resolves.toMatchObject({ albumThumbnailAssetId: chosen });
  });

  it('keeps the chosen cover when the folder moves to another account', async () => {
    const { admin, folders, chosen, applyUnits, getAlbum, update } = await setup();
    await mkdir(join(root, 'Amigos'), { recursive: true });
    await applyUnits('Familia', 'Amigos');
    await update(admin, { albumThumbnailAssetId: chosen });

    await folders.moveFolder(admin, { source: 'Familia/Boda', folder: 'Amigos' });

    await expect(getAlbum(admin, 'Amigos/Boda')).resolves.toMatchObject({ albumThumbnailAssetId: chosen });
  });
});
