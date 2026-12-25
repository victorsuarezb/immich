import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';
import ChangesList from './ChangesList.svelte';

const change = (at: string, extra: Record<string, unknown> = {}) => ({
  at,
  email: 'padre@x.com',
  ownerId: 'unit',
  ownerName: 'Carpeta: Familia/Rama paterna',
  method: 'PATCH',
  assetIds: ['a', 'b'],
  fields: ['dateTimeOriginal', 'location'],
  undone: false,
  supersededBy: [],
  ...extra,
});

describe('ChangesList', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        Response.json(
          url.endsWith('/undo') || url.endsWith('/redo')
            ? { restored: 2 }
            : [change('2026-12-10T10:00:00.000Z'), change('2026-12-10T09:00:00.000Z', { undone: true })],
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists changes and undoes one', async () => {
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('fecha, ubicación').first()).toBeVisible();
    await expect.element(screen.getByText('Familia/Rama paterna').first()).toBeVisible();
    await expect.element(screen.getByText('Deshecho')).toBeVisible();

    await screen.getByRole('button', { name: 'Deshacer' }).click();

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/changes/undo'),
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ at: '2026-12-10T10:00:00.000Z' }) }),
      ),
    );
  });

  it('names the person whose featured photo changed', async () => {
    const picture = { method: 'PICTURE', fields: ['picture'], assetIds: [], body: { name: 'Ana Pérez' } };
    fetchMock.mockResolvedValue(Response.json([change('2026-12-10T10:00:00.000Z', picture)]));
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('foto destacada: Ana Pérez')).toBeVisible();
    await expect.element(screen.getByText('Todo el archivo')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  });

  it('says which way the photos were rotated and how many', async () => {
    const body = { angle: 270, assetIds: ['a', 'b', 'c'] };
    const rotation = { method: 'ROTATE', fields: ['rotation'], assetIds: [], body };
    const mirror = { ...rotation, body: { mirror: true, assetIds: ['a', 'b'] } };
    fetchMock.mockResolvedValue(
      Response.json([change('2026-12-10T10:00:00.000Z', rotation), change('2026-12-10T09:00:00.000Z', mirror)]),
    );
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('fotos giradas a la izquierda')).toBeVisible();
    await expect.element(screen.getByText('fotos volteadas (espejo)')).toBeVisible();
    await expect.element(screen.getByRole('cell', { name: '3', exact: true })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' }).first()).toBeVisible();
  });

  it('names the repeated copies that were removed and does not offer to redo it', async () => {
    const body = { items: [{ keepId: 'a', removed: [{ path: '/mnt/nas/Navidades/20161229-WA0002.jpg' }] }] };
    const repeat = { fields: ['repeat'], assetIds: ['a'], body };
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-10T10:00:00.000Z', repeat),
        change('2026-12-10T09:00:00.000Z', { ...repeat, undone: true }),
      ]),
    );
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect
      .element(screen.getByText('copias repetidas quitadas: Navidades/20161229-WA0002.jpg').first())
      .toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Rehacer' })).not.toBeInTheDocument();
  });

  it('undoes at once all the changes of a batch, from the newest', async () => {
    const at = (minute: number) => `2026-12-10T10:0${minute}:00.000Z`;
    const repeat = (minute: number, name: string) =>
      change(at(minute), {
        fields: ['repeat'],
        body: { batch: 'b1', items: [{ keepId: 'a', removed: [{ path: `/mnt/nas/Navidades/${name}` }] }] },
      });
    const move = change(at(3), { fields: ['move'], body: { batch: 'b1', folder: 'Cena', moves: [{ id: 'a' }] } });
    const list = [move, repeat(2, 'b.jpg'), repeat(1, 'a.jpg')];
    fetchMock = vi.fn((url: string) => Promise.resolve(Response.json(url.endsWith('/undo') ? { restored: 1 } : list)));
    vi.stubGlobal('fetch', fetchMock);
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('copias repetidas quitadas: Navidades/b.jpg, Navidades/a.jpg')).toBeVisible();
    await screen.getByRole('button', { name: 'Deshacer' }).click();

    await vi.waitFor(() => {
      const undone = fetchMock.mock.calls.filter(([url]) => (url as string).endsWith('/undo'));
      expect(undone.map(([, init]) => JSON.parse((init as RequestInit).body as string))).toEqual([
        { at: at(3) },
        { at: at(2) },
        { at: at(1) },
      ]);
    });
  });

  it('shows the groups of one deletion together and does not offer to redo it', async () => {
    const deletion = (minute: number, assetIds: string[], extra = {}) =>
      change(`2026-12-10T10:0${minute}:00.000Z`, {
        method: 'DELETE_ASSETS',
        fields: ['deletion'],
        assetIds: [],
        body: { batch: 'b1', assetIds, removed: assetIds.map((id) => ({ path: `/mnt/nas/Cena/${id}.jpg` })) },
        ...extra,
      });
    fetchMock.mockResolvedValue(Response.json([deletion(2, ['c']), deletion(1, ['a', 'b'])]));
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });
    await expect.element(screen.getByText('fotos borradas: Cena/c.jpg, Cena/a.jpg, Cena/b.jpg')).toBeVisible();
    await expect.element(screen.getByRole('cell', { name: '3', exact: true })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' })).toBeVisible();

    fetchMock.mockResolvedValue(Response.json([deletion(1, ['a'], { undone: true })]));
    const undone = await render(ChangesList, { text: getFolderPermissionsText('es') });
    await expect.element(undone.getByText('Deshecho')).toBeVisible();
    await expect.element(undone.getByRole('button', { name: 'Rehacer' })).not.toBeInTheDocument();
  });

  it('shows the photos replaced together as a single change', async () => {
    const replacement = (minute: number, name: string) =>
      change(`2026-12-25T10:0${minute}:00.000Z`, {
        method: 'REPLACE',
        fields: ['replacement'],
        assetIds: [name],
        body: { batch: 'b2', assetIds: [name], items: [{ path: `/mnt/nas/Cena/${name}.JPG`, removed: [] }] },
      });
    fetchMock.mockResolvedValue(Response.json([replacement(2, 'Scan_2'), replacement(1, 'Scan_1')]));
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });
    const names = 'fotos sustituidas por otras mejores: Cena/Scan_2.JPG, Cena/Scan_1.JPG';
    await expect.element(screen.getByText(names)).toBeVisible();
    await expect.element(screen.getByRole('cell', { name: '2', exact: true })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' })).toHaveLength(1);
  });

  it('shows the old and the new name of renamed photos', async () => {
    const renames = [{ id: 'a', from: 'Scan_1.JPG', to: 'CAM_1.jpg', fileName: 'Scan_1.JPG' }];
    const renamed = change('2026-12-25T10:00:00.000Z', {
      method: 'RENAME',
      fields: ['rename'],
      assetIds: [],
      body: { renames, assetIds: ['a'] },
    });
    fetchMock.mockResolvedValue(Response.json([renamed]));
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });
    await expect.element(screen.getByText('nombre cambiado: Scan_1.JPG → CAM_1.jpg')).toBeVisible();
    await expect.element(screen.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  });

  it('redoes an undone change', async () => {
    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await screen.getByRole('button', { name: 'Rehacer' }).click();

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/changes/redo'),
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ at: '2026-12-10T09:00:00.000Z' }) }),
      ),
    );
  });

  it('describes face and name changes', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-11T10:00:00.000Z', { method: 'PUT', fields: ['faces'], assetIds: ['a'] }),
        change('2026-12-11T10:01:00.000Z', { method: 'DELETE', fields: ['faces'], assetIds: ['a'] }),
        change('2026-12-11T10:02:00.000Z', { method: 'POST', fields: ['faces'], assetIds: ['a'] }),
        change('2026-12-11T10:03:00.000Z', { method: 'REDO', fields: [], redoOf: '2026-12-11T10:01:00.000Z' }),
        change('2026-12-11T09:00:00.000Z', {
          fields: ['name'],
          assetIds: [],
          body: { name: 'María Suárez Ballesteros', birthDate: null },
        }),
      ]),
    );

    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('cara asignada a otra persona')).toBeVisible();
    await expect.element(screen.getByText('cara quitada')).toBeVisible();
    await expect.element(screen.getByText('cara marcada a mano')).toBeVisible();
    await expect.element(screen.getByText(/^Rehace un cambio/)).toBeVisible();
    await expect.element(screen.getByText('nombre de persona: María Suárez Ballesteros')).toBeVisible();
    await expect.element(screen.getByText('Todo el archivo')).toBeVisible();
  });

  it('describes photos added by the family', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-11T12:00:00.000Z', {
          method: 'CONTRIBUTE',
          fields: ['contribution'],
          assetIds: [],
          body: { folder: 'Familia/Aportaciones/Jose Suarez', files: ['a.jpg', 'b.jpg', 'c.jpg'] },
        }),
      ]),
    );

    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('fotos aportadas: Familia/Aportaciones/Jose Suarez')).toBeVisible();
    await expect.element(screen.getByText('3', { exact: true })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  });

  it('describes photos copied from the phone', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-24T21:00:00.000Z', {
          method: 'PHONE_COPY',
          fields: ['copy'],
          assetIds: [],
          body: {
            folder: 'Familia/Navidades 2026',
            copies: [
              { id: 'a', files: ['Familia/Navidades 2026/IMG_1.HEIC'] },
              { id: 'b', files: ['Familia/Navidades 2026/IMG_2.HEIC'] },
            ],
          },
        }),
      ]),
    );

    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('fotos del móvil copiadas a: Familia/Navidades 2026')).toBeVisible();
    await expect.element(screen.getByText('2', { exact: true })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  });

  it('describes photos moved to another folder', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-11T19:00:00.000Z', {
          method: 'MOVE',
          fields: ['move'],
          assetIds: [],
          body: {
            folder: 'Familia/Bodas',
            moves: [
              { id: 'a', from: 'Aportaciones/Madre/a.jpg', to: 'Familia/Bodas/a.jpg' },
              { id: 'b', from: 'Aportaciones/Madre/b.jpg', to: 'Familia/Bodas/b.jpg' },
            ],
          },
        }),
      ]),
    );

    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('fotos movidas a: Familia/Bodas')).toBeVisible();
    await expect.element(screen.getByText('2', { exact: true })).toBeVisible();
  });

  it('describes a moved folder', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-11T19:00:00.000Z', {
          method: 'MOVE',
          fields: ['move'],
          assetIds: [],
          body: { source: 'Aportaciones/Madre', folder: 'Familia/Cumple', moves: [], files: ['notas.txt'] },
        }),
      ]),
    );

    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('carpeta movida: Aportaciones/Madre a Familia/Cumple')).toBeVisible();
  });

  it('shows the old and the new name of a renamed folder', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-11T11:00:00.000Z', {
          method: 'RENAME_FOLDER',
          fields: ['folder-rename'],
          assetIds: [],
          body: { folderRename: { from: 'Familia/1994 Boda', to: 'Familia/1995 Boda' }, photos: 12 },
        }),
      ]),
    );

    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('carpeta renombrada: Familia/1994 Boda → Familia/1995 Boda')).toBeVisible();
    await expect.element(screen.getByRole('cell', { name: '12', exact: true })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  });

  it('shows merges as changes that cannot be undone', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        change('2026-12-11T11:00:00.000Z', {
          method: 'MERGE',
          fields: ['merge'],
          assetIds: [],
          body: { into: 'Ana Pérez', merged: ['Ana Perez', ''] },
        }),
      ]),
    );

    const screen = await render(ChangesList, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('fusión de personas: Ana Perez, — → Ana Pérez')).toBeVisible();
    await expect.element(screen.getByText('No se puede deshacer')).toBeVisible();
    expect(screen.container.querySelector('button')).toBeNull();
  });
});
