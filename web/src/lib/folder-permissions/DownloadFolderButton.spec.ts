import DownloadFolderButtonTest from '#lib/folder-permissions/__test__/DownloadFolderButtonTest.svelte';
import { startFolderDownload } from '#lib/folder-permissions/download.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { downloadManager } from '#lib/managers/download-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { render } from 'vitest-browser-svelte';

const me = (archiveRoot: string | null) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: [], archiveRoot }))),
  );

describe('DownloadFolderButton', () => {
  beforeEach(() => {
    authManager.setUser(factory.user({ isAdmin: false }));
    authManager.setPreferences(factory.preferences());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers to download a folder of the archive', async () => {
    me('/mnt/nas');
    const screen = await render(DownloadFolderButtonTest, { path: 'Familia/Navidad 1980' });

    await expect.element(screen.getByRole('button', { name: 'Download this folder' })).toBeVisible();
  });

  it('offers to download everything at the top of the folders', async () => {
    me('/mnt/nas');
    const screen = await render(DownloadFolderButtonTest, { path: '' });

    await expect.element(screen.getByRole('button', { name: 'Download everything' })).toBeVisible();
  });

  it('hides the button outside the archive', async () => {
    me('/mnt/nas');
    const screen = await render(DownloadFolderButtonTest, { path: '/data/library/user/2026' });

    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.container.querySelector('button')).toBeNull();
  });
});

describe('startFolderDownload', () => {
  afterEach(() => {
    downloadManager.clearAll();
  });

  it('lists each part in the download panel when there are several', () => {
    startFolderDownload(
      {
        name: 'Familia',
        totalSize: 30,
        archives: [
          { size: 10, assetIds: ['a'] },
          { size: 20, assetIds: ['b', 'c'] },
        ],
      },
      'of',
    );

    expect([...downloadManager.assets.entries()]).toEqual([
      [
        'Familia (1 of 2)',
        expect.objectContaining({ assetIds: ['a'], archiveName: 'Familia (1 of 2)', total: 10, downloaded: false }),
      ],
      [
        'Familia (2 of 2)',
        expect.objectContaining({ assetIds: ['b', 'c'], archiveName: 'Familia (2 of 2)', total: 20 }),
      ],
    ]);
    expect(downloadManager.assets.get('Familia (1 of 2)')?.url).toMatch(/\/folder-permissions\/download\/archive$/);
  });
});
