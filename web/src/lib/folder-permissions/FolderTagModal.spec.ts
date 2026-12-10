import { render } from 'vitest-browser-svelte';
import FolderTagModal from './FolderTagModal.svelte';

const photos = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];

describe('FolderTagModal', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn((url: string) => {
      if (url.includes('/partners')) {
        return Promise.resolve(Response.json([{ id: 'unit', name: 'Familia' }]));
      }
      if (url.endsWith('/api/tags')) {
        return Promise.resolve(Response.json([]));
      }
      if (url.endsWith('/folder-permissions/tags')) {
        return Promise.resolve(
          Response.json([
            { id: 't1', value: 'Navidad', name: 'Navidad' },
            { id: 't2', value: 'Playa', name: 'Playa' },
          ]),
        );
      }
      if (url.endsWith('/tags/assets/search')) {
        return Promise.resolve(Response.json([{ value: 'Playa', assetIds: [photos[0]] }]));
      }
      return Promise.resolve(Response.json({ tagged: 2, untagged: 1 }));
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds and removes tags by name on photos of shared folders', async () => {
    const onClose = vi.fn();
    const screen = await render(FolderTagModal, { assetIds: photos, onClose });

    await expect.element(screen.getByText('Playa')).toBeVisible();
    await screen.getByTestId('tag-pill-remove-button').first().click();
    await screen.getByRole('combobox').fill('Navi');
    await screen.getByRole('option', { name: 'Navidad' }).click();
    await screen.getByText('tag_add_edit').click();
    await screen.getByRole('button', { name: 'save_tags' }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    const [, init] = fetchMock.mock.calls.find(([, options]) => options?.method === 'PUT')!;
    expect(JSON.parse(init.body)).toEqual({ assetIds: photos, add: ['Navidad'], remove: ['Playa'] });
  });
});
