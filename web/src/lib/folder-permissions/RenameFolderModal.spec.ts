import RenameFolderModal from '#lib/folder-permissions/RenameFolderModal.svelte';
import { render } from 'vitest-browser-svelte';

const answer = (body: unknown, status = 200) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body, { status }));

describe('RenameFolderModal', () => {
  afterEach(() => vi.restoreAllMocks());

  it('renames the folder of the album', async () => {
    const fetch = answer({ folder: 'Familia/1995 Boda', photos: 3 });
    const onClose = vi.fn();
    const screen = await render(RenameFolderModal, { path: 'Familia/1994 Boda', onClose });
    const submit = screen.getByRole('button', { name: 'Rename', exact: true });
    await expect.element(submit).toBeDisabled();
    expect(screen.getByRole('radio').elements()).toHaveLength(0);

    await screen.getByLabelText('New name').fill('1995 Boda');
    await submit.click();

    await vi.waitFor(() =>
      expect(onClose).toHaveBeenCalledWith({ from: 'Familia/1994 Boda', to: 'Familia/1995 Boda' }),
    );
    expect(fetch.mock.calls[0][0]).toContain('/admin/folder-permissions/rename-folder');
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({
      folder: 'Familia/1994 Boda',
      name: '1995 Boda',
    });
  });

  it('renames a folder above, which has no album, but not the shared folder', async () => {
    const fetch = answer({ folder: 'Familia/ZZ Volcados', photos: 3 });
    const onClose = vi.fn();
    const screen = await render(RenameFolderModal, { path: 'Familia/0 Volcados/DVD 17', onClose });
    await expect.element(screen.getByRole('radio', { name: 'Familia/0 Volcados/DVD 17' })).toBeChecked();
    expect(screen.getByRole('radio').elements()).toHaveLength(2);

    await screen.getByRole('radio', { name: 'Familia/0 Volcados', exact: true }).click();
    await expect.element(screen.getByLabelText('New name')).toHaveValue('0 Volcados');
    await screen.getByLabelText('New name').fill('ZZ Volcados');
    await screen.getByRole('button', { name: 'Rename', exact: true }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).folder).toBe('Familia/0 Volcados');
  });

  it('stays open when the folder could not be renamed', async () => {
    answer({ message: 'rename_folder_exists' }, 400);
    const onClose = vi.fn();
    const screen = await render(RenameFolderModal, { path: 'Familia/Boda', onClose });
    await screen.getByLabelText('New name').fill('Playa');
    const submit = screen.getByRole('button', { name: 'Rename', exact: true });
    await submit.click();
    await expect.element(submit).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
