import { getEffectiveLevel, type PermissionTable } from '#lib/folder-permissions/api.ts';
import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';
import AppearanceAccess from './AppearanceAccess.svelte';

const SARA = 'sara@x.com';
const table: PermissionTable = {
  root: '/mnt/nas',
  groups: { cercana: ['padre@x.com'] },
  units: [
    { path: 'Familia', groups: { cercana: 'edit' }, people: {} },
    { path: 'Personal', groups: {}, people: {} },
  ],
};
const people = [
  { id: 'padre', email: 'padre@x.com', name: 'Padre', isAdmin: false },
  { id: 'sara', email: 'Sara@x.com', name: 'Sara Navarro Montalt', isAdmin: false },
];
const names = [
  { name: 'Carmen', personIds: ['c1'] },
  { name: 'Sara Navarro Montalt', personIds: ['s1', 's2'] },
];
const folders = [
  { path: 'Familia/2010', photos: 3, total: 40 },
  { path: 'Familia/2010/Playa', photos: 0, total: 9 },
  { path: 'Familia/2012', photos: 1, total: 5 },
  { path: 'Personal/Cartas', photos: 1, total: 2 },
];

describe('AppearanceAccess', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let found = folders;

  beforeEach(() => {
    found = folders;
    fetchMock = vi.fn((url: string) => Promise.resolve(Response.json(url.endsWith('/people') ? names : found)));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const open = async () => {
    const onGive = vi.fn<(table: PermissionTable) => void>();
    const screen = await render(AppearanceAccess, { text: getFolderPermissionsText('es'), table, people, onGive });
    await screen.getByRole('combobox', { name: /Cuenta/ }).selectOptions(SARA);
    return { screen, onGive };
  };

  it('recognizes the person by name and gives access to the ticked folders', async () => {
    const { screen, onGive } = await open();
    await expect.element(screen.getByText('Podrá ver y editar 45 fotos más. Sale en 4 de ellas.')).toBeVisible();
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/people/folders'))!;
    expect(JSON.parse(init.body)).toEqual({ personIds: ['s1', 's2'] });
    await expect.element(screen.getByRole('checkbox', { name: /Familia\/2010/ })).toBeChecked();

    await screen.getByRole('checkbox', { name: /Familia\/2012/ }).click();
    await screen.getByRole('button', { name: 'Dar acceso' }).click();

    const given = onGive.mock.calls[0][0];
    expect(folders.map(({ path }) => getEffectiveLevel(given, path, SARA))).toEqual(['edit', 'none', 'none', 'none']);
    await expect.element(screen.getByText(/Sara Navarro Montalt podrá editar 1 carpetas más/)).toBeVisible();
  });

  it('leaves folders that only administrators see for the administrator to tick', async () => {
    const { screen, onGive } = await open();
    const letters = screen.getByRole('checkbox', { name: /Personal\/Cartas/ });
    await expect.element(letters).not.toBeChecked();
    await expect.element(screen.getByText(/ahora solo la ven los administradores/)).toBeVisible();

    await letters.click();
    await screen.getByRole('button', { name: 'Dar acceso' }).click();
    expect(getEffectiveLevel(onGive.mock.calls[0][0], 'Personal/Cartas', SARA)).toBe('edit');
  });

  it('says when the person is in no shared folder', async () => {
    found = folders.map((folder) => ({ ...folder, photos: 0 }));
    const { screen } = await open();
    await expect.element(screen.getByText('Sus fotos no están en ninguna carpeta compartida')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Dar acceso' }).elements()).toHaveLength(0);
  });
});
