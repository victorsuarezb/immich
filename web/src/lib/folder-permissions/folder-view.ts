import type { TreeNode } from '#lib/utils/tree-utils.ts';
import { getBaseUrl, type AssetResponseDto } from '@immich/sdk';

const get = async <T>(path: string, signal?: AbortSignal): Promise<T> => {
  const response = await fetch(`${getBaseUrl()}/folder-permissions/view/${path}`, { signal });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? response.statusText);
  }
  return body as T;
};

export const getFolderViewPaths = (signal?: AbortSignal) => get<string[]>('paths', signal);

export const getFolderViewAssets = (path: string, signal?: AbortSignal) =>
  get<AssetResponseDto[]>(`assets?${new URLSearchParams({ path })}`, signal);

/**
The folder to open to see the photos of `path`, or null if there are none. The folder view joins a folder without
photos of its own to its only subfolder, and would open the folder above instead.
*/
export const getFolderViewTarget = (photoTree: TreeNode, path: string) => {
  let node: TreeNode | undefined = photoTree;
  for (const part of path.split('/')) {
    node = node.get(part);
    if (!node) {
      return null;
    }
  }
  while (!node.hasAssets && node.size === 1) {
    [node] = node.values();
  }
  return node.path;
};
