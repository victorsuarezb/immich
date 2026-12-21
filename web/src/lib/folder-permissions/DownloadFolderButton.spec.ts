import DownloadPartsModal from '#lib/folder-permissions/DownloadPartsModal.svelte';
import DownloadFolderButtonTest from '#lib/folder-permissions/__test__/DownloadFolderButtonTest.svelte';
import { downloadPart } from '#lib/folder-permissions/download.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { render } from 'vitest-browser-svelte';

const me = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: [], archiveRoot: '/mnt/nas' }))),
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
    me();
    const screen = await render(DownloadFolderButtonTest, { path: 'Familia/Navidad 1980' });

    await expect.element(screen.getByRole('button', { name: 'Download this folder' })).toBeVisible();
  });

  it('offers to download everything at the top of the folders', async () => {
    me();
    const screen = await render(DownloadFolderButtonTest, { path: '' });

    await expect.element(screen.getByRole('button', { name: 'Download everything' })).toBeVisible();
  });

  it('hides the button outside the archive', async () => {
    me();
    const screen = await render(DownloadFolderButtonTest, { path: '/data/library/user/2026' });

    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.container.querySelector('button')).toBeNull();
  });
});

describe('downloadPart', () => {
  const download = {
    name: 'Familia',
    totalSize: 30,
    archives: [
      { size: 10, count: 1, key: 'key-1' },
      { size: 20, count: 2, key: 'key-2' },
    ],
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const clickedLinks = () => {
    const links: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      links.push(this);
    });
    return links;
  };

  it('downloads a part with a plain link, so the browser does not block it', () => {
    const links = clickedLinks();

    downloadPart(download, 1, 'of');

    expect(links).toHaveLength(1);
    expect(links[0].href).toMatch(/\/folder-permissions\/download\/archive\/key-2\?name=Familia\+%282\+of\+2%29$/);
    expect(links[0].download).toBe('Familia (2 of 2).zip');
  });

  it('names a single archive after the folder', () => {
    const links = clickedLinks();

    downloadPart({ ...download, archives: [download.archives[0]] }, 0, 'of');

    expect(links[0].download).toBe('Familia.zip');
  });
});

describe('DownloadPartsModal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers a button for each part', async () => {
    const links: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      links.push(this);
    });
    const screen = await render(DownloadPartsModal, {
      download: {
        name: 'Familia',
        totalSize: 30,
        archives: [
          { size: 10, count: 1, key: 'key-1' },
          { size: 20, count: 2, key: 'key-2' },
        ],
      },
      onClose: vi.fn(),
    });

    await screen.getByRole('button', { name: 'Download Familia (2 of 2)' }).click();

    expect(links.map(({ download }) => download)).toEqual(['Familia (2 of 2).zip']);
  });
});
