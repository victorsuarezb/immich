import { getBaseUrl } from '@immich/sdk';

export type ContributionFolders = {
  inbox: string | null;
  folders: { ownerId: string; path: string; albums: string[] }[];
};

export type ContributionTarget = { ownerId?: string; album?: string; newFolder?: string; inbox?: boolean };

const toParams = ({ ownerId, album, newFolder, inbox }: ContributionTarget): Record<string, string> => ({
  ...(ownerId && { ownerId }),
  ...(album && { album }),
  ...(newFolder && { newFolder }),
  ...(inbox && { inbox: 'true' }),
});

const readBody = async <T>(response: Response): Promise<T> => {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? response.statusText);
  }
  return body as T;
};

export const getContributionFolders = async () =>
  readBody<ContributionFolders>(await fetch(`${getBaseUrl()}/folder-permissions/contributions`));

export const uploadContribution = async (target: ContributionTarget, file: File) => {
  const form = new FormData();
  form.append('file', file, file.name);
  const query = new URLSearchParams(toParams(target));
  const response = await fetch(`${getBaseUrl()}/folder-permissions/contributions/files?${query}`, {
    method: 'POST',
    body: form,
  });
  return readBody<{ file: string }>(response);
};

export const finishContribution = async (target: ContributionTarget, files: string[]) =>
  readBody<{ files: number }>(
    await fetch(`${getBaseUrl()}/folder-permissions/contributions/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...toParams(target), ...(target.inbox && { inbox: true }), files }),
    }),
  );
