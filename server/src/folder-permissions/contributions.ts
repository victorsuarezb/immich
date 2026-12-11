import { posix } from 'node:path';

export const CONTRIBUTIONS_FOLDER = 'Aportaciones';
export const CONTRIBUTE_METHOD = 'CONTRIBUTE';

export type ContributionBody = { folder: string; files: string[] };

const removeAccents = (value: string) => value.normalize('NFD').replaceAll(/\p{Diacritic}/gu, '');

const cleanFolderName = (value: string) =>
  removeAccents(value)
    .replaceAll(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '');

export const toFolderName = (name: string, email: string) =>
  cleanFolderName(name) || cleanFolderName(email.split('@', 1)[0]) || 'Familia';

export const toFileName = (name: string) => {
  const base = posix.basename(name.replaceAll('\\', '/'));
  const clean = base
    .replaceAll(/[/:*?"<>|\p{Cc}]/gu, '_')
    .replace(/^[\s.]+/, '')
    .trim();
  return clean || 'foto';
};

export const getContributionFolder = (unitPath: string, folderName: string) =>
  posix.join(unitPath, CONTRIBUTIONS_FOLDER, folderName);

export const getFreeFileName = (wanted: string, taken: Set<string>) => {
  const lower = new Set([...taken].map((name) => name.toLowerCase()));
  if (!lower.has(wanted.toLowerCase())) {
    return wanted;
  }
  const extension = posix.extname(wanted);
  const stem = wanted.slice(0, wanted.length - extension.length);
  for (let index = 2; ; index++) {
    const candidate = `${stem} (${index})${extension}`;
    if (!lower.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
};

export const isSafeFileName = (name: string) =>
  name.length > 0 && name === posix.basename(name) && name !== '.' && name !== '..' && !name.includes('\\');
