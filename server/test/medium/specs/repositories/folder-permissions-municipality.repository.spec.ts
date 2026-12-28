import { Kysely } from 'kysely';
import { FolderMunicipalityRepository, getMunicipalityName } from 'src/folder-permissions/municipalities.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let database: Kysely<DB>;

const street = { latitude: 39.491297, longitude: -0.359448 };

beforeAll(async () => {
  database = await getKyselyDB();
  const place = { countryCode: 'ES', admin1Name: 'Valencia', modificationDate: '2026-01-01' };
  await database
    .insertInto('geodata_places')
    .values([
      { ...place, id: 1, name: 'Tavernes Blanques', latitude: 39.5, longitude: -0.36667 },
      { ...place, id: 2, name: 'Valencia', latitude: 39.46975, longitude: -0.37739, alternateNames: 'València' },
    ])
    .execute();
});

describe(FolderMunicipalityRepository.name, () => {
  it('should name the municipality of a point and not the nearest one', async () => {
    const { ctx } = newMediumService(BaseService, { database, real: [], mock: [LoggingRepository] });
    const logger = ctx.getMock(LoggingRepository);
    await expect(getMunicipalityName(database, logger, street)).resolves.toEqual({
      city: 'Valencia',
      state: 'Valencia',
    });
    await expect(getMunicipalityName(database, logger, { latitude: 41.9, longitude: 12.48 })).resolves.toBeUndefined();
  });

  it('should rename the located photos', async () => {
    const { ctx } = newMediumService(BaseService, { database, real: [], mock: [LoggingRepository] });
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id });
    const from = { city: 'Tavernes Blanques', state: 'Valencia', country: 'Spain' };
    await ctx.newExif({ assetId: asset.id, ...street, ...from });

    const sut = new FolderMunicipalityRepository(database);
    await expect(sut.getLocatedPhotos()).resolves.toEqual([{ assetId: asset.id, ...street, ...from }]);

    await sut.rename([asset.id], from, { ...from, city: 'Valencia' });
    await expect(sut.getLocatedPhotos()).resolves.toEqual([
      { assetId: asset.id, ...street, ...from, city: 'Valencia' },
    ]);
  });
});
