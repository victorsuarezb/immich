import {
  getAncestors,
  getEffectiveLevel,
  isSameOrBelow,
  type AccessLevel,
  type FolderAppearances,
  type NamedPeople,
  type PermissionTable,
} from '#lib/folder-permissions/api.ts';
import { createUnit } from '#lib/folder-permissions/groups.ts';

const normalize = (name: string) =>
  name
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .trim();

export const findPersonOf = (names: NamedPeople[], username: string) =>
  names.find(({ name }) => normalize(name) === normalize(username));

/** Folders where someone appears but cannot edit yet. Private ones are those that no account sees now */
export const getPendingFolders = (
  table: PermissionTable,
  folders: FolderAppearances[],
  email: string,
  emails: string[],
) =>
  folders
    .filter(({ path, photos }) => photos > 0 && getEffectiveLevel(table, path, email) !== 'edit')
    .map((folder) => ({
      ...folder,
      isPrivate: emails.every((other) => getEffectiveLevel(table, folder.path, other) === 'none'),
    }));

/**
Lets someone edit some folders and nothing else. A folder passes its permissions to the ones inside, so those that
were not selected get their own, in which this person keeps the access they had.
*/
export const giveAccess = (
  table: PermissionTable,
  { email, selected, folders, emails }: { email: string; selected: string[]; folders: string[]; emails: string[] },
): PermissionTable => {
  const result = structuredClone(table);
  const wanted = new Set(selected);
  const withPhotos = new Set(folders);

  const setLevel = (path: string, level: AccessLevel) => {
    let unit = result.units.find((unit) => unit.path.toLowerCase() === path.toLowerCase());
    if (!unit) {
      unit = createUnit(result, path, emails);
      result.units.push(unit);
    }
    unit.people[email] = level;
  };

  const paths = new Set([
    ...[...folders, ...selected].flatMap((path) => [path, ...getAncestors(path)]),
    ...table.units.map((unit) => unit.path),
  ]);
  const topDown = [...paths].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  for (const path of topDown) {
    // An empty folder on the way to a selected one can wait: the folders inside get what they need
    const isOnTheWay = !withPhotos.has(path) && selected.some((folder) => isSameOrBelow(folder, path));
    if (isOnTheWay && !wanted.has(path)) {
      continue;
    }
    const level = wanted.has(path) ? 'edit' : getEffectiveLevel(table, path, email);
    if (getEffectiveLevel(result, path, email) !== level) {
      setLevel(path, level);
    }
  }
  return result;
};
