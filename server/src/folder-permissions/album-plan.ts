import { posix } from 'node:path';

export type FolderAssets = { directory: string; assetIds: string[] };
export type ExistingAlbum = {
  id: string;
  name: string;
  assetIds: Set<string>;
  viewerIds: Set<string>;
  /** Whether Immich shows any photo in it. Those in the trash stay in their album, but are not shown */
  hasPhotos: boolean;
};

export type AlbumAction =
  | { type: 'create-album'; name: string; assetIds: string[]; viewerIds: string[]; coverId?: string }
  | { type: 'add-album-assets'; albumId: string; assetIds: string[]; coverId?: string }
  | { type: 'add-album-viewer'; albumId: string; userId: string }
  | { type: 'remove-album-viewer'; albumId: string; userId: string };

export const getAlbumName = (root: string, directory: string): string | null => {
  const relative = posix.relative(posix.normalize(root), posix.normalize(directory));
  if (relative === '' || relative.startsWith('..') || posix.isAbsolute(relative)) {
    return null;
  }
  return relative;
};

export const planAlbums = (
  root: string,
  folders: FolderAssets[],
  albums: ExistingAlbum[],
  viewerIds: string[],
  covers: Set<string> = new Set(),
): AlbumAction[] => {
  const actions: AlbumAction[] = [];
  const albumsByName = new Map(albums.map((album) => [album.name, album]));
  const viewers = new Set(viewerIds);
  const filled = new Set<string>();

  for (const folder of folders) {
    const name = getAlbumName(root, folder.directory);
    if (!name || folder.assetIds.length === 0) {
      continue;
    }

    const coverId = folder.assetIds.find((id) => covers.has(id));
    const album = albumsByName.get(name);
    if (!album) {
      actions.push({
        type: 'create-album',
        name,
        assetIds: folder.assetIds,
        viewerIds: [...viewers].sort(),
        ...(coverId && { coverId }),
      });
      continue;
    }

    filled.add(album.id);
    const missing = folder.assetIds.filter((id) => !album.assetIds.has(id));
    if (missing.length > 0) {
      const isEmpty = album.assetIds.size === 0;
      actions.push({
        type: 'add-album-assets',
        albumId: album.id,
        assetIds: missing,
        ...(isEmpty && coverId && { coverId }),
      });
    }

    for (const userId of [...viewers].sort()) {
      if (!album.viewerIds.has(userId)) {
        actions.push({ type: 'add-album-viewer', albumId: album.id, userId });
      }
    }
  }

  for (const album of albums) {
    for (const userId of [...album.viewerIds].sort()) {
      if (!viewers.has(userId) || (!album.hasPhotos && !filled.has(album.id))) {
        actions.push({ type: 'remove-album-viewer', albumId: album.id, userId });
      }
    }
  }

  return actions;
};
