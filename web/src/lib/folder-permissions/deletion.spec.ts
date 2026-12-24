import { deleteFromFolders, getDeletable } from '#lib/folder-permissions/deletion.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { modalManager, toastManager } from '@immich/ui';

const admin = factory.user({ isAdmin: true });
const inFolder = { id: 'a', ownerId: 'unit' };
const own = { id: 'b', ownerId: admin.id };

describe('deletion', () => {
  const success = vi.spyOn(toastManager, 'success').mockImplementation(() => {});
  const warning = vi.spyOn(toastManager, 'warning').mockImplementation(() => {});
  const danger = vi.spyOn(toastManager, 'danger').mockImplementation(() => {});
  const show = vi.spyOn(modalManager, 'show');
  const emit = vi.spyOn(eventManager, 'emit');

  const answer = (preview: object, result: object = {}) => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url) =>
      Promise.resolve(
        Response.json(
          url.endsWith('/preview')
            ? { count: 1, skipped: 0, raws: [], days: 30, ...preview }
            : { running: false, deletedIds: ['a'], skipped: 0, failed: 0, ...result },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    show.mockResolvedValue(true as never);
    vi.spyOn(folderPermissionsManager, 'canEdit').mockImplementation((ownerId) => ownerId !== 'relative');
    authManager.setUser(admin);
    authManager.setPreferences(factory.preferences());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is offered only to the administrator, and only for the photos of folders', () => {
    const relative = { id: 'c', ownerId: 'relative' };
    expect(getDeletable([inFolder, own, relative])).toEqual([inFolder]);
    authManager.setUser(factory.user({ isAdmin: false }));
    expect(getDeletable([inFolder])).toEqual([]);
  });

  it('asks first, deletes only the photos of folders and takes them out of the view', async () => {
    const fetchMock = answer({ raws: ['a.ARW'] });
    const onDeleted = vi.fn();
    await expect(deleteFromFolders([inFolder, own], onDeleted)).resolves.toBe(true);

    expect(show).toHaveBeenCalledWith(expect.anything(), {
      preview: { count: 1, skipped: 0, raws: ['a.ARW'], days: 30 },
      others: 1,
    });
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(url).toMatch(/\/admin\/folder-permissions\/deletion$/);
    expect(JSON.parse(init!.body as string)).toEqual({ assetIds: ['a'], batch: expect.any(String) });
    expect(onDeleted).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith('AssetsDelete', ['a']);
    expect(success).toHaveBeenCalledWith(expect.stringContaining('1'));
  });

  it('deletes nothing when the answer is no', async () => {
    const fetchMock = answer({});
    show.mockResolvedValue(false as never);
    await expect(deleteFromFolders([inFolder])).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
  });

  it('does not ask when there is nothing to delete', async () => {
    answer({ count: 0, skipped: 1 });
    await expect(deleteFromFolders([inFolder])).resolves.toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledOnce();
  });

  it('says when it goes on, and what failed', async () => {
    answer({}, { running: true, deletedIds: [] });
    await expect(deleteFromFolders([inFolder])).resolves.toBe(true);
    expect(success).toHaveBeenCalledWith(expect.stringContaining('being deleted'), expect.anything());

    answer({}, { deletedIds: [], failed: 1 });
    await expect(deleteFromFolders([inFolder])).resolves.toBe(false);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('1'), expect.anything());
  });

  it('shows the error of the server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ message: 'Turn on the trash' }, { status: 400 }))),
    );
    await expect(deleteFromFolders([inFolder])).resolves.toBe(false);
    expect(danger).toHaveBeenCalledWith('Turn on the trash');
  });
});
