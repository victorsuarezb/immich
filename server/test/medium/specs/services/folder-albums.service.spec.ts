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
  const base = `/tmp/folder-albums-${process.pid}`;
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
  const auth = factory.auth({ user: { id: admin.id, email: admin.email, isAdmin: true } });

  const apply = async (units: Record<string, string>) => {
    const lines = Object.entries(units).map(
      ([path, level]) => `  ${path}:\n    people:\n      ${padre.email}: ${level}\n`,
    );
    await writeFile(join(env.base, 'permissions.yaml'), `root: ${root}\nunits:\n${lines.join('')}`);
    (sut as any).snapshot = null;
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
  /** Every album in the archive: the folder account it belongs to, its photos and who else sees it */
  const getAlbums = async () => {
    const users = await ctx.get(UserRepository).getList();
    const accounts = users.filter(({ name }) => name.startsWith('Carpeta: '));
    const albums = [];
    for (const { id, name } of accounts) {
      for (const album of await ctx.get(AlbumRepository).getAll(id, { isOwned: true })) {
        const photos = await database
          .selectFrom('album_asset')
          .select('assetId')
          .where('albumId', '=', album.id)
          .execute();
        albums.push({
          name: album.albumName,
          account: name.slice('Carpeta: '.length),
          photos: photos.map(({ assetId }) => assetId).toSorted(),
          padre: (album.albumUsers ?? []).some(({ user }) => user.id === padre.id),
        });
      }
    }
    return albums.toSorted((a, b) => a.name.localeCompare(b.name));
  };
  return { sut, auth, apply, newPhoto, getAlbums };
};

beforeEach(async () => {
  database = await getKyselyDB();
  root = await mkdtemp(join(tmpdir(), 'folder-albums-nas-'));
  await mkdir(env.base, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(env.base, { recursive: true, force: true });
});

describe('albums of the folders', () => {
  it('leaves one album per folder when a folder gets its own permissions and when it gives them back', async () => {
    const { apply, newPhoto, getAlbums } = await setup();
    await apply({ Familia: 'edit' });
    const boda = await newPhoto('Familia/Boda/a.jpg', 'Familia');
    const playa = await newPhoto('Familia/Playa/b.jpg', 'Familia');
    await apply({ Familia: 'edit' });
    const together = [
      { name: 'Familia/Boda', account: 'Familia', photos: [boda], padre: true },
      { name: 'Familia/Playa', account: 'Familia', photos: [playa], padre: true },
    ];
    await expect(getAlbums()).resolves.toEqual(together);

    await apply({ Familia: 'edit', 'Familia/Boda': 'none' });

    await expect(getAlbums()).resolves.toEqual([
      { name: 'Familia/Boda', account: 'Familia/Boda', photos: [boda], padre: false },
      together[1],
    ]);

    await apply({ Familia: 'edit' });

    await expect(getAlbums()).resolves.toEqual(together);
  });

  it('undoes a folder move after its renamed album was removed', async () => {
    const { sut, auth, apply, newPhoto, getAlbums } = await setup();
    await apply({ Familia: 'edit' });
    const boda = await newPhoto('Familia/Boda/a.jpg', 'Familia');
    await newPhoto('Familia/Eventos/b.jpg', 'Familia');
    await apply({ Familia: 'edit' });
    await sut.moveFolder(auth, { source: 'Familia/Boda', folder: 'Familia/Eventos' });
    await apply({ Familia: 'edit', 'Familia/Eventos/Boda': 'view' });
    const [change] = await sut.readChanges();

    await expect(sut.undoChange(auth, change.at)).resolves.toEqual({ restored: 1 });

    const albums = await getAlbums();
    expect(albums.map(({ name, account }) => `${name} (${account})`)).toEqual([
      'Familia/Boda (Familia)',
      'Familia/Eventos (Familia)',
    ]);
    expect(albums[0].photos).toEqual([boda]);
  });
});
