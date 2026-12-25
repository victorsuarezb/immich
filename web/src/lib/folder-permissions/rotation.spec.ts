import { canRotate, rotateAssets } from '#lib/folder-permissions/rotation.ts';
import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { toastManager } from '@immich/ui';

describe('rotation', () => {
  const success = vi.spyOn(toastManager, 'success').mockImplementation(() => {});
  const warning = vi.spyOn(toastManager, 'warning').mockImplementation(() => {});
  const danger = vi.spyOn(toastManager, 'danger').mockImplementation(() => {});

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is offered for the shared folders that they can edit', () => {
    vi.spyOn(folderPermissionsManager, 'canEdit').mockImplementation((ownerId) => ownerId !== 'viewed');
    expect(canRotate([{ ownerId: 'unit' }], 'me')).toBe(true);
    expect(canRotate([{ ownerId: 'unit' }, { ownerId: 'me' }], 'me')).toBe(true);
    expect(canRotate([{ ownerId: 'unit' }, { ownerId: 'viewed' }], 'me')).toBe(false);
    expect(canRotate([{ ownerId: 'me' }], 'me')).toBe(false);
    expect(canRotate([], 'me')).toBe(false);
  });

  it('says what was rotated and why the rest was not', async () => {
    const skipped = ['format', 'format', 'edited'].map((reason, index) => ({ id: String(index), reason }));
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ running: false, rotated: 2, skipped })));
    vi.stubGlobal('fetch', fetchMock);

    await expect(rotateAssets(['a', 'b'], 270)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/folder-permissions/rotation'),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ assetIds: ['a', 'b'], angle: 270 }) }),
    );
    expect(success).toHaveBeenCalledWith(expect.stringContaining('2'));
    expect(warning).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('(2)'), expect.anything());
  });

  it('mirrors photos', async () => {
    const skipped = [{ id: 'b', reason: 'format' }];
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ running: false, rotated: 1, skipped })));
    vi.stubGlobal('fetch', fetchMock);

    await expect(rotateAssets(['a', 'b'], 'mirror')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ body: JSON.stringify({ assetIds: ['a', 'b'], mirror: true }) }),
    );
    expect(success).toHaveBeenCalledWith(expect.stringContaining('Flipped: 1'));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('TIFF'), expect.anything());
  });

  it('shows the error of the server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ message: 'You cannot edit this folder' }, { status: 403 }))),
    );
    await expect(rotateAssets(['a'], 90)).resolves.toBe(false);
    expect(danger).toHaveBeenCalledWith('You cannot edit this folder');
  });
});
