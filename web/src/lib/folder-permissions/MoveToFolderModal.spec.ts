import { toastManager } from '@immich/ui';
import { render } from 'vitest-browser-svelte';
import MoveToFolderModal from './MoveToFolderModal.svelte';

const photos = ['00000000-0000-4000-8000-000000000001'];

describe('MoveToFolderModal', () => {
  let fetchMock: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;

  beforeEach(() => {
    fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith('/folders')
          ? Response.json({ folders: ['Familia', 'Familia/Bodas', 'Familia/Viajes', 'Vic_and_Girls'] })
          : Response.json({ moved: 1, movedIds: photos, alreadyThere: 0, skipped: 0 }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('moves the photos to the chosen folder, optionally inside a new one', async () => {
    const onClose = vi.fn();
    const screen = await render(MoveToFolderModal, { assetIds: photos, onClose });

    await screen.getByPlaceholder('Search folder').fill('bod');
    await expect.element(screen.getByRole('button', { name: 'Vic_and_Girls' })).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Familia/Bodas' }).click();
    await screen.getByRole('textbox').nth(1).fill('Boda de Ana');
    await expect.element(screen.getByText(/Familia\/Bodas\/Boda de Ana$/)).toBeVisible();
    await screen.getByRole('button', { name: 'Move' }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith({ movedIds: photos }));
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/admin/folder-permissions/move'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ assetIds: photos, folder: 'Familia/Bodas', newFolder: 'Boda de Ana' }),
      }),
    );
  });

  it.each([
    {
      name: 'says that the only photo is already there',
      count: 1,
      result: { moved: 0, alreadyThere: 1, skipped: 1 },
      toasts: { success: [], info: ['Already in that folder'], warning: [] },
    },
    {
      name: 'tells apart the photos that moved, were already there and could not move',
      count: 6,
      result: { moved: 3, alreadyThere: 2, skipped: 3 },
      toasts: {
        success: ['Photos moved: 3'],
        info: ['Already in that folder: 2'],
        warning: [expect.stringMatching(/^1 were not moved/)],
      },
    },
    {
      name: 'does not announce a success when nothing moved',
      count: 1,
      result: { moved: 0, alreadyThere: 0, skipped: 1 },
      toasts: { success: [], info: [], warning: [expect.stringMatching(/^1 were not moved/)] },
    },
  ])('$name', async ({ count, result, toasts }) => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(Response.json(url.endsWith('/folders') ? { folders: ['Familia'] } : { ...result, movedIds: [] })),
    );
    const spies = {
      success: vi.spyOn(toastManager, 'success').mockReturnValue(),
      info: vi.spyOn(toastManager, 'info').mockReturnValue(),
      warning: vi.spyOn(toastManager, 'warning').mockReturnValue(),
    };
    const onClose = vi.fn();
    const assetIds = Array.from({ length: count }, (_, index) => `photo-${index}`);
    const screen = await render(MoveToFolderModal, { assetIds, onClose });

    await screen.getByRole('button', { name: 'Familia' }).click();
    await screen.getByRole('button', { name: 'Move' }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    for (const kind of ['success', 'info', 'warning'] as const) {
      expect(spies[kind].mock.calls.map(([message]) => message)).toEqual(toasts[kind]);
    }
  });

  it('moves a whole folder inside another one, keeping its name', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/folders')
          ? Response.json({ folders: ['Aportaciones', 'Aportaciones/Madre', 'Aportaciones/Madre/Cumple', 'Familia'] })
          : Response.json({ folder: 'Familia/Madre', moved: 200, files: 0 }),
      ),
    );
    const onClose = vi.fn();
    const screen = await render(MoveToFolderModal, { source: 'Aportaciones/Madre', onClose });

    await expect.element(screen.getByRole('button', { name: 'Familia' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Expand Aportaciones' }).elements()).toHaveLength(0);
    await screen.getByRole('button', { name: 'Familia' }).click();
    await screen.getByRole('textbox').nth(1).fill('Cumple de Madre');
    await expect.element(screen.getByText(/Familia\/Cumple de Madre$/)).toBeVisible();
    await screen.getByRole('button', { name: 'Move' }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith({ albumId: undefined }));
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/admin/folder-permissions/move-folder'),
      expect.objectContaining({
        body: JSON.stringify({ source: 'Aportaciones/Madre', folder: 'Familia', name: 'Cumple de Madre' }),
      }),
    );
  });
});
