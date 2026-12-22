import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';
import PermissionsEditor from './PermissionsEditor.svelte';

const panel = {
  table: {
    root: '/mnt/nas',
    units: [
      { path: 'Familia', groups: { cercana: 'view' }, people: {} },
      { path: 'Personal', groups: {}, people: {} },
    ],
    groups: { cercana: ['padre@x.com'] },
  },
  users: [
    { id: 'admin', email: 'victor@x.com', name: 'Víctor', isAdmin: true },
    { id: 'padre', email: 'padre@x.com', name: 'Padre', isAdmin: false },
    { id: 'madre', email: 'madre@x.com', name: 'Madre', isAdmin: false },
  ],
  folders: ['Familia', 'Familia/Viajes', 'Personal', 'Personal/Boda'],
};

describe('PermissionsEditor', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn((url: string, init?: RequestInit) =>
      Promise.resolve(
        Response.json(
          init?.method === 'PUT' ? { applied: true, actions: [], warnings: [], errors: [] } : structuredClone(panel),
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows folders and inheritance, and saves the edited table', async () => {
    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    await expect.element(screen.getByRole('button', { name: 'Desplegar Familia' })).toBeVisible();
    expect(screen.getByText('Viajes').elements()).toHaveLength(0);

    await screen.getByRole('button', { name: 'Desplegar Familia' }).click();
    await expect.element(screen.getByText('Igual que Familia')).toBeVisible();
    await screen.getByRole('button', { name: 'Ver personas de Sin grupo' }).click();

    const viajes = screen.getByRole('row').filter({ hasText: 'Viajes' });
    await viajes.getByRole('checkbox').click();
    await viajes.getByRole('combobox').nth(1).selectOptions('edit');

    await screen.getByRole('button', { name: 'Desplegar Personal' }).click();
    const boda = screen.getByRole('row').filter({ hasText: 'Boda' });
    await boda.getByRole('checkbox').click();
    await boda.getByRole('combobox').nth(0).selectOptions('view');

    await screen.getByRole('button', { name: 'Guardar y aplicar' }).click();

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/table'), expect.anything()),
    );
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/table'))!;
    expect(JSON.parse(init.body)).toEqual({
      root: '/mnt/nas',
      units: {
        Familia: { groups: { cercana: 'view' }, people: {} },
        'Familia/Viajes': { groups: { cercana: 'view' }, people: { 'madre@x.com': 'edit' } },
        Personal: { groups: {}, people: {} },
        'Personal/Boda': { groups: { cercana: 'view' }, people: {} },
      },
      groups: { cercana: ['padre@x.com'] },
    });
  });

  it('filters folders, hides people without own settings and shows the access of a person', async () => {
    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    await expect.element(screen.getByRole('button', { name: 'Ver personas de cercana' })).toBeVisible();
    expect(screen.getByRole('table').getByText('Padre', { exact: true }).elements()).toHaveLength(0);

    await screen.getByPlaceholder('Buscar carpeta').fill('viaj');
    await expect.element(screen.getByRole('cell', { name: 'Familia/Viajes' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Personal' }).elements()).toHaveLength(0);

    await screen.getByRole('combobox').first().selectOptions('padre@x.com');
    const viajes = screen.getByRole('row').filter({ hasText: 'Familia/Viajes' });
    await expect.element(viajes.getByText('Ver', { exact: true })).toBeVisible();

    await screen.getByRole('combobox').first().selectOptions('madre@x.com');
    await expect.element(viajes.getByText('Nada', { exact: true })).toBeVisible();
  });

  it('shows the people of a group and marks folders where someone has their own permission', async () => {
    const withException = structuredClone(panel);
    withException.table.units[0].people = { 'padre@x.com': 'edit' } as never;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json(structuredClone(withException)))),
    );

    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    const familia = screen.getByRole('row').filter({ hasText: 'Familia' }).first();
    await familia.getByRole('button', { name: '1 excepción' }).click();

    await expect.element(screen.getByRole('table').getByText('Padre', { exact: true })).toBeVisible();
    await expect.element(familia.getByRole('combobox').nth(1)).toHaveValue('edit');
    expect(familia.getByRole('button', { name: '1 excepción' }).elements()).toHaveLength(0);
  });
});
