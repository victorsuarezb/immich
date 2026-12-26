import PlaceResults from '#lib/folder-permissions/PlaceResults.svelte';
import SavedPlaces from '#lib/folder-permissions/SavedPlaces.svelte';
import { savedPlacesManager } from '#lib/folder-permissions/saved-places.svelte.ts';
import { render } from 'vitest-browser-svelte';

const home = {
  id: 'home',
  name: 'Casa de José',
  latitude: 39.4,
  longitude: -0.4,
  canManage: true,
  sharing: 'some' as const,
  folders: ['f1'],
};
const beach = { id: 'beach', name: 'Playa', latitude: 39, longitude: -0.2, canManage: false };
const folders = [
  { ownerId: 'f1', path: 'Familia' },
  { ownerId: 'f2', path: 'Amigos' },
];
const audience = {
  groups: [
    { name: 'Suarez', parent: 'Familia' },
    { name: 'Familia', parent: null },
  ],
  people: [{ id: 'tia', name: 'Tía Carmen' }],
};

type Answer = { body: unknown; status?: number };
const answer = (reply: (url: string, init?: RequestInit) => Answer) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
    const { body, status } = reply(String(url), init);
    return Promise.resolve(Response.json(body, { status }));
  });

describe('SavedPlaces', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    savedPlacesManager.places = [];
    savedPlacesManager.folders = [];
    savedPlacesManager.audience = null;
    savedPlacesManager.canShare = false;
  });

  it('chooses a saved place and only offers to change those one manages', async () => {
    answer(() => ({ body: { places: [home, beach], folders } }));
    const onSelect = vi.fn();
    const screen = await render(SavedPlaces, { onSelect });
    await screen.getByRole('button', { name: 'Playa', exact: true }).click();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'beach' }));
    await expect.element(screen.getByRole('button', { name: 'Change: Casa de José' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change: Playa' }).elements()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Save this place' }).elements()).toHaveLength(0);
  });

  it('lets the administrator choose groups and people', async () => {
    const fetch = answer(() => ({ body: { places: [], folders, audience, canShare: true } }));
    const screen = await render(SavedPlaces, { point: { lat: 1, lng: 2 }, suggestedName: 'Casa', onSelect: vi.fn() });
    await expect.poll(() => savedPlacesManager.canShare).toBe(true);
    await screen.getByRole('button', { name: 'Save this place' }).click();
    await expect.element(screen.getByRole('radio', { name: 'Everyone', exact: false })).toBeChecked();
    await screen.getByRole('radio', { name: 'Only the groups', exact: false }).click();
    const save = screen.getByRole('button', { name: 'Save', exact: true });
    await expect.element(save).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Amigos' }).elements()).toHaveLength(0);
    await screen.getByRole('checkbox', { name: 'Suarez' }).click();
    await screen.getByRole('checkbox', { name: 'Tía Carmen' }).click();
    await save.click();
    await vi.waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    const sent = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(sent[1]!.body as string)).toMatchObject({
      sharing: 'some',
      groups: ['Suarez'],
      people: ['tia'],
      folders: [],
    });
  });

  it('saves the point for the editors of the chosen folders', async () => {
    const fetch = answer(() => ({ body: { places: [], folders, audience: null, canShare: true } }));
    const screen = await render(SavedPlaces, {
      point: { lat: 41.9, lng: 12.48 },
      suggestedName: 'Fontana di Trevi',
      onSelect: vi.fn(),
    });
    await screen.getByRole('button', { name: 'Save this place' }).click();
    await expect.element(screen.getByLabelText('Name of the place')).toHaveValue('Fontana di Trevi');
    await screen.getByRole('radio', { name: 'Only who can edit', exact: false }).click();
    await expect.element(screen.getByRole('checkbox', { name: 'Amigos' })).not.toBeChecked();
    await screen.getByRole('checkbox', { name: 'Familia' }).click();
    await screen.getByRole('button', { name: 'Save', exact: true }).click();

    await vi.waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    const sent = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(sent[1]!.body as string)).toEqual({
      name: 'Fontana di Trevi',
      latitude: 41.9,
      longitude: 12.48,
      sharing: 'some',
      folders: ['f1'],
      groups: [],
      people: [],
    });
  });

  it('changes and removes a place', async () => {
    const fetch = answer(() => ({ body: { places: [home], folders, audience, canShare: true } }));
    const screen = await render(SavedPlaces, { point: { lat: 39.5, lng: -0.4 }, onSelect: vi.fn() });
    await screen.getByRole('button', { name: 'Change: Casa de José' }).click();
    await expect.element(screen.getByRole('checkbox', { name: 'Familia' }).last()).toBeChecked();
    await screen.getByRole('button', { name: 'Remove from the list' }).click();
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([url, init]) => init?.method === 'DELETE' && String(url).endsWith('/home'))).toBe(
        true,
      ),
    );
  });
});

describe('PlaceResults', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    savedPlacesManager.places = [];
  });

  it('finds saved places without accents and searches only when asked to', async () => {
    savedPlacesManager.places = [home, beach];
    const place = { name: 'Calle José', detail: 'Torrent', latitude: 39.1, longitude: -0.1 };
    const fetch = answer(() => ({ body: { places: [place], failed: false } }));
    const onSelect = vi.fn();
    const screen = await render(PlaceResults, { name: 'jose', onSelect, onSearch: vi.fn() });
    await expect.element(screen.getByRole('button', { name: 'Casa de José' })).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();

    await screen.getByRole('button', { name: 'Search streets and sights: “jose”' }).click();
    await screen.getByRole('button', { name: 'Calle José', exact: false }).click();
    expect(onSelect).toHaveBeenCalledWith(place);
    expect(String(fetch.mock.calls[0][0])).toContain('/folder-permissions/places/search?query=jose');
    await expect.element(screen.getByText('© OpenStreetMap', { exact: false })).toBeVisible();
  });

  it('tells when nothing was found and when the service is down', async () => {
    answer(() => ({ body: { places: [], failed: false } }));
    const screen = await render(PlaceResults, { name: 'xyzzy', onSelect: vi.fn(), onSearch: vi.fn() });
    await screen.getByRole('button', { name: 'Search streets', exact: false }).click();
    await expect.element(screen.getByText('Nothing was found', { exact: false })).toBeVisible();
    await screen.rerender({ name: 'other' });
    answer(() => ({ body: {}, status: 500 }));
    await screen.getByRole('button', { name: 'Search streets', exact: false }).click();
    await expect.element(screen.getByText('does not answer', { exact: false })).toBeVisible();
  });

  it('leaves coordinates to the search box', async () => {
    const screen = await render(PlaceResults, { name: '39.4, -0.4', onSelect: vi.fn(), onSearch: vi.fn() });
    expect(screen.container.querySelectorAll('button')).toHaveLength(0);
  });
});
