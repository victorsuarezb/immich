import FolderPermissionsCanEdit from '#lib/managers/__test__/FolderPermissionsCanEdit.svelte';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { ACT_AS_HEADER, folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { resourceManager } from '#lib/managers/resource-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { render } from 'vitest-browser-svelte';

describe('folderPermissionsManager', () => {
  const unitId = 'unit-account-id';

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: [unitId] }))),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads editing rights while rendering a component', async () => {
    const user = factory.user();
    authManager.setUser(user);
    authManager.setPreferences(factory.preferences());

    const screen = await render(FolderPermissionsCanEdit, { ownerId: unitId });

    await expect.element(screen.getByTestId('can-edit')).toHaveTextContent('yes');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(folderPermissionsManager.canEdit(user.id)).toBe(true);
    expect(folderPermissionsManager.canEdit('someone-else')).toBe(false);
  });

  it('follows the rights that change while the page is open', async () => {
    authManager.setUser(factory.user());
    folderPermissionsManager.canEdit(unitId);
    await vi.waitFor(() => expect(folderPermissionsManager.canEdit(unitId)).toBe(true));
    expect(folderPermissionsManager.canEdit('new-unit')).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: ['new-unit'] }))),
    );
    resourceManager.handleEvent({ changed: ['/folder-permissions/me'], deleted: [] });

    await vi.waitFor(() => expect(folderPermissionsManager.canEdit('new-unit')).toBe(true), { timeout: 3000 });
    expect(folderPermissionsManager.canEdit(unitId)).toBe(false);
  });

  it('asks again when the rights could not be loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn(() => Promise.resolve(Response.json({ editableOwnerIds: [unitId] })))
        .mockResolvedValueOnce(new Response(undefined, { status: 503 })),
    );
    authManager.setUser(factory.user());

    folderPermissionsManager.canEdit(unitId);
    await vi.waitFor(() => expect(folderPermissionsManager.canEdit(unitId)).toBe(true), { timeout: 4000 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('shows archive folders in the folder view starting at the archive', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: [], archiveRoot: '/mnt/nas' }))),
    );
    authManager.setUser(factory.user());

    folderPermissionsManager.toFolderViewPath('/mnt/nas/Familia');
    await vi.waitFor(() =>
      expect(folderPermissionsManager.toFolderViewPath('/mnt/nas/Familia/Bodas')).toBe('Familia/Bodas'),
    );
    expect(folderPermissionsManager.toFolderViewPath('/data/library/user/2026')).toBe('/data/library/user/2026');
  });

  it('groups changes by folder owner', () => {
    const user = factory.user();
    authManager.setUser(user);
    folderPermissionsManager.remember([
      { id: 'a', ownerId: unitId },
      { id: 'b', ownerId: user.id },
    ]);

    const groups = folderPermissionsManager.groupByOwner(['a', 'b']);
    expect(groups.get(unitId)).toEqual(['a']);
    expect(groups.get(undefined)).toEqual(['b']);
    expect(folderPermissionsManager.getRequestOptions(unitId)).toEqual({ headers: { [ACT_AS_HEADER]: unitId } });
    expect(folderPermissionsManager.getRequestOptions()).toBeUndefined();
    expect(folderPermissionsManager.getRequestOptionsForAsset('a')).toEqual({ headers: { [ACT_AS_HEADER]: unitId } });
    expect(folderPermissionsManager.getRequestOptionsForAsset('b')).toBeUndefined();
    expect(folderPermissionsManager.getRequestOptionsForAsset('unknown')).toBeUndefined();
  });

  it('leaves merging people to the administrator when the server says so', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: [], canMergePeople: false }))),
    );
    const user = factory.user({ isAdmin: false });
    authManager.setUser(user);

    folderPermissionsManager.canMergePeople();
    await vi.waitFor(() => expect(folderPermissionsManager.canMergePeople()).toBe(false));

    authManager.setUser({ ...user, isAdmin: true });
    expect(folderPermissionsManager.canMergePeople()).toBe(true);
  });

  it('offers adding photos only to editors of a shared folder', async () => {
    const editor = factory.user({ isAdmin: false });
    authManager.setUser(editor);
    folderPermissionsManager.canContribute();
    await vi.waitFor(() => expect(folderPermissionsManager.canContribute()).toBe(true));

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: [] }))),
    );
    authManager.setUser(factory.user({ isAdmin: false }));
    folderPermissionsManager.canContribute();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(folderPermissionsManager.canContribute()).toBe(false);
  });

  it('lets only editors rename people of shared folders', () => {
    const user = factory.user({ isAdmin: false });
    authManager.setUser(user);

    expect(folderPermissionsManager.canRenamePerson({ sharedBy: [] })).toBe(true);
    expect(folderPermissionsManager.canRenamePerson({ sharedBy: [{ role: 'read' }] })).toBe(false);
    expect(folderPermissionsManager.canRenamePerson({ sharedBy: [{ role: 'read' }, { role: 'write' }] })).toBe(true);

    authManager.setUser({ ...user, isAdmin: true });
    expect(folderPermissionsManager.canRenamePerson({ sharedBy: [{ role: 'read' }] })).toBe(true);
  });
});
