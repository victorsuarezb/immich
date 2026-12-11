import { render } from 'vitest-browser-svelte';
import MoveToFolderModal from './MoveToFolderModal.svelte';

const photos = ['00000000-0000-4000-8000-000000000001'];

describe('MoveToFolderModal', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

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

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/admin/folder-permissions/move'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ assetIds: photos, folder: 'Familia/Bodas', newFolder: 'Boda de Ana' }),
      }),
    );
  });
});
