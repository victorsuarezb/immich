import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import MetadataWriter from './MetadataWriter.svelte';

const finished = {
  state: 'finished',
  mode: 'nightly',
  startedAt: '2026-12-12T04:00:00.000Z',
  finishedAt: '2026-12-12T04:10:00.000Z',
  checked: 1200,
  written: 35,
  sidecarsRemoved: 4,
  personTagsRemoved: 0,
  failed: 1,
  errors: ['/mnt/nas/Familia/roto.jpg: Not a valid JPEG'],
  running: false,
};

const respond = (routes: Record<string, unknown>) =>
  vi.fn((url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${new URL(url, location.href).pathname.replace(/^\/api/, '')}`;
    const body = routes[key];
    return Promise.resolve(
      body instanceof Response ? body : body === undefined ? new Response(null, { status: 404 }) : Response.json(body),
    );
  });

describe('MetadataWriter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows how the last run went', async () => {
    vi.stubGlobal('fetch', respond({ 'GET /admin/folder-permissions/metadata/status': finished }));

    const screen = await render(MetadataWriter, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('35 fotos escritas')).toBeVisible();
    await expect.element(screen.getByText('4 archivos .xmp quitados')).toBeVisible();
    await expect.element(screen.getByText('1 fotos con error')).toBeVisible();
    await expect.element(screen.getByText('/mnt/nas/Familia/roto.jpg: Not a valid JPEG')).toBeVisible();
  });

  it('previews what would be written without writing', async () => {
    const fetch = respond({
      'GET /admin/folder-permissions/metadata/status': { ...finished, startedAt: undefined, state: 'idle' },
      'GET /admin/folder-permissions/metadata/preview': {
        checked: 10,
        written: 2,
        sidecarsRemoved: 1,
        personTagsRemoved: 1,
        failed: 0,
        busy: false,
        running: false,
        samples: [
          {
            path: '/mnt/nas/Familia/IMG_1.jpg',
            fields: ['description', 'faces'],
            removeSidecar: true,
            personTags: ['People/Ana García López'],
          },
        ],
      },
    });
    vi.stubGlobal('fetch', fetch);

    const screen = await render(MetadataWriter, { text: getFolderPermissionsText('es') });
    await expect.element(screen.getByText('Todavía no se ha escrito nada')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Ver qué cambiaría' }));

    await expect.element(screen.getByText('2 fotos por escribir')).toBeVisible();
    await expect
      .element(screen.getByText(/descripción, caras, quitar su \.xmp, People\/Ana García López/))
      .toBeVisible();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('metadata/run'), expect.anything());
  });

  it('starts writing and follows the progress', async () => {
    let running = false;
    const fetch = vi.fn((url: string) => {
      if (url.endsWith('metadata/run')) {
        running = true;
        return Promise.resolve(Response.json({ started: true }, { status: 202 }));
      }
      return Promise.resolve(Response.json({ ...finished, running }));
    });
    vi.stubGlobal('fetch', fetch);

    const screen = await render(MetadataWriter, { text: getFolderPermissionsText('es'), pollMs: 50 });
    await userEvent.click(screen.getByRole('button', { name: 'Escribir metadatos ahora' }));

    await expect.element(screen.getByText('Escribiendo metadatos…')).toBeVisible();
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('metadata/run'),
      expect.objectContaining({ method: 'POST' }),
    );
    running = false;
    await expect.element(screen.getByText('Escribiendo metadatos…')).not.toBeInTheDocument();
  });

  it('explains why it cannot start', async () => {
    vi.stubGlobal(
      'fetch',
      respond({
        'GET /admin/folder-permissions/metadata/status': finished,
        'POST /admin/folder-permissions/metadata/run': Response.json(
          { message: 'Immich is busy processing photos. Try again when its jobs have finished' },
          { status: 400 },
        ),
      }),
    );

    const screen = await render(MetadataWriter, { text: getFolderPermissionsText('es') });
    await userEvent.click(screen.getByRole('button', { name: 'Escribir metadatos ahora' }));

    await expect.element(screen.getByText(/Immich is busy processing photos/)).toBeVisible();
  });
});
