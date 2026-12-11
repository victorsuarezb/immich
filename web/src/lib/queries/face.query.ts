import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { removeById } from '#lib/utils/array-utils.ts';
import { createFace, deleteFace, getFaces, reassignFacesById, type AssetFaceResponseDto } from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

export const getFacesQuery = (assetId: string) =>
  queryOptions({
    queryKey: QueryKeys.faces({ id: assetId }),
    queryFn: ({ signal }) => getFaces({ id: assetId }, { signal }),
    staleTime: 0,
  });

const createFaceAsEditor = (params: Parameters<typeof createFace>[0]) =>
  createFace(params, folderPermissionsManager.getRequestOptionsForAsset(params.assetFaceCreateDto.assetId));

export const createFaceMutation = () =>
  asMutation(createFaceAsEditor, {
    onSuccess: (_, [{ assetFaceCreateDto }]) =>
      queryClient.invalidateQueries({ queryKey: QueryKeys.faces({ id: assetFaceCreateDto.assetId }) }),
  });

export const deleteFaceMutation = () =>
  asMutation(deleteFace, {
    onSuccess: (_, [{ id }]) =>
      queryClient.setQueriesData<AssetFaceResponseDto[]>({ queryKey: QueryKeys.faces() }, removeById(id)),
    meta: { error: { toast: 'error_delete_face' } },
  });

export const reassignFacesByIdMutation = () =>
  asMutation(reassignFacesById, {
    onSuccess: (person, [{ faceDto }]) =>
      queryClient.setQueriesData<AssetFaceResponseDto[]>({ queryKey: QueryKeys.faces() }, (faces) =>
        faces?.map((face) => (face.id === faceDto.id ? { ...face, person } : face)),
      ),
    meta: { error: { toast: 'errors.cant_apply_changes' } },
  });
