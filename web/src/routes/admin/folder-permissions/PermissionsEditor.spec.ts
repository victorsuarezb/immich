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
          init?.method === 'PUT'
            ? { running: false, applied: true, actions: [], warnings: [], errors: [] }
            : url.endsWith('/table/status')
              ? { running: false }
              : structuredClone(panel),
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
    await expect
      .element(viajes.getByRole('combobox').nth(0).getByRole('option', { name: 'Ver, igual que Familia' }))
      .toBeInTheDocument();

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
        'Familia/Viajes': { groups: { cercana: 'inherit' }, people: { 'madre@x.com': 'edit' } },
        Personal: { groups: {}, people: {} },
        'Personal/Boda': { groups: { cercana: 'view' }, people: { 'madre@x.com': 'inherit' } },
      },
      groups: { cercana: ['padre@x.com'] },
    });
  });

  it('keeps the groups closed until asked, and remembers their unsaved changes', async () => {
    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    const toggle = screen.getByRole('button', { name: /^Grupos/ });
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect.element(screen.getByRole('table')).toBeVisible();
    const card = screen.getByTestId('folder-permissions-group');
    expect(card.elements()).toHaveLength(0);

    await toggle.click();
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
    await card.getByRole('checkbox', { name: 'Madre' }).click();
    await toggle.click();
    expect(card.elements()).toHaveLength(0);

    await toggle.click();
    await expect.element(card.getByRole('checkbox', { name: 'Madre' })).toBeChecked();
  });

  it('waits for a long save and then shows its result', async () => {
    let status: object = { running: false };
    const answer = (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        status = { running: true };
        return status;
      }
      return url.endsWith('/table/status') ? status : structuredClone(panel);
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => Promise.resolve(Response.json(answer(url, init)))),
    );
    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    await screen.getByRole('button', { name: 'Guardar y aplicar' }).click();

    await expect.element(screen.getByText(/se están aplicando/)).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Aplicando…' })).toBeDisabled();
    status = {
      running: false,
      applied: true,
      actions: [],
      warnings: ['tia@x.com has no Immich account yet'],
      errors: [],
    };
    await expect
      .element(screen.getByText('tia@x.com has no Immich account yet'), { timeout: 10_000 })
      .toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Guardar y aplicar' })).toBeEnabled();
  });

  it('filters folders, hides people without own settings and shows the access of a person', async () => {
    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    await expect.element(screen.getByRole('button', { name: 'Ver personas de cercana' })).toBeVisible();
    expect(screen.getByRole('table').getByText('Padre', { exact: true }).elements()).toHaveLength(0);

    await screen.getByPlaceholder('Buscar carpeta').fill('viaj');
    await expect.element(screen.getByRole('cell', { name: 'Familia/Viajes' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Personal' }).elements()).toHaveLength(0);

    await screen.getByRole('combobox', { name: 'Comprobar el acceso de' }).selectOptions('padre@x.com');
    const viajes = screen.getByRole('row').filter({ hasText: 'Familia/Viajes' });
    await expect.element(viajes.getByText('Ver', { exact: true })).toBeVisible();

    await screen.getByRole('combobox', { name: 'Comprobar el acceso de' }).selectOptions('madre@x.com');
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

  it('keeps saved folders on none and shows what an inheriting group gets', async () => {
    const data = structuredClone(panel);
    data.folders.push('Familia/Papelera', 'Familia/Viajes/Roma');
    data.table.groups = { cercana: ['padre@x.com', 'madre@x.com'], suarez: ['tio@x.com'] } as never;
    data.users.push({ id: 'tio', email: 'tio@x.com', name: 'Tío', isAdmin: false });
    data.table.units = [
      { path: 'Familia', groups: { cercana: 'edit' }, people: { 'madre@x.com': 'none' } },
      { path: 'Familia/Papelera', groups: {}, people: {} },
      { path: 'Familia/Viajes', groups: { cercana: 'inherit', suarez: 'view' }, people: {} },
    ] as never;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json(structuredClone(data)))),
    );

    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    const papelera = screen.getByRole('row').filter({ hasText: 'Papelera' });
    await expect.element(papelera.getByRole('combobox').nth(0)).toHaveValue('none');

    const viajes = screen.getByRole('row').filter({ hasText: 'Viajes' });
    await expect.element(viajes.getByRole('combobox').nth(0)).toHaveValue('inherit');
    await expect.element(viajes.getByRole('combobox').nth(0)).toHaveClass('bg-green-100', 'border-dashed');
    await expect.element(viajes.getByRole('button', { name: '1 excepción' })).toBeVisible();

    const familia = screen.getByRole('row').filter({ hasText: 'Familia' }).first();
    await familia.getByRole('combobox').nth(0).selectOptions('view');
    await expect.element(viajes.getByRole('combobox').nth(0)).toHaveClass('bg-yellow-100');
    await expect.element(papelera.getByRole('combobox').nth(0)).toHaveClass('bg-red-100');

    await screen.getByRole('button', { name: 'Desplegar Familia/Viajes' }).click();
    const roma = screen.getByRole('row').filter({ hasText: 'Roma' });
    await roma.getByRole('checkbox').click();
    await expect.element(roma.getByRole('combobox').nth(0)).toHaveClass('bg-yellow-100');
    await expect.element(roma.getByRole('combobox').nth(1)).toHaveClass('bg-yellow-100', 'border-dashed');
    await expect
      .element(roma.getByRole('combobox').nth(1).getByRole('option', { name: 'Ver, igual que Viajes' }))
      .toBeInTheDocument();

    await screen.getByRole('combobox', { name: 'Comprobar el acceso de' }).selectOptions('madre@x.com');
    await expect.element(roma.getByText('Nada', { exact: true }).first()).toBeVisible();
  });

  it('copies the groups and own permissions of one person to another', async () => {
    const data = structuredClone(panel);
    data.users.push({ id: 'pablo', email: 'Pablo@x.com', name: 'Pablo', isAdmin: false });
    data.table.groups = { cercana: ['padre@x.com'], amigos: ['pablo@x.com'] } as never;
    data.table.units = [
      { path: 'Familia', groups: { cercana: 'view' }, people: {} },
      { path: 'Personal', groups: { amigos: 'view' }, people: { 'pablo@x.com': 'edit' } },
      { path: 'Personal/Boda', groups: {}, people: { 'padre@x.com': 'edit' } },
    ] as never;
    const save = vi.fn();
    const answer = (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        save(JSON.parse(init.body as string));
        return { running: false };
      }
      return url.endsWith('/table/status') ? { running: false } : structuredClone(data);
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => Promise.resolve(Response.json(answer(url, init)))),
    );

    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    await screen.getByRole('button', { name: /^Grupos/ }).click();
    const copy = screen.getByTestId('folder-permissions-copy');
    await expect.element(copy.getByRole('button', { name: 'Copiar' })).toBeDisabled();
    await copy.getByRole('combobox', { name: 'De' }).selectOptions('padre@x.com');
    await copy.getByRole('combobox', { name: 'A', exact: true }).selectOptions('pablo@x.com');
    await expect.element(copy.getByText('Entra en: cercana')).toBeVisible();
    await expect.element(copy.getByText('Sale de: amigos')).toBeVisible();
    expect(
      copy
        .getByRole('listitem')
        .elements()
        .map((item) => item.textContent),
    ).toEqual([
      'Entra en: cercana',
      'Sale de: amigos',
      'Familia: Nada → Ver',
      'Personal: Editar → Nada',
      'Personal/Boda: Nada → Editar',
    ]);

    await copy.getByRole('button', { name: 'Copiar' }).click();
    await expect.element(copy.getByText(/Pablo tiene ahora los mismos permisos que Padre/)).toBeVisible();
    await screen.getByRole('button', { name: 'Guardar y aplicar' }).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0]).toEqual({
      root: '/mnt/nas',
      units: {
        Familia: { groups: { cercana: 'view' }, people: {} },
        Personal: { groups: { amigos: 'view' }, people: {} },
        'Personal/Boda': { groups: {}, people: { 'padre@x.com': 'edit', 'pablo@x.com': 'edit' } },
      },
      groups: { cercana: ['padre@x.com', 'pablo@x.com'], amigos: [] },
    });
  });

  it('puts a group inside another and says where each permission comes from', async () => {
    const data = structuredClone(panel);
    data.table.groups = { cercana: ['padre@x.com'], primos: ['madre@x.com'] } as never;
    const answer = (url: string) => (url.endsWith('/table/status') ? { running: false } : structuredClone(data));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => Promise.resolve(Response.json(answer(url)))),
    );

    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    await screen.getByRole('button', { name: /^Grupos/ }).click();
    const card = screen.getByTestId('folder-permissions-group').filter({ hasText: 'primos' }).last();
    await card.getByRole('combobox').selectOptions('cercana');
    const table = screen.getByRole('table');
    await expect.element(table.getByRole('button', { name: /cercana/ })).toHaveTextContent('cercana (2)');
    expect(table.getByRole('button', { name: /primos/ }).elements()).toHaveLength(0);

    await table.getByRole('button', { name: /cercana/ }).click();
    await expect.element(table.getByRole('button', { name: /primos/ })).toBeVisible();
    const familia = screen.getByRole('row').filter({ hasText: 'Familia' }).first();
    await expect.element(familia.getByRole('option', { name: 'Ver, según cercana' })).toBeInTheDocument();
    await expect.element(familia.getByRole('combobox').nth(1)).toHaveClass('bg-yellow-100', 'border-dashed');
    await familia.getByRole('combobox').nth(1).selectOptions('edit');
    await table.getByRole('button', { name: /Ocultar personas de cercana/ }).click();
    await expect.element(familia.getByRole('button', { name: '1 excepción' })).toHaveAttribute('title', 'primos');
  });

  it('opens the photos of a folder in another tab', async () => {
    const data = structuredClone(panel);
    data.folders.push('Familia/Vacía');
    const answer = (url: string) => {
      if (url.endsWith('/view/paths')) {
        return ['Familia/Viajes/Roma', 'Personal/Boda'];
      }
      return url.endsWith('/table/status') ? { running: false } : structuredClone(data);
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => Promise.resolve(Response.json(answer(url)))),
    );

    const screen = await render(PermissionsEditor, { text: getFolderPermissionsText('es') });
    await screen.getByRole('button', { name: 'Desplegar Familia' }).click();

    const viajes = screen.getByRole('link', { name: 'Viajes', exact: true });
    await expect.element(viajes).toHaveAttribute('target', '_blank');
    await expect.element(viajes).toHaveAttribute('href', `/folders?path=${encodeURIComponent('Familia/Viajes/Roma')}`);
    await expect.element(screen.getByText('Vacía', { exact: true })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Vacía' }).elements()).toHaveLength(0);

    await screen.getByPlaceholder('Buscar carpeta').fill('boda');
    await expect.element(screen.getByRole('link', { name: 'Personal/Boda' })).toBeVisible();
  });
});
