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
