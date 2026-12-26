import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CartoCiudadPlace,
  expandStreetType,
  fromCartoCiudad,
  fromNominatim,
  fromPhoton,
  looksLikeAddress,
  mergePlaces,
  pickAddresses,
} from 'src/folder-permissions/places.js';
import { FolderPlacesService } from 'src/folder-permissions/places.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const directory = await vi.hoisted(async () => {
  const [{ mkdtemp }, { tmpdir }, { join }] = await Promise.all([
    import('node:fs/promises'),
    import('node:os'),
    import('node:path'),
  ]);
  const path = await mkdtemp(join(tmpdir(), 'places-'));
  process.env.FOLDER_PERMISSIONS_PLACES = join(path, 'data', 'places.json');
  return path;
});
const file = join(directory, 'data', 'places.json');

const trevi = {
  lat: '41.9009',
  lon: '12.4833',
  name: 'Fontana di Trevi',
  display_name: 'Fontana di Trevi, Piazza di Trevi, Roma, Italia',
};
const street: CartoCiudadPlace = {
  id: '1',
  type: 'callejero',
  address: 'COLON',
  tip_via: 'CALLE',
  muni: 'Torrent',
  province: 'Valencia/València',
  lat: 0,
  lng: 0,
};

describe('places', () => {
  it('knows which searches are addresses', () => {
    expect(looksLikeAddress('Calle Colón, Torrent')).toBe(true);
    expect(looksLikeAddress('c/ Mayor 3')).toBe(true);
    expect(looksLikeAddress('Colón 5 Torrent')).toBe(true);
    expect(looksLikeAddress('Fontana di Trevi')).toBe(false);
    expect(looksLikeAddress('Plaza')).toBe(false);
  });

  it('spells out the abbreviations that CartoCiudad does not know', () => {
    expect(expandStreetType('c/ Mayor 3, Cuenca')).toBe('calle Mayor 3, Cuenca');
    expect(expandStreetType('C/Mayor 3')).toBe('calle Mayor 3');
    expect(expandStreetType('Avda. al Vedat 5')).toBe('avenida al Vedat 5');
    expect(expandStreetType('Calle Mayor')).toBe('Calle Mayor');
    expect(expandStreetType('Colón 5')).toBe('Colón 5');
  });

  it('leaves out the streets that nobody asked for', () => {
    const none = { exact: [], similar: [] };
    expect(pickAddresses('calle colón 5, torrent', [street]).exact).toEqual([street]);
    expect(pickAddresses('calle colón, valència', [street]).exact).toEqual([street]);
    expect(pickAddresses('via del corso 5, roma', [street])).toEqual(none);
    expect(pickAddresses('calle 5', [street])).toEqual(none);
  });

  it('prefers the number and the name that were written', () => {
    const [five, six] = [5, 6].map((portalNumber) => ({ ...street, portalNumber, address: `COLON ${portalNumber}` }));
    const longer = { ...street, address: 'CRISTOBAL COLON' };
    expect(pickAddresses('calle colon 5 torrent', [six, five]).exact).toEqual([five]);
    expect(pickAddresses('calle colon 9 torrent', [six, five]).exact).toEqual([six, five]);
    expect(pickAddresses('calle colon torrent', [longer, street])).toEqual({ exact: [street], similar: [longer] });
  });

  it('describes a street and takes its middle when it has no point', () => {
    const geom = 'MULTILINESTRING ((-0.1 39.1, -0.2 39.2, -0.3 39.3))';
    expect(fromCartoCiudad(street)).toBeUndefined();
    expect(fromCartoCiudad({ ...street, geom, portalNumber: 5, postalCode: '46900' })).toEqual({
      name: 'Calle Colon 5',
      detail: '46900, Torrent, Valencia/València',
      latitude: 39.2,
      longitude: -0.2,
    });
  });

  it('describes sights and house numbers', () => {
    expect(fromNominatim(trevi)).toEqual({
      name: 'Fontana di Trevi',
      detail: 'Piazza di Trevi, Roma, Italia',
      latitude: 41.9009,
      longitude: 12.4833,
    });
    expect(
      fromNominatim({
        lat: '39.4',
        lon: '-0.4',
        name: '',
        display_name: '5, Calle Mayor, Torrent, España',
        address: { road: 'Calle Mayor', house_number: '5' },
      }),
    ).toMatchObject({ name: 'Calle Mayor, 5', detail: 'Torrent, España' });
    expect(fromNominatim({ ...trevi, lat: 'x' })).toBeUndefined();
    expect(
      fromPhoton({
        geometry: { coordinates: [12.48, 41.9] },
        properties: { name: 'Fontana di Trevi', city: 'Roma', country: 'Italia' },
      }),
    ).toEqual({ name: 'Fontana di Trevi', detail: 'Roma, Italia', latitude: 41.9, longitude: 12.48 });
  });

  it('shows once what two sources found', () => {
    const place = fromNominatim(trevi)!;
    expect(mergePlaces([place, undefined, { ...place, detail: 'Roma' }])).toEqual([place]);
  });
});

