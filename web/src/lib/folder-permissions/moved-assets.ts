import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { isAlbumOwner } from '#lib/services/album.service.ts';
import type { AlbumResponseDto } from '@immich/sdk';

/** Moved photos leave the folder and its album at once, but stay in the timeline and in the albums of people */
export const handleMovedAssets = async (assetIds: string[], album?: AlbumResponseDto) => {
  if (assetIds.length === 0) {
    return;
  }
  await queryClient.invalidateQueries({ queryKey: QueryKeys.folderView() });
  eventManager.emit('AssetsMove', assetIds);
  if (album && !isAlbumOwner(album) && folderPermissionsManager.canEdit(album.albumUsers[0].user.id)) {
    eventManager.emit('AlbumRemoveAssets', { assetIds, albumIds: [album.id] });
  }
};
