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
          : Response.json({ moved: 1, skipped: 0 }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('moves the photos to the chosen folder, optionally inside a new one', async () => {
    const onClose = vi.fn();
    const screen = await render(MoveToFolderModal, { assetIds: photos, onClose });

    await screen.getByPlaceholder('Search folder').fill('bod');
    await expect.element(screen.getByRole('option', { name: 'Vic_and_Girls' })).not.toBeInTheDocument();
    await screen.getByRole('option', { name: 'Familia/Bodas' }).click();
    await screen.getByRole('textbox').nth(1).fill('Boda de Ana');
    await expect.element(screen.getByText(/Familia\/Bodas\/Boda de Ana$/)).toBeVisible();
    await screen.getByRole('button', { name: 'Move' }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith({}));
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/admin/folder-permissions/move'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ assetIds: photos, folder: 'Familia/Bodas', newFolder: 'Boda de Ana' }),
      }),
    );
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

    await expect.element(screen.getByRole('option', { name: 'Familia' })).toBeVisible();
    expect(
      screen
        .getByRole('option')
        .elements()
        .map((element) => element.textContent?.trim()),
    ).toEqual(['Aportaciones', 'Familia']);
    await screen.getByRole('option', { name: 'Familia' }).click();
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
