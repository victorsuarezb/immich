import { getOpenDeletedPhoto, getViewWithoutPhoto, leaveDeletedPhoto } from '#lib/folder-permissions/deleted-photos.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { MockRouter } from '#test/unit/mocks/router.ts';
import { page } from '$app/state';

describe('deleted photos', () => {
  it.each([
    ['/photos/a', '/photos'],
    ['/search/photos/a?query=%7B%7D', '/search?query=%7B%7D'],
    ['/folders/photos/a?path=Familia%2FBoda', '/folders?path=Familia%2FBoda'],
    ['/albums/b/photos/a', '/albums/b'],
    ['/people/b/photos/a', '/people/b'],
  ])('knows the view of %s', (path, expected) => {
    expect(getViewWithoutPhoto(new URL(path, 'http://localhost'))).toBe(expected);
  });

  it('goes back to the view only from photos deleted while the page was open', () => {
    const router = new MockRouter();
    router.setup();
    const url = new URL('http://localhost/photos/gone');
    const error = new Error('400');
    const leave = (id?: string) => () => leaveDeletedPhoto(error, url, id);

    expect(leave('gone')).toThrow(error);
    eventManager.emit('AssetsDelete', ['gone']);
    expect(leave('gone')).toThrow(expect.objectContaining({ status: 307, location: '/photos' }));
    expect(router.history.map(({ pathname }) => pathname)).toEqual(['/photos']);
    expect(leave('other')).toThrow(error);
    expect(leave()).toThrow(error);
    router.teardown();
  });

  it('keeps the deleted photo of a folder that is still open, not the own ones', () => {
    const user = factory.user();
    authManager.setUser(user);
    authManager.setPreferences(factory.preferences());
    const inFolder = factory.asset({ ownerId: 'unit' });
    const own = factory.asset({ ownerId: user.id });
    const open = vi.spyOn(page, 'data', 'get').mockReturnValue({ asset: inFolder });

    expect(getOpenDeletedPhoto(inFolder.id)).toBeUndefined();
    eventManager.emit('AssetsDelete', [inFolder.id, own.id]);
    expect(getOpenDeletedPhoto(inFolder.id)).toEqual(inFolder);
    expect(getOpenDeletedPhoto('other')).toBeUndefined();
    // Restored and opened again
    open.mockReturnValue({ asset: { ...inFolder } });
    expect(getOpenDeletedPhoto(inFolder.id)).toBeUndefined();
    open.mockReturnValue({ asset: own });
    eventManager.emit('AssetsDelete', [own.id]);
    expect(getOpenDeletedPhoto(own.id)).toBeUndefined();
  });
});
