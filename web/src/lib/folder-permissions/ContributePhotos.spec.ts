import ContributePhotos from '#lib/folder-permissions/ContributePhotos.svelte';
import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';

describe('ContributePhotos', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/folder-permissions/contributions')) {
        return Promise.resolve(
          Response.json({
            folderName: 'Jose Suarez',
            folders: [
              { ownerId: 'unit-a', path: 'Familia', albums: [] },
              { ownerId: 'unit-b', path: 'Familia Suarez', albums: ['Familia Suarez/Bodas'] },
            ],
          }),
        );
      }
      if (url.includes('/contributions/files')) {
        const file = (init?.body as FormData).get('file') as File;
        return Promise.resolve(
          file.name === 'mala.jpg'
            ? Response.json({ message: 'Disk full' }, { status: 400 })
            : Response.json({ file: file.name }),
        );
      }
      return Promise.resolve(Response.json({ files: 1 }));
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uploads the chosen photos to the chosen folder and records them', async () => {
    const screen = await render(ContributePhotos, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('Se guardarán en: Familia/Aportaciones/Jose Suarez')).toBeVisible();
    await screen.getByRole('combobox').first().selectOptions('Familia Suarez');
    await expect.element(screen.getByText('Se guardarán en: Familia Suarez/Aportaciones/Jose Suarez')).toBeVisible();

    await screen
      .getByTestId('contribute-input')
      .upload([
        new File(['a'], 'boda.jpg', { type: 'image/jpeg' }),
        new File(['b'], 'mala.jpg', { type: 'image/jpeg' }),
      ]);
    await screen.getByRole('button', { name: 'Subir (2)' }).click();

    await expect.element(screen.getByText('No se pudo subir: Disk full')).toBeVisible();
    await expect.element(screen.getByText('Subida', { exact: true })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/contributions/files?ownerId=unit-b'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/contributions/finish'),
      expect.objectContaining({ body: JSON.stringify({ ownerId: 'unit-b', files: ['boda.jpg'] }) }),
    );
  });

  it('saves straight into the album it was opened from', async () => {
    const screen = await render(ContributePhotos, {
      text: getFolderPermissionsText('es'),
      initialOwnerId: 'unit-b',
      initialAlbum: 'Familia Suarez/Bodas',
    });

    await expect.element(screen.getByText('Se guardarán en: Familia Suarez/Bodas')).toBeVisible();
    await screen.getByTestId('contribute-input').upload(new File(['a'], 'boda.jpg', { type: 'image/jpeg' }));
    await screen.getByRole('button', { name: 'Subir (1)' }).click();

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/contributions/finish'),
        expect.objectContaining({
          body: JSON.stringify({ ownerId: 'unit-b', files: ['boda.jpg'], album: 'Familia Suarez/Bodas' }),
        }),
      ),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('album=Familia+Suarez%2FBodas'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('explains when the user cannot add photos anywhere', async () => {
    fetchMock.mockResolvedValue(Response.json({ folderName: 'Madre', folders: [] }));

    const screen = await render(ContributePhotos, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText(/No puedes aportar fotos/)).toBeVisible();
  });
});
