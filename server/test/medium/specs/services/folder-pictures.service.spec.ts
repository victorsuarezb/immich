import { Kysely } from 'kysely';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetVisibility, ImageFormat, JobName } from 'src/enum.js';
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
import { PersonService } from 'src/services/person.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const env = vi.hoisted(() => {
  const base = `/tmp/folder-pictures-${process.pid}`;
  process.env.FOLDER_PERMISSIONS_FILE = `${base}/permissions.yaml`;
  process.env.FOLDER_PERMISSIONS_LOG = `${base}/changes.jsonl`;
  process.env.FOLDER_PERMISSIONS_PICTURES = `${base}/pictures.jsonl`;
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
  ctx.getMock(JobRepository).searchJobs.mockResolvedValue([]);

  const { user: admin } = await ctx.newUser({ isAdmin: true, name: 'Víctor' });
  const { clusterGroupId } = admin;
  const { user: aunt } = await ctx.newUser({ clusterGroupId, name: 'Carmen' });
  const { user: cousin } = await ctx.newUser({ clusterGroupId, name: 'Luis' });
  const people = `    people:\n      ${aunt.email}: view\n      ${cousin.email}: edit\n`;
  const applyUnits = async (...units: string[]) => {
    const table = units.map((unit) => `  ${unit}:\n${unit === 'Personal' ? '    groups: {}\n' : people}`).join('');
    await writeFile(process.env.FOLDER_PERMISSIONS_FILE!, `root: ${root}\nunits:\n${table}groups: {}\n`);
    await expect(folders.apply()).resolves.toMatchObject({ errors: [] });
    (folders as any).snapshot = undefined;
  };

  await mkdir(join(root, 'Familia/Boda'), { recursive: true });
  await applyUnits('Familia');
  const newPhoto = async (path: string, day: string) => {
    const libraries = await ctx.get(LibraryRepository).getAll();
    const unit = join(root, path.split('/', 1)[0]);
    const library = libraries.find(({ importPaths }) => importPaths.includes(unit))!;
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
  return { ctx, ...auths, folders, newPhoto, chosen, latest, other, applyUnits, getAlbum, update };
};

const setupPerson = async () => {
  const context = await setup();
  const { ctx, folders, admin, viewer, editor, chosen, newPhoto, applyUnits } = context;
  await mkdir(join(root, 'Personal'), { recursive: true });
  await applyUnits('Familia', 'Personal');
  const hidden = await newPhoto('Personal/d.jpg', '2020-01-01');
  const people = ctx.get(PersonRepository);
  const { ownerId: familia } = (await ctx.get(AssetRepository).getById(chosen))!;
  const { ownerId: personal } = (await ctx.get(AssetRepository).getById(hidden))!;
  const { result } = await ctx.newPerson({ ownerId: familia, name: 'Ana' });
  const { personGroupId } = result;
  await ctx.newPerson({ ownerId: personal, personGroupId, name: 'Ana' });
  const { assetFace: seenFace } = await ctx.newAssetFace({ assetId: chosen, personGroupId });
  const { assetFace: hiddenFace } = await ctx.newAssetFace({ assetId: hidden, personGroupId });
  await applyUnits('Familia', 'Personal');

  const { ctx: personContext, sut } = newMediumService(PersonService, { database, real, mock });
  personContext.getMock(JobRepository).queue.mockResolvedValue();
  const jobs = ctx.getMock(JobRepository);
  const choose = async (auth: typeof admin, assetId: string) => {
    const tasks: (() => Promise<void>)[] = [];
    const body = { featureFaceAssetId: assetId };
    const request = { method: 'PATCH', path: `/api/people/${personGroupId}`, body, header: undefined };
    const acting = await folders.delegate(request, auth, (task) => {
      tasks.push(task);
    });
    await sut.update(acting, personGroupId, body);
    for (const task of tasks) {
      await task();
    }
  };
  const setPicture = async (ownerId: string, faceAssetId: string | null, content?: string) => {
    const thumbnailPath = content ? join(env.base, `${ownerId}.webp`) : '';
    if (content) {
      await writeFile(thumbnailPath, content);
    }
    await people.update({ ownerId, personGroupId, faceAssetId, thumbnailPath });
    return thumbnailPath;
  };
  const getPicture = async (ownerId: string) => (await people.getByGroupId({ ownerId, personGroupId }))!;
  const apply = () => applyUnits('Familia', 'Personal');
  return {
    ...context,
    jobs,
    personGroupId,
    familia,
    personal,
    hidden,
    seenFace: seenFace.id!,
    hiddenFace: hiddenFace.id!,
    choose,
    setPicture,
    getPicture,
    apply,
    viewerId: viewer.user.id,
    editorId: editor.user.id,
    adminId: admin.user.id,
  };
};

beforeAll(async () => {
  database = await getKyselyDB();
});