const as = (id: string, isAdmin = false) => ({ user: { id, isAdmin, email: `${id}@x.com` } }) as any;

describe(FolderPlacesService.name, () => {
  const home = { name: 'Casa de los abuelos', latitude: 39.4, longitude: -0.4 };
  const rights: Record<string, string[]> = { admin: ['familia', 'amigos'], tia: ['familia'], amiga: ['amigos'] };
  let sut: FolderPlacesService;
  let mocks: ServiceMocks;
  let geocoder: Record<
    'searchNominatim' | 'searchPhoton' | 'searchCartoCiudad' | 'findCartoCiudad',
    ReturnType<typeof vi.fn>
  >;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(FolderPlacesService));
    sut.searchIntervalMs = 0;
    geocoder = {
      searchNominatim: vi.fn().mockResolvedValue([trevi]),
      searchPhoton: vi.fn().mockResolvedValue([]),
      searchCartoCiudad: vi.fn().mockResolvedValue([]),
      findCartoCiudad: vi.fn(),
    };
    sut.geocoder = geocoder as any;
    const tableUsers = ['admin', 'tia', 'prima', 'amiga', 'madre'].map((id) => ({
      id,
      name: id,
      email: `${id}@x.com`,
    }));
    mocks.user.getList.mockResolvedValue([...tableUsers, { id: 'extraño', name: 'extraño', email: 'e@x.com' }] as any);
    sut.folders = {
      getUserIdsWithAccess: () => Promise.resolve(new Set(tableUsers.map(({ id }) => id))),
      readTable: () =>
        Promise.resolve({
          root: '/nas',
          units: [],
          groups: { Suarez: ['tia@x.com'], Cercana: ['madre@x.com'], Todos: [] },
          parents: { Suarez: 'Todos' },
        }),
      getEditableFolders: ({ user }: any) =>
        Promise.resolve((rights[user.id] ?? []).map((ownerId) => ({ ownerId, path: ownerId }))),
    } as any;
  });

  afterEach(async () => {
    await rm(join(directory, 'data'), { recursive: true, force: true });
  });

  const namesFor = async (id: string, isAdmin = false) => {
    const { places } = await sut.getAll(as(id, isAdmin));
    return places.map(({ name }) => name);
  };

  it('finds a sight, asks once and leaves the other services alone', async () => {
    const first = await sut.search(' Fontana  di Trevi ', 'es');
    expect(first).toMatchObject({ failed: false, places: [{ name: 'Fontana di Trevi' }] });
    await expect(sut.search('fontana di trevi', 'es')).resolves.toEqual(first);
    expect(geocoder.searchNominatim).toHaveBeenCalledExactlyOnceWith('Fontana di Trevi', 'es');
    expect(geocoder.searchPhoton).not.toHaveBeenCalled();
    expect(geocoder.searchCartoCiudad).not.toHaveBeenCalled();
  });

  it('asks for the point of a Spanish street and shows it first', async () => {
    geocoder.searchCartoCiudad.mockResolvedValue([street, { ...street, id: '2', address: 'FALLA' }]);
    geocoder.findCartoCiudad.mockResolvedValue({ lat: 39.43, lng: -0.47 });
    const { places } = await sut.search('calle colon torrent', 'es');
    expect(places.map(({ name }) => name)).toEqual(['Calle Colon', 'Fontana di Trevi']);
    expect(geocoder.findCartoCiudad).toHaveBeenCalledOnce();
  });

  it('turns to Photon when nothing matches', async () => {
    geocoder.searchNominatim.mockResolvedValue([]);
    geocoder.searchPhoton.mockResolvedValue([
      { geometry: { coordinates: [12.48, 41.9] }, properties: { name: 'Fontana di Trevi' } },
    ]);
    await expect(sut.search('Fontana de Trebi', 'es')).resolves.toMatchObject({
      places: [{ name: 'Fontana di Trevi' }],
    });
  });

  it('has nothing to show, rather than a failure, when only Photon is down', async () => {
    geocoder.searchNominatim.mockResolvedValue([]);
    geocoder.searchPhoton.mockRejectedValue(new Error('down'));
    await expect(sut.search('xyzzy', 'es')).resolves.toEqual({ places: [], failed: false });
  });

  it('says that a service failed and does not remember that answer', async () => {
    geocoder.searchNominatim.mockRejectedValue(new Error('down'));
    geocoder.searchPhoton.mockRejectedValueOnce(new Error('down'));
    await expect(sut.search('Trevi', 'es')).resolves.toEqual({ places: [], failed: true });
    geocoder.searchNominatim.mockResolvedValue([trevi]);
    await expect(sut.search('Trevi', 'es')).resolves.toMatchObject({ failed: false, places: [{}] });
  });

  it('waits between two searches of OpenStreetMap', async () => {
    sut.searchIntervalMs = 60;
    const start = Date.now();
    await sut.search('one', 'es');
    await sut.search('two', 'es');
    expect(Date.now() - start).toBeGreaterThanOrEqual(55);
  });

  it('refuses an empty search', async () => {
    await expect(sut.search(' a ', 'es')).rejects.toThrow('Write between');
    await expect(sut.search(['a', 'b'], 'es')).rejects.toThrow('Write between');
  });

  it('gives a place only to the editors of its folders', async () => {
    await sut.create(as('admin', true), { ...home, folders: ['familia'] });
    await expect(namesFor('tia')).resolves.toEqual([home.name]);
    await expect(namesFor('admin', true)).resolves.toEqual([home.name]);
    await expect(namesFor('amiga')).resolves.toEqual([]);
    await expect(namesFor('madre')).resolves.toEqual([]);
    const { places } = await sut.getAll(as('tia'));
    expect(places[0]).toEqual({ ...home, id: places[0].id, canManage: false });
  });

  it('keeps a place without folders for who saved it, also from the administrator', async () => {
    const { id } = await sut.create(as('tia'), home);
    await expect(namesFor('tia')).resolves.toEqual([home.name]);
    await expect(namesFor('admin', true)).resolves.toEqual([]);
    await expect(sut.remove(as('admin', true), id)).rejects.toThrow('gone');
  });

  it('gives a place to everyone with access, and to nobody else', async () => {
    await sut.create(as('admin', true), { ...home, sharing: 'everyone' });
    for (const id of ['tia', 'amiga', 'madre']) {
      await expect(namesFor(id)).resolves.toEqual([home.name]);
    }
    await expect(namesFor('extraño')).resolves.toEqual([]);
    await expect(sut.create(as('extraño'), { ...home, sharing: 'everyone' })).rejects.toThrow('Only who can see');
  });

  it('gives a place to the chosen groups, with those inside them, and people', async () => {
    const { id } = await sut.create(as('admin', true), { ...home, sharing: 'some', groups: ['Todos'] });
    await expect(namesFor('tia')).resolves.toEqual([home.name]);
    await expect(namesFor('madre')).resolves.toEqual([]);
    await sut.update(as('admin', true), id, { ...home, sharing: 'some', people: ['madre'] });
    await expect(namesFor('tia')).resolves.toEqual([]);
    await expect(namesFor('madre')).resolves.toEqual([home.name]);
    await sut.update(as('admin', true), id, { ...home, sharing: 'me' });
    await expect(namesFor('madre')).resolves.toEqual([]);
  });

  it('tells the groups and the people only to the administrator', async () => {
    const { audience } = await sut.getAll(as('admin', true));
    expect(audience?.groups).toContainEqual({ name: 'Suarez', parent: 'Todos' });
    expect(audience?.people.map(({ id }) => id)).not.toContain('extraño');
    await expect(sut.getAll(as('tia'))).resolves.toMatchObject({ audience: null });
    await expect(sut.create(as('tia'), { ...home, sharing: 'some', people: ['madre'] })).rejects.toThrow('only share');
  });

  it('keeps what the administrator shared when who saved the place changes it, unless it is made private', async () => {
    const { id } = await sut.create(as('tia'), { ...home, sharing: 'some', folders: ['familia'] });
    await sut.update(as('admin', true), id, { ...home, sharing: 'some', folders: ['familia'], people: ['amiga'] });
    const { places } = await sut.getAll(as('tia'));
    expect(places[0]).toMatchObject({ sharing: 'some', people: [], hasOthers: true });
    await sut.update(as('tia'), id, { ...home, name: 'Casa', sharing: 'some', folders: [] });
    await expect(namesFor('amiga')).resolves.toEqual(['Casa']);
    await sut.update(as('tia'), id, { ...home, sharing: 'me' });
    await expect(namesFor('amiga')).resolves.toEqual([]);
  });

  it('opens nothing that was saved before one could choose who sees it', async () => {
    const saved = { ...home, createdBy: 'admin' };
    await sut.create(as('admin', true), home);
    await writeFile(
      file,
      JSON.stringify([
        { ...saved, id: '1', name: 'mine', folders: [] },
        { ...saved, id: '2', name: 'shared', folders: ['familia'] },
      ]),
    );
    await expect(namesFor('admin', true)).resolves.toEqual(['mine', 'shared']);
    await expect(namesFor('tia')).resolves.toEqual(['shared']);
    await expect(namesFor('madre')).resolves.toEqual([]);
  });

  it('refuses to share with a folder that one cannot edit', async () => {
    await expect(sut.create(as('tia'), { ...home, folders: ['amigos'] })).rejects.toThrow('only share');
    await expect(sut.create(as('tia'), { ...home, name: ' ' })).rejects.toThrow('needs a name');
    await expect(sut.create(as('tia'), { ...home, latitude: 91 })).rejects.toThrow('needs a name');
  });

  it('lets only who saved it and the administrator change and remove it', async () => {
    const { id } = await sut.create(as('tia'), { ...home, folders: ['familia'] });
    rights.prima = ['familia'];
    await expect(sut.update(as('prima'), id, home)).rejects.toThrow('Only who saved');
    await expect(sut.remove(as('prima'), id)).rejects.toThrow('Only who saved');
    await expect(sut.remove(as('amiga'), id)).rejects.toThrow('gone');
    await sut.update(as('admin', true), id, { ...home, name: 'Casa', folders: ['amigos'] });
    await expect(namesFor('amiga')).resolves.toEqual(['Casa']);
    await sut.remove(as('tia'), id);
    await expect(namesFor('amiga')).resolves.toEqual([]);
  });

  it('keeps every place when several are saved at once', async () => {
    await Promise.all(['a', 'b', 'c'].map((name) => sut.create(as('tia'), { ...home, name })));
    await expect(namesFor('tia')).resolves.toEqual(['a', 'b', 'c']);
    expect(JSON.parse(await readFile(file, 'utf8'))).toHaveLength(3);
  });

  it('does not overwrite a file that it cannot read', async () => {
    await sut.create(as('tia'), home);
    await writeFile(file, '{broken');
    await expect(sut.create(as('tia'), home)).rejects.toThrow();
    await expect(readFile(file, 'utf8')).resolves.toBe('{broken');
  });
});
