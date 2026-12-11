import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';
import DuplicatePeople from './DuplicatePeople.svelte';

describe('DuplicatePeople', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists people with the same name and links to merging them', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json([
            {
              name: 'María Suárez Ballesteros',
              people: [
                { id: 'p1', name: 'María Suárez Ballesteros', canMerge: true },
                { id: 'p2', name: 'Maria Suarez Ballesteros', canMerge: false },
              ],
            },
          ]),
        ),
      ),
    );

    const screen = await render(DuplicatePeople, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('Maria Suarez Ballesteros')).toBeVisible();
    await expect.element(screen.getByText('No está entre tus personas')).toBeVisible();
    await expect
      .element(screen.getByRole('link', { name: 'Fusionar' }))
      .toHaveAttribute('href', '/people/p1?action=merge');
  });

  it('says when there are no duplicates', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json([]))),
    );

    const screen = await render(DuplicatePeople, { text: getFolderPermissionsText('es') });

    await expect.element(screen.getByText('No hay personas con el mismo nombre')).toBeVisible();
  });
});
