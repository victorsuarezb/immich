import { getOpenDeletedPhoto, leaveDeletedPhoto } from '#lib/folder-permissions/deleted-photos.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getAssetInfoFromParam, isSharedLinkRoute } from '#lib/utils/navigation.ts';
import type { LayoutLoad } from './$types';

export const load = (async ({ url, params, route }) => {
  await authenticate(url, { public: isSharedLinkRoute(route.id) });
  const asset =
    getOpenDeletedPhoto(params.assetId) ??
    (await getAssetInfoFromParam(params)?.catch((error) => leaveDeletedPhoto(error, url, params.assetId)));

  return {
    asset,
  };
}) satisfies LayoutLoad;
