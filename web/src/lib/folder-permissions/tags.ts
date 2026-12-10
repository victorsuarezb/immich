import { queryClient } from '#lib/queries/client.ts';
import { getPartnersQuery } from '#lib/queries/partner.query.ts';
import { PartnerDirection, getAllTags, getBaseUrl, type TagResponseDto } from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${getBaseUrl()}/folder-permissions/${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? response.statusText);
  }
  return body as T;
};

export const getSearchableTagsQuery = () =>
  queryOptions({
    queryKey: ['folder-permissions', 'tags'],
    queryFn: async ({ signal }) => {
      const own = await getAllTags({ signal });
      const partners = await queryClient.query(getPartnersQuery(PartnerDirection.SharedWith));
      if (partners.length === 0) {
        return own;
      }
      return request<TagResponseDto[]>('tags', { signal }).catch(() => own);
    },
    staleTime: 0,
  });

export const getTagNamesForAssets = (assetIds: string[]) =>
  request<{ value: string; assetIds: string[] }[]>('tags/assets/search', {
    method: 'POST',
    body: JSON.stringify({ assetIds }),
  });

export const updateTagsByName = (
  assetIds: string[],
  { add = [], remove = [] }: { add?: string[]; remove?: string[] },
) =>
  request<{ tagged: number; untagged: number }>('tags/assets', {
    method: 'PUT',
    body: JSON.stringify({ assetIds, add, remove }),
  });
