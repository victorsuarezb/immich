import ContributePhotos from '#lib/folder-permissions/ContributePhotos.svelte';
import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';

const folders = {
  inbox: 'Aportaciones/Jose Suarez',
  folders: [
    { ownerId: 'unit-a', path: 'Familia', albums: ['Familia'] },
    { ownerId: 'unit-b', path: 'Familia Suarez', albums: ['Familia Suarez/Bodas'] },
  ],
};

const photo = (name: string) => new File(['a'], name, { type: 'image/jpeg' });

describe('ContributePhotos', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let answer: unknown;

  beforeEach(() => {
    answer = folders;
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/folder-permissions/contributions')) {
        return Promise.resolve(Response.json(answer));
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

  const finishBody = () =>
    fetchMock.mock.calls.find(([url]) => String(url).includes('/contributions/finish'))?.[1]?.body as string;

  it('uploads the chosen photos to an existing folder and records them', async () => {
    const screen = await render(ContributePhotos, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('Se guardarán en: Familia', { exact: true })).toBeVisible();
    await screen.getByRole('button', { name: 'Desplegar Familia Suarez' }).click();
    await screen.getByRole('button', { name: 'Bodas', exact: true }).click();
    await screen.getByTestId('contribute-input').upload([photo('boda.jpg'), photo('mala.jpg')]);
    await screen.getByRole('button', { name: 'Subir (2)' }).click();

    await expect.element(screen.getByText('No se pudo subir: Disk full')).toBeVisible();
    await expect.element(screen.getByText('Subida', { exact: true })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/contributions/files?ownerId=unit-b&album=Familia+Suarez%2FBodas'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(JSON.parse(finishBody())).toEqual({ ownerId: 'unit-b', album: 'Familia Suarez/Bodas', files: ['boda.jpg'] });
  });

  it('starts on the album it was opened from', async () => {
    const screen = await render(ContributePhotos, {
      text: getFolderPermissionsText('es'),
      initialAlbum: 'Familia Suarez/Bodas',
    });

    await expect.element(screen.getByText('Se guardarán en: Familia Suarez/Bodas')).toBeVisible();
    await expect
      .element(screen.getByRole('button', { name: 'Bodas', exact: true }))
      .toHaveAttribute('aria-pressed', 'true');
  });

  it('creates a new folder inside the chosen one', async () => {
    const screen = await render(ContributePhotos, { text: getFolderPermissionsText('es') });

    await screen.getByLabelText('En una carpeta nueva dentro de una existente').click();
    await screen.getByPlaceholder('Por ejemplo: Navidades 2027').fill('Navidades 2027');
    await expect.element(screen.getByText('Se guardarán en: Familia/Navidades 2027')).toBeVisible();
    await screen.getByTestId('contribute-input').upload(photo('a.jpg'));
    await screen.getByRole('button', { name: 'Subir (1)' }).click();

    await vi.waitFor(() => expect(finishBody()).toBeDefined());
    expect(JSON.parse(finishBody())).toEqual({
      ownerId: 'unit-a',
      album: 'Familia',
      newFolder: 'Navidades 2027',
      files: ['a.jpg'],
    });
  });

  it('lets people who only view leave photos in their contributions', async () => {
    answer = { inbox: 'Aportaciones/Madre', folders: [] };
    const screen = await render(ContributePhotos, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText(/Solo las veréis tú y el administrador/)).toBeVisible();
    await expect.element(screen.getByText('Se guardarán en: Aportaciones/Madre')).toBeVisible();
    await screen.getByTestId('contribute-input').upload(photo('a.jpg'));
    await screen.getByRole('button', { name: 'Subir (1)' }).click();

    await vi.waitFor(() => expect(finishBody()).toBeDefined());
    expect(JSON.parse(finishBody())).toEqual({ inbox: true, files: ['a.jpg'] });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/contributions/files?inbox=true'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('explains when the user cannot add photos', async () => {
    answer = { inbox: null, folders: [] };

    const screen = await render(ContributePhotos, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText(/No puedes aportar fotos/)).toBeVisible();
  });
});
