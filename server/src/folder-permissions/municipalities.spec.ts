import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KnownPlace,
  MunicipalityMap,
  describeMunicipality,
  findMunicipality,
  getRegionName,
  loadMunicipalities,
} from 'src/folder-permissions/municipalities.js';
import type { FolderMunicipalityRepository } from 'src/folder-permissions/municipalities.repository.js';
import { FolderMunicipalityService } from 'src/folder-permissions/municipalities.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const street = { latitude: 39.491297, longitude: -0.359448 };
const lisbon = { latitude: 38.7223, longitude: -9.1393 };
const valencia: KnownPlace = {
  name: 'Valencia',
  alternateNames: 'Valence,València',
  latitude: 39.46975,
  longitude: -0.37739,
};
const tavernes: KnownPlace = {
  name: 'Tavernes Blanques',
  alternateNames: null,
  latitude: 39.5,
  longitude: -0.36667,
};

describe('municipalities', () => {
  let map: MunicipalityMap;
  const find = (latitude: number, longitude: number) => findMunicipality(map, { latitude, longitude })!;

  beforeAll(async () => {
    map = await loadMunicipalities();
  });

  it('should have every municipality of Spain', () => {
    expect(map.municipalities).toHaveLength(8132);
    expect(new Set(map.municipalities.map(({ region }) => region)).size).toBe(19);
  });

  it.each([
    ['Calle Escultor Mora Cirujeda', street.latitude, street.longitude, 'València'],
    ['Tavernes Blanques', 39.506, -0.3633, 'Tavernes Blanques'],
    ['El Saler', 39.3833, -0.3333, 'València'],
    ['Puerta del Sol', 40.4169, -3.7035, 'Madrid'],
    ['La Puebla de Arganzón, surrounded by Álava', 42.7669, -2.8306, 'La Puebla de Arganzón'],
    ['Llívia, surrounded by France', 42.4645, 1.9806, 'Llívia'],
    ['Teide', 28.2724, -16.6425, 'La Orotava'],
    ['Ceuta', 35.8894, -5.3198, 'Ceuta'],
  ])('should find the municipality of %s', (_, latitude, longitude, name) => {
    expect(find(latitude, longitude).name).toBe(name);
  });

  it('should not find a municipality outside Spain', () => {
    expect(findMunicipality(map, lisbon)).toBeUndefined();
    expect(findMunicipality(map, { latitude: 42.5063, longitude: 1.5218 })).toBeUndefined();
    expect(findMunicipality(map, { latitude: 36.1408, longitude: -5.3536 })).toBeUndefined();
  });

  it('should write the name as Immich does', () => {
    const municipality = findMunicipality(map, street)!;
    expect(describeMunicipality(map, municipality, [tavernes, valencia])).toEqual({
      city: 'Valencia',
      state: 'Comunidad Valenciana',
    });
    expect(describeMunicipality(map, municipality, [{ ...valencia, name: 'Valence' }]).city).toBe('Valence');
  });

  it('should use the official name when Immich does not know the municipality', () => {
    const municipality = findMunicipality(map, street)!;
    expect(describeMunicipality(map, municipality, [tavernes])).toEqual({
      city: 'València',
      state: 'Comunidad Valenciana',
    });
    expect(describeMunicipality(map, { ...municipality, name: "l'Eliana" }, []).city).toBe("L'Eliana");
  });
});

describe(getRegionName.name, () => {
  it('should write the region in Spanish, only in Spain', () => {
    expect(getRegionName({ countryCode: 'ES', admin1Code: '54' })).toBe('Castilla-La Mancha');
    expect(getRegionName({ countryCode: 'ES', admin1Code: null })).toBeUndefined();
    expect(getRegionName({ countryCode: 'IT', admin1Code: '07' })).toBeUndefined();
  });
});

describe(FolderMunicipalityService.name, () => {
  let sut: FolderMunicipalityService;
  let mocks: ServiceMocks;
  const repository = { getLocatedPhotos: vi.fn(), rename: vi.fn() };
  const right = { city: 'Valencia', state: 'Comunidad Valenciana', country: 'España' };
  const wrong = { city: 'Tavernes Blanques', state: 'Valencia', country: 'Spain' };
  const sea = { latitude: 39.45, longitude: -0.2 };

  beforeEach(() => {
    vi.resetAllMocks();
    ({ sut, mocks } = newTestService(FolderMunicipalityService));
    sut.municipalityRepository = repository as unknown as FolderMunicipalityRepository;
    mocks.map.reverseGeocode.mockResolvedValue(right);
  });

  it('should only change the photos with another municipality', async () => {
    repository.getLocatedPhotos.mockResolvedValue([
      { assetId: 'video', ...street, ...wrong },
      { assetId: 'photo', ...street, ...wrong },
      { assetId: 'correct', ...street, ...right },
      { assetId: 'abroad', ...lisbon, city: 'Lisbon', state: 'Lisbon', country: 'Portugal' },
    ]);
    await expect(sut.renamePhotos()).resolves.toBe(2);
    expect(repository.rename).toHaveBeenCalledExactlyOnceWith(['video', 'photo'], wrong, right);
    expect(mocks.map.reverseGeocode).toHaveBeenCalledTimes(1);
  });

  it('should translate the photos of Spain outside every municipality', async () => {
    repository.getLocatedPhotos.mockResolvedValue([
      { assetId: 'boat', ...sea, ...wrong },
      { assetId: 'translated', ...sea, ...right },
    ]);
    await expect(sut.renamePhotos()).resolves.toBe(1);
    expect(repository.rename).toHaveBeenCalledExactlyOnceWith(['boat'], wrong, right);
    expect(mocks.map.reverseGeocode).toHaveBeenCalledExactlyOnceWith(sea);
  });

  it('should do nothing when the names of places are turned off', async () => {
    mocks.systemMetadata.get.mockResolvedValue({ reverseGeocoding: { enabled: false } });
    await expect(sut.renamePhotos()).resolves.toBe(0);
    expect(repository.getLocatedPhotos).not.toHaveBeenCalled();
  });
});
