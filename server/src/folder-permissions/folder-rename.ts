import { posix } from 'node:path';
import type { ChangeEntry } from 'src/folder-permissions/change-log.js';
import { INBOX_FOLDER } from 'src/folder-permissions/contributions.js';
import { PermissionTable, isSameOrBelow } from 'src/folder-permissions/permission-table.js';

export const RENAME_FOLDER_METHOD = 'RENAME_FOLDER';

/** From and to are relative to the root of the archive */
export type FolderRename = { root: string; from: string; to: string };
export type FolderRenameBody = { folderRename: FolderRename; photos: number };

/** The web shows each of these in the language of the user */
export enum RenameProblem {
  Invalid = 'rename_folder_invalid',
  Shared = 'rename_folder_shared',
  Inbox = 'rename_folder_inbox',
  Missing = 'rename_folder_missing',
  Same = 'rename_folder_same',
  Exists = 'rename_folder_exists',
  Leftovers = 'rename_folder_leftovers',
  Busy = 'rename_folder_busy',
  Writing = 'rename_folder_writing',
  Failed = 'rename_folder_failed',
}

/** Null when the path is not in the folder. The case is ignored, as in the permission table */
export const replaceFolder = (path: string, from: string, to: string): string | null =>
  isSameOrBelow(path, from) ? to + path.slice(from.length) : null;

export const renameUnits = (table: PermissionTable, from: string, to: string) => {
  const renamed: { from: string; to: string }[] = [];
  const units = table.units.map((unit) => {
    const path = replaceFolder(unit.path, from, to);
    if (path === null) {
      return unit;
    }
    renamed.push({ from: unit.path, to: path });
    return { ...unit, path };
  });
  return { table: { ...table, units }, renamed };
};

export const getRenameProblem = (table: PermissionTable, from: string, to: string): RenameProblem | null => {
  if (from === to) {
    return RenameProblem.Same;
  }
  if (!from.includes('/')) {
    return RenameProblem.Shared;
  }
  if (posix.dirname(from).toLowerCase() === INBOX_FOLDER.toLowerCase()) {
    return RenameProblem.Inbox;
  }
  if (from.toLowerCase() !== to.toLowerCase() && table.units.some(({ path }) => isSameOrBelow(path, to))) {
    return RenameProblem.Exists;
  }
  return null;
};

const simplify = (name: string) => name.normalize('NFC').toLowerCase();

export const isNameTaken = (names: string[], current: string, wanted: string) => {
  return names.some((name) => name !== current && simplify(name) === simplify(wanted));
};

const FILE_METHODS = new Set([
  'MOVE',
  'CONTRIBUTE',
  'PHONE_COPY',
  'REPEAT',
  'DELETE_ASSETS',
  'REPLACE',
  'RENAME',
  RENAME_FOLDER_METHOD,
  'UNDO',
  'REDO',
]);

const replaceExact = (value: string, from: string, to: string) =>
  value === from || value.startsWith(`${from}/`) ? to + value.slice(from.length) : value;

const mapStrings = (value: unknown, map: (text: string) => string): unknown => {
  if (typeof value === 'string') {
    return map(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapStrings(item, map));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, map)]));
  }
  return value;
};

/**
The change log keeps the paths of the day of each change. Undoing one after its folder got another name has to use
the name of now, or the files would go to a folder that is no longer there
*/
export const followRenames = (entries: ChangeEntry[]): ChangeEntry[] => {
  const later: { rename: FolderRename; actionOf?: string }[] = [];
  const followed: ChangeEntry[] = [];
  for (const entry of entries.toReversed()) {
    const { folderRename } = (entry.body ?? {}) as Partial<FolderRenameBody>;
    if (later.length === 0 || !FILE_METHODS.has(entry.method)) {
      followed.push(entry);
    } else {
      const body = mapStrings(entry.body, (text) => {
        let path = text;
        for (const { rename, actionOf } of later) {
          // Its own undo does not change what the entry did
          if (actionOf === entry.at) {
            continue;
          }
          const { root, from, to } = rename;
          path = replaceExact(replaceExact(path, from, to), posix.join(root, from), posix.join(root, to));
        }
        return path;
      }) as ChangeEntry['body'];
      followed.push({ ...entry, body });
    }
    if (folderRename) {
      later.unshift({ rename: folderRename, actionOf: entry.undoOf ?? entry.redoOf });
    }
  }
  return followed.toReversed();
};
