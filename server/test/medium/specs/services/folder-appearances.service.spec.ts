import { Kysely } from 'kysely';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getUnitEmail } from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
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
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const env = vi.hoisted(() => {
  const base = `/tmp/folder-appearances-${process.pid}`;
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
  const { ctx, sut } = newMediumService(FolderPermissionsService, { database, real, mock });
  sut.movableAssetRepository = new FolderPermissionsAssetRepository(database);
  sut.faceRepository = new FolderPermissionsFaceRepository(database);
  ctx.getMock(EventRepository).emit.mockResolvedValue();
  ctx.getMock(JobRepository).queue.mockResolvedValue();
  ctx.getMock(JobRepository).queueAll.mockResolvedValue();
  ctx.getMock(JobRepository).searchJobs.mockResolvedValue([]);
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: padre } = await ctx.newUser();
  const { user: sara } = await ctx.newUser({ name: 'Sara' });
  const auth = factory.auth({ user: { id: admin.id, email: admin.email, isAdmin: true } });

  const apply = async (units: Record<string, Record<string, string>>) => {
    const lines = Object.entries(units).map(
      ([path, people]) =>
        `  ${path}:\n    people:\n${Object.entries(people)
          .map(([email, level]) => `      ${email}: ${level}\n`)
          .join('')}`,
    );
    await writeFile(join(env.base, 'permissions.yaml'), `root: ${root}\nunits:\n${lines.join('')}`);
    sut.forgetRights();
    const { errors } = await sut.apply();
    expect(errors).toEqual([]);
  };
  const newPhoto = async (path: string, unit: string) => {
    const account = await ctx.get(UserRepository).getByEmail(getUnitEmail({ path: unit }));
    const libraries = await ctx.get(LibraryRepository).getAll();
    const originalPath = join(root, path);
    await mkdir(dirname(originalPath), { recursive: true });
    await writeFile(originalPath, path);
    const { asset } = await ctx.newAsset({
      ownerId: account!.id,
      libraryId: libraries.find(({ ownerId }) => ownerId === account!.id)!.id,
      originalPath,
      isExternal: true,
    });
    return asset.id;
  };
  /** The photos that someone gets from the folders shared with them */
  const getSeen = async (userId: string) => {
    const partners = await ctx.get(PartnerRepository).getAll(userId);
    const ownerIds = partners.filter(({ sharedWithId }) => sharedWithId === userId).map(({ sharedById }) => sharedById);
    if (ownerIds.length === 0) {
      return [];
    }
    const assets = await database.selectFrom('asset').select('id').where('ownerId', 'in', ownerIds).execute();
    return assets.map(({ id }) => id).toSorted();
  };
  const getAccount = async (unit: string) => {
    const account = await ctx.get(UserRepository).getByEmail(getUnitEmail({ path: unit }));
    return account!.id;
  };
  return { ctx, sut, auth, padre, sara, apply, newPhoto, getSeen, getAccount };
};

beforeEach(async () => {
  database = await getKyselyDB();
  root = await mkdtemp(join(tmpdir(), 'folder-appearances-nas-'));
  await mkdir(env.base, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(env.base, { recursive: true, force: true });
});

describe('folders where someone appears', () => {
  it('counts their photos in each folder, and they see only the folders given to them', async () => {
    const { ctx, sut, auth, padre, sara, apply, newPhoto, getSeen, getAccount } = await setup();
    await apply({ Familia: { [padre.email]: 'edit' } });
    const boda = await newPhoto('Familia/Boda/a.jpg', 'Familia');
    const other = await newPhoto('Familia/Boda/b.jpg', 'Familia');
    const inside = await newPhoto('Familia/Boda/Banquete/c.jpg', 'Familia');
    const hidden = await newPhoto('Familia/Playa/d.jpg', 'Familia');
    const inbox = await newPhoto('Aportaciones/Padre/e.jpg', 'Familia');
    const { result: person } = await ctx.newPerson({ ownerId: await getAccount('Familia'), name: 'Sara' });
    const { result: private_ } = await ctx.newPerson({ ownerId: padre.id, name: 'Secreto' });
    const { personGroupId } = person;
    await ctx.newAssetFace({ assetId: boda, personGroupId });
    await ctx.newAssetFace({ assetId: boda, personGroupId });
    await ctx.newAssetFace({ assetId: inbox, personGroupId });
    await ctx.newAssetFace({ assetId: hidden, personGroupId, deletedAt: new Date() });

    const names = await sut.getPeopleNames(auth);
    expect(names).toContainEqual({ name: 'Sara', personIds: [personGroupId] });
    expect(names.flatMap(({ personIds }) => personIds)).not.toContain(private_.personGroupId);
    await expect(sut.getPeopleFolders({ personIds: [personGroupId] })).resolves.toEqual([
      { path: 'Familia/Boda', total: 2, photos: 1 },
      { path: 'Familia/Boda/Banquete', total: 1, photos: 0 },
      { path: 'Familia/Playa', total: 1, photos: 0 },
    ]);
    await expect(getSeen(sara.id)).resolves.toEqual([]);
    const before = await getSeen(padre.id);

    // What the panel saves for her when only Boda is ticked
    await apply({
      Familia: { [padre.email]: 'edit' },
      'Familia/Boda': { [padre.email]: 'inherit', [sara.email]: 'edit' },
      'Familia/Boda/Banquete': { [padre.email]: 'inherit', [sara.email]: 'none' },
    });

    await expect(getSeen(sara.id)).resolves.toEqual([boda, other].toSorted());
    await expect(getSeen(padre.id)).resolves.toEqual(before);
    expect(before).toContain(inside);
    await expect(sut.getEditableOwnerIds(sara.id)).resolves.toEqual(new Set([await getAccount('Familia/Boda')]));
  });

  it('refuses something that is not a list of ids', async () => {
    const { sut } = await setup();
    await expect(sut.getPeopleFolders({ personIds: ["' or 1=1"] })).rejects.toThrow('personIds');
    await expect(sut.getPeopleFolders(undefined)).rejects.toThrow('personIds');
  });
});
