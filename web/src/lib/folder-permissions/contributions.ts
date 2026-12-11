import { getBaseUrl } from '@immich/sdk';

export type ContributionFolders = {
  folderName: string;
  folders: { ownerId: string; path: string; albums: string[] }[];
};

const readBody = async <T>(response: Response): Promise<T> => {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? response.statusText);
  }
  return body as T;
};

export const getContributionFolders = async () =>
  readBody<ContributionFolders>(await fetch(`${getBaseUrl()}/folder-permissions/contributions`));

export const uploadContribution = async (ownerId: string, file: File, album?: string) => {
  const form = new FormData();
  form.append('file', file, file.name);
  const query = new URLSearchParams({ ownerId, ...(album && { album }) });
  const response = await fetch(`${getBaseUrl()}/folder-permissions/contributions/files?${query}`, {
    method: 'POST',
    body: form,
  });
  return readBody<{ file: string }>(response);
};

export const finishContribution = async (ownerId: string, files: string[], album?: string) =>
  readBody<{ files: number }>(
    await fetch(`${getBaseUrl()}/folder-permissions/contributions/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerId, files, ...(album && { album }) }),
    }),
  );
