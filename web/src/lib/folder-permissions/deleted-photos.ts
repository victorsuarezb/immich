import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import type { AssetResponseDto } from '@immich/sdk';
import { redirect } from '@sveltejs/kit';
import { goto } from '$app/navigation';
import { page } from '$app/state';

const deletedIds = new Set<string>();
/** The photo that was open when it was deleted. Once it is restored and opened again, it is another object */
let openPhoto: AssetResponseDto | undefined;

eventManager.on({
  AssetsDelete: (assetIds) => {
    for (const id of assetIds) {
      deletedIds.add(id);
    }
    const { asset } = page.data;
    if (asset && assetIds.includes(asset.id)) {
      openPhoto = asset;
    }
  },
});

/** The view that a photo is open in */
export const getViewWithoutPhoto = ({ pathname, search }: URL) =>
  (pathname.replace(/\/photos\/[^/]+\/?$/, '') || '/photos') + search;

/**
Nobody can read a deleted photo of a shared folder, not even the administrator, unlike their own photos in the trash.
Returns the one that is still open when the view is refreshed before the viewer goes on to the next photo.
*/
export const getOpenDeletedPhoto = (assetId?: string): AssetResponseDto | undefined => {
  const open = page.data.asset;
  if (!open || open.id !== assetId || open !== openPhoto) {
    return;
  }
  return authManager.authenticated && open.ownerId === authManager.user.id ? undefined : open;
};

/** Going back to a deleted photo shows the view it was in. Any other photo keeps its error */
export const leaveDeletedPhoto = (error: unknown, url: URL, assetId?: string): never => {
  if (!assetId || !deletedIds.has(assetId)) {
    throw error;
  }
  const view = getViewWithoutPhoto(url);
  // SvelteKit keeps the address of the photo when the back button is redirected, so this replaces it.
  // The redirect ends the navigation to the photo, which no longer counts.
  void goto(view, { replace: true });
  redirect(307, view);
};