beforeEach(async () => {
  await rm(env.base, { recursive: true, force: true });
  await mkdir(env.base, { recursive: true });
  root = await mkdtemp(join(tmpdir(), 'archive-'));
  StorageCore.setMediaLocation(join(env.base, 'data'));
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

  it('takes a moved photo out of the old album, in the same account and in another one', async () => {
    const { admin, folders, chosen, latest, applyUnits, getAlbum } = await setup();
    await mkdir(join(root, 'Amigos'), { recursive: true });
    await applyUnits('Familia', 'Amigos');

    await expect(folders.moveAssets(admin, { assetIds: [chosen], folder: 'Familia/Playa' })).resolves.toMatchObject({
      movedIds: [chosen],
    });
    await expect(getAlbum(admin)).resolves.toMatchObject({ assetCount: 1, albumThumbnailAssetId: latest });
    await expect(getAlbum(admin, 'Familia/Playa')).resolves.toMatchObject({ assetCount: 2 });

    await folders.moveAssets(admin, { assetIds: [chosen], folder: 'Amigos', newFolder: 'Viaje' });
    await expect(getAlbum(admin, 'Familia/Playa')).resolves.toMatchObject({ assetCount: 1 });
    await expect(getAlbum(admin, 'Amigos/Viaje')).resolves.toMatchObject({ assetCount: 1 });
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

describe('featured photos of people', () => {
  it('gives everyone the one that the administrator chooses, even from a folder they cannot see', async () => {
    const { jobs, admin, hidden, hiddenFace, personGroupId, viewerId, editorId, choose, getPicture, apply } =
      await setupPerson();

    await choose(admin, hidden);

    for (const ownerId of [viewerId, editorId]) {
      await expect(getPicture(ownerId)).resolves.toMatchObject({ faceAssetId: hiddenFace });
      expect(jobs.queue).toHaveBeenCalledWith({
        name: JobName.PersonGenerateThumbnail,
        data: { ownerId, personGroupId },
      });
    }
    await apply();
    await expect(getPicture(viewerId)).resolves.toMatchObject({ faceAssetId: hiddenFace });
  });

  it('gives everyone the one that an editor chooses, and the administrator can undo it', async () => {
    const { folders, admin, editor, chosen, hidden, seenFace, hiddenFace, ...context } = await setupPerson();
    const { adminId, viewerId, editorId, choose, getPicture, apply } = context;
    const everyone = [adminId, viewerId, editorId];
    const expectPicture = async (faceAssetId: string) => {
      for (const ownerId of everyone) {
        await expect(getPicture(ownerId)).resolves.toMatchObject({ faceAssetId });
      }
    };
    await choose(admin, hidden);
    await choose(editor, chosen);
    await expectPicture(seenFace);
    await apply();
    await expectPicture(seenFace);

    const [change] = await folders.getChanges();
    expect(change).toMatchObject({ userId: editorId, fields: ['picture'], body: { from: hiddenFace, to: seenFace } });
    await folders.undoChange(admin, change.at);
    await expectPicture(hiddenFace);
    await apply();
    await expectPicture(hiddenFace);
    await folders.redoChange(admin, change.at);
    await expectPicture(seenFace);
  });

  it('keeps the one of someone who can only see its photo for themselves, until another is shared', async () => {
    const { admin, viewer, chosen, hidden, seenFace, hiddenFace, ...context } = await setupPerson();
    const { adminId, viewerId, editorId, folders, choose, getPicture, apply } = context;
    await choose(admin, hidden);
    await choose(viewer, chosen);
    await apply();

    await expect(getPicture(viewerId)).resolves.toMatchObject({ faceAssetId: seenFace });
    for (const ownerId of [adminId, editorId]) {
      await expect(getPicture(ownerId)).resolves.toMatchObject({ faceAssetId: hiddenFace });
    }
    await expect(folders.getChanges()).resolves.toHaveLength(1);

    await choose(admin, hidden);
    await expect(getPicture(viewerId)).resolves.toMatchObject({ faceAssetId: hiddenFace });
  });

  it('copies the earlier ones of the administrator to those who see the photo', async () => {
    const { personGroupId, seenFace, hiddenFace, adminId, viewerId, setPicture, getPicture, apply } =
      await setupPerson();
    const old = await setPicture(viewerId, null, 'random');
    await setPicture(adminId, hiddenFace, 'hidden');
    await apply();
    await expect(getPicture(viewerId)).resolves.toMatchObject({ faceAssetId: null, thumbnailPath: old });

    await setPicture(adminId, seenFace, 'seen');
    await apply();

    const { faceAssetId, thumbnailPath } = await getPicture(viewerId);
    expect(faceAssetId).toBe(seenFace);
    expect(thumbnailPath).toBe(
      StorageCore.getPersonThumbnailPath({ ownerId: viewerId, personGroupId }, ImageFormat.Webp),
    );
    await expect(readFile(thumbnailPath, 'utf8')).resolves.toBe('seen');
    await expect(readFile(old)).rejects.toThrow('ENOENT');
  });

  it('makes the pictures of a folder only from its own photos', async () => {
    const { familia, personal, seenFace, hiddenFace, setPicture, getPicture, apply } = await setupPerson();
    await setPicture(familia, hiddenFace, 'borrowed');
    await setPicture(personal, hiddenFace, 'own');

    await apply();

    await expect(getPicture(familia)).resolves.toMatchObject({ faceAssetId: seenFace });
    await expect(getPicture(personal)).resolves.toMatchObject({ faceAssetId: hiddenFace });
  });
});
