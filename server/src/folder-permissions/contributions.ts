import { posix } from 'node:path';
import { isUnitEmail } from 'src/folder-permissions/applier-plan.js';
import { AccessLevel, PermissionTable, isSameOrBelow } from 'src/folder-permissions/permission-table.js';

export const INBOX_FOLDER = 'Aportaciones';
export const CONTRIBUTE_METHOD = 'CONTRIBUTE';
export const MOVE_METHOD = 'MOVE';

export type MoveStep = { id: string; from: string; to: string; ownerId: string };
export type AlbumRename = { id: string; from: string; to: string };
export type MoveBody = {
  folder: string;
  moves: MoveStep[];
  source?: string;
  files?: string[];
  albums?: AlbumRename[];
  /** Shared by the changes that are undone together */
  batch?: string;
};

export type ContributionBody = { folder: string; files: string[] };

const removeAccents = (value: string) => value.normalize('NFD').replaceAll(/\p{Diacritic}/gu, '');

const cleanName = (value: string) =>
  value
    .replaceAll(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '');

export const cleanFolderName = (value: string) => cleanName(removeAccents(value));

/** The name that someone wrote for a folder of the archive, with its accents */
export const cleanWrittenName = (value: string) => cleanName(value.normalize('NFC'));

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

export const getInboxPath = (user: { name: string; email: string }) =>
  posix.join(INBOX_FOLDER, toFolderName(user.name, user.email));

export const isInboxPath = (path: string) => isSameOrBelow(path, INBOX_FOLDER);

export const addInboxUnits = (
  table: PermissionTable,
  folders: string[],
  users: { name: string; email: string }[],
): PermissionTable => {
  const owners = new Map<string, string[]>();
  for (const user of users) {
    if (isUnitEmail(user.email)) {
      continue;
    }
    const key = toFolderName(user.name, user.email).toLowerCase();
    owners.set(key, [...(owners.get(key) ?? []), user.email.toLowerCase()]);
  }
  const taken = new Set(table.units.map(({ path }) => path.toLowerCase()));
  const units = [...table.units];
  for (const folder of folders) {
    const emails = owners.get(folder.toLowerCase()) ?? [];
    const path = posix.join(INBOX_FOLDER, folder);
    if (emails.length !== 1 || taken.has(path.toLowerCase())) {
      continue;
    }
    units.push({ path, groups: {}, people: { [emails[0]]: AccessLevel.Edit } });
  }
  return { ...table, units };
};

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

export const toRelativeFolder = (value: string) => {
  const path = posix.normalize(value.trim()).replaceAll(/^\/+|\/+$/g, '');
  return path === '.' || path === '..' || path.startsWith('../') ? '' : path;
};

export const toFolderViewPath = (root: string | null, path: string) =>
  root && isSameOrBelow(path, root) && path !== root ? posix.relative(root, path) : path;

export const fromFolderViewPath = (root: string | null, path: string) =>
  root && path && !path.startsWith('/') ? posix.join(root, path) : path;
