import { downloadManager } from '#lib/managers/download-manager.svelte.ts';
import { downloadUrlPost } from '#lib/utils.ts';
import { getBaseUrl } from '@immich/sdk';

export type FolderDownload = {
  name: string;
  totalSize: number;
  archives: { size: number; assetIds: string[] }[];
};

export const getFolderDownload = async (path: string): Promise<FolderDownload> => {
  const response = await fetch(`${getBaseUrl()}/folder-permissions/download/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? response.statusText);
  }
  return body as FolderDownload;
};

export const startFolderDownload = ({ name, archives }: FolderDownload, partOf: string) => {
  const url = `${getBaseUrl()}/folder-permissions/download/archive`;
  if (archives.length === 1) {
    downloadUrlPost(url, archives[0].assetIds, name);
    return;
  }
  for (const [index, archive] of archives.entries()) {
    const archiveName = `${name} (${index + 1} ${partOf} ${archives.length})`;
    downloadManager.add(archiveName, url, archive.assetIds, archiveName, archive.size);
  }
};
