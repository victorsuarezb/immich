import { getFolderViewAssets, getFolderViewPaths } from '#lib/folder-permissions/folder-view.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { TreeNode } from '#lib/utils/tree-utils.ts';
import { queryOptions } from '@tanstack/svelte-query';

const toTree = (paths: string[]) => {
  const tree = TreeNode.fromPaths(paths);
  tree.collapse();
  return tree;
};

export const getUniqueOriginalPathsQuery = () =>
  queryOptions({
    queryKey: QueryKeys.folderPaths(),
    queryFn: ({ signal }) => getFolderViewPaths(signal),
  });

export const getFolderTreeQuery = () =>
  queryOptions({
    ...getUniqueOriginalPathsQuery(),
    select: toTree,
  });

export const getAssetsByOriginalPathQuery = (path: string) =>
  queryOptions({
    queryKey: QueryKeys.folderAssets({ path }),
    queryFn: ({ signal }) => getFolderViewAssets(path, signal),
  });
