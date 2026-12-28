import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import {
  MunicipalityMap,
  describeMunicipality,
  findMunicipality,
  loadMunicipalities,
} from 'src/folder-permissions/municipalities.js';
import type { LoggingRepository } from 'src/repositories/logging.repository.js';
import type { GeoPoint, ReverseGeocodeResult } from 'src/repositories/map.repository.js';
import { DB } from 'src/schema/index.js';

const NEARBY_DEGREES = 0.5;
const UPDATE_SIZE = 1000;
const SPAIN = { south: 27, north: 44, west: -19, east: 5 };

type MunicipalityName = Pick<ReverseGeocodeResult, 'city' | 'state'>;

const described = new Map<string, MunicipalityName>();

const readMap = async (logger: LoggingRepository): Promise<MunicipalityMap | undefined> => {
  try {
    return await loadMunicipalities();
  } catch (error) {
    logger.warn(`Unable to read the municipality boundaries: ${error}`);
  }
};

export const getMunicipalityName = async (
  db: Kysely<DB>,
  logger: LoggingRepository,
  point: GeoPoint,
): Promise<MunicipalityName | undefined> => {
  const map = await readMap(logger);
  const municipality = map && findMunicipality(map, point);
  if (!municipality) {
    return;
  }

  const known = described.get(municipality.code);
  if (known) {
    return known;
  }

  const places = await db
    .selectFrom('geodata_places')
    .select(['name', 'alternateNames', 'admin1Name', 'latitude', 'longitude'])
    .where('countryCode', '=', 'ES')
    .where('latitude', '>=', municipality.south / map.scale - NEARBY_DEGREES)
    .where('latitude', '<=', municipality.north / map.scale + NEARBY_DEGREES)
    .where('longitude', '>=', municipality.west / map.scale - NEARBY_DEGREES)
    .where('longitude', '<=', municipality.east / map.scale + NEARBY_DEGREES)
    .orderBy('id')
    .execute();
  const name = describeMunicipality(map, municipality, places);
  if (places.length > 0) {
    described.set(municipality.code, name);
  }
  return name;
};

@Injectable()
export class FolderMunicipalityRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  getLocatedPhotos() {
    return this.db
      .selectFrom('asset_exif')
      .select(['assetId', 'latitude', 'longitude', 'city', 'state', 'country'])
      .where('city', 'is not', null)
      .where('latitude', '>=', SPAIN.south)
      .where('latitude', '<=', SPAIN.north)
      .where('longitude', '>=', SPAIN.west)
      .where('longitude', '<=', SPAIN.east)
      .$narrowType<{ latitude: number; longitude: number; city: string }>()
      .execute();
  }

  async rename(assetIds: string[], from: ReverseGeocodeResult, to: ReverseGeocodeResult) {
    for (let start = 0; start < assetIds.length; start += UPDATE_SIZE) {
      await this.db
        .updateTable('asset_exif')
        .set({ city: to.city, state: to.state, country: to.country })
        .where('assetId', 'in', assetIds.slice(start, start + UPDATE_SIZE))
        .where('city', '=', from.city)
        .execute();
    }
  }
}
