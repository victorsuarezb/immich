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
          url.endsWith('/undo')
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
});
