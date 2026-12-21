import { downloadUrl } from '#lib/utils.ts';
import { getBaseUrl } from '@immich/sdk';

export type FolderDownloadPart = { size: number; count: number; key: string };

export type FolderDownload = {
  name: string;
  totalSize: number;
  archives: FolderDownloadPart[];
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

export const getPartName = ({ name, archives }: FolderDownload, index: number, partOf: string) =>
  archives.length > 1 ? `${name} (${index + 1} ${partOf} ${archives.length})` : name;

export const getArchiveUrl = (key: string, name: string) =>
  `${getBaseUrl()}/folder-permissions/download/archive/${encodeURIComponent(key)}?${new URLSearchParams({ name })}`;

export const downloadPart = (download: FolderDownload, index: number, partOf: string) => {
  const name = getPartName(download, index, partOf);
  downloadUrl(getArchiveUrl(download.archives[index].key, name), `${name}.zip`);
};
