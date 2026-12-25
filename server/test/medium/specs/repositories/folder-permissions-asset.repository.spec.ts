import { Kysely } from 'kysely';
import { AssetStatus } from 'src/enum.js';
import { UNIT_EMAIL_DOMAIN } from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let database: Kysely<DB>;

const setup = async () => {
  const { ctx } = newMediumService(BaseService, {
    database,
    real: [AssetRepository, LibraryRepository],
    mock: [LoggingRepository],
  });
  const { user: viewer } = await ctx.newUser();
  const { user: familia } = await ctx.newUser({ email: `familia-${viewer.id}@${UNIT_EMAIL_DOMAIN}` });
  const { user: boda } = await ctx.newUser({ email: `boda-${viewer.id}@${UNIT_EMAIL_DOMAIN}` });
  const exists = async (table: 'album' | 'asset', id: string) =>
    !!(await database.selectFrom(table).select('id').where('id', '=', id).executeTakeFirst());
  return { ctx, sut: new FolderPermissionsAssetRepository(database), viewer, familia, boda, exists };
};

beforeAll(async () => {
  database = await getKyselyDB();
});

describe(FolderPermissionsAssetRepository.name, () => {
  describe('deleteEmptyAlbums', () => {
    it('removes the album a folder leaves behind when it changes account, and keeps its photos', async () => {
      const { ctx, sut, viewer, familia, boda, exists } = await setup();
      const newLibrary = (ownerId: string) =>
        ctx.get(LibraryRepository).create({ ownerId, name: 'Familia', importPaths: [], exclusionPatterns: [] });
      const library = await newLibrary(familia.id);
      const ownLibrary = await newLibrary(boda.id);
      const path = `/nas/${viewer.id}/Familia/Boda/a.jpg`;
      const { asset } = await ctx.newAsset({ ownerId: familia.id, libraryId: library.id, originalPath: path });
      const { album: old } = await ctx.newAlbum({ ownerId: familia.id, albumName: 'Familia/Boda' }, [asset.id]);
      await ctx.newAlbumUser({ albumId: old.id, userId: viewer.id });

      await expect(sut.deleteEmptyAlbums([familia.id, boda.id])).resolves.toEqual([]);

      const [movable] = await sut.getForMove([asset.id]);
      await sut.move(movable, {
        id: asset.id,
        originalPath: path,
        checksum: asset.checksum,
        libraryId: ownLibrary.id,
        ownerId: boda.id,
        sidecarPath: null,
        leaveAlbum: 'Familia/Boda',
      });
      const { album: current } = await ctx.newAlbum({ ownerId: boda.id, albumName: 'Familia/Boda' }, [asset.id]);

      const deleted = await sut.deleteEmptyAlbums([familia.id, boda.id]);

      expect(deleted).toEqual([{ id: old.id, albumName: 'Familia/Boda', userIds: expect.any(Array) }]);
      expect(deleted[0].userIds.toSorted()).toEqual([familia.id, viewer.id].toSorted());
      await expect(exists('album', old.id)).resolves.toBe(false);
      await expect(exists('album', current.id)).resolves.toBe(true);
      await expect(exists('asset', asset.id)).resolves.toBe(true);
    });

    it('keeps empty albums of people, and albums whose photos are in the trash', async () => {
      const { ctx, sut, viewer, familia, exists } = await setup();
      const { album: personal } = await ctx.newAlbum({ ownerId: viewer.id, albumName: 'Familia/Boda' });
      const { asset } = await ctx.newAsset({
        ownerId: familia.id,
        deletedAt: new Date(),
        status: AssetStatus.Trashed,
      });
      const { album: trashed } = await ctx.newAlbum({ ownerId: familia.id, albumName: 'Familia/Playa' }, [asset.id]);

      await expect(sut.deleteEmptyAlbums([familia.id])).resolves.toEqual([]);
      await expect(sut.deleteEmptyAlbums([])).resolves.toEqual([]);

      await expect(exists('album', personal.id)).resolves.toBe(true);
      await expect(exists('album', trashed.id)).resolves.toBe(true);
    });
  });
});
