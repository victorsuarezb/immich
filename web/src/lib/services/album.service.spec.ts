import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { getAlbumAssetActions } from '#lib/services/album.service.ts';
import { factory } from '#test/unit/factories.ts';
import { AlbumUserRole, type AlbumResponseDto } from '@immich/sdk';

describe('getAlbumAssetActions', () => {
  const user = factory.user();
  const folder = factory.user();

  const canSetCover = (albumUsers: { user: { id: string }; role: AlbumUserRole }[]) => {
    const album = { id: 'album', albumUsers } as AlbumResponseDto;
    return getAlbumAssetActions(String as never, album, { id: 'asset' }).SetCover.$if?.();
  };

  beforeEach(() => {
    authManager.setUser(user);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers the cover to owners and editors of the album', () => {
    vi.spyOn(folderPermissionsManager, 'canEdit').mockReturnValue(false);
    expect(canSetCover([{ user, role: AlbumUserRole.Owner }])).toBe(true);
    expect(
      canSetCover([
        { user: folder, role: AlbumUserRole.Owner },
        { user, role: AlbumUserRole.Editor },
      ]),
    ).toBe(true);
  });

  it('offers the cover of a folder album only to those who can edit the folder', () => {
    const albumUsers = [
      { user: folder, role: AlbumUserRole.Owner },
      { user, role: AlbumUserRole.Viewer },
    ];
    const canEdit = vi.spyOn(folderPermissionsManager, 'canEdit').mockReturnValue(false);
    expect(canSetCover(albumUsers)).toBe(false);
    canEdit.mockReturnValue(true);
    expect(canSetCover(albumUsers)).toBe(true);
    expect(canEdit).toHaveBeenLastCalledWith(folder.id);
  });
});
