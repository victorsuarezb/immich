import { getBaseUrl } from '@immich/sdk';

export type AccessLevel = 'none' | 'view' | 'edit';
export type LevelSetting = AccessLevel | 'inherit';

export type PermissionUnit = {
  path: string;
  groups: Record<string, LevelSetting>;
  people: Record<string, LevelSetting>;
};

export type PermissionTable = {
  root: string;
  units: PermissionUnit[];
  groups: Record<string, string[]>;
  parents?: Record<string, string>;
};

export type PanelUser = { id: string; email: string; name: string; isAdmin: boolean };

export type Panel = { table: PermissionTable; users: PanelUser[]; folders: string[] };

export type ApplyResult = { applied: boolean; actions: unknown[]; warnings: string[]; errors: string[] };

export type SaveStatus = { running: boolean } & Partial<ApplyResult>;

export type ChangeSummary = {
  at: string;
  email: string;
  ownerId: string;
  ownerName: string | null;
  method: string;
  assetIds: string[];
  fields: Array<
    | 'dateTimeOriginal'
    | 'location'
    | 'description'
    | 'rating'
    | 'tags'
    | 'faces'
    | 'name'
    | 'picture'
    | 'merge'
    | 'contribution'
    | 'move'
    | 'copy'
    | 'repeat'
    | 'rotation'
    | 'deletion'
    | 'replacement'
    | 'rename'
    | 'folder-rename'
  >;
  body?: {
    add?: string[];
    remove?: string[];
    name?: string;
    birthDate?: string | null;
    into?: string;
    merged?: string[];
    folder?: string;
    files?: string[];
    moves?: { id: string; from: string; to: string }[];
    copies?: { id: string; files: string[] }[];
    source?: string;
    folderRename?: { from: string; to: string };
    photos?: number;
    batch?: string;
    angle?: number;
    mirror?: boolean;
    assetIds?: string[];
    items?: { path?: string; removed: { path: string }[] }[];
    removed?: { path: string }[];
    renames?: { from: string; to: string }[];
  };
  personIds?: string[];
  undoOf?: string;
  redoOf?: string;
  undone: boolean;
  supersededBy: string[];
};

export const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${getBaseUrl()}/admin/folder-permissions/${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? response.statusText);
  }
  return body as T;
};

export const getPanel = () => request<Panel>('panel');

export const saveTable = (table: PermissionTable) =>
  request<SaveStatus>('table', {
    method: 'PUT',
    body: JSON.stringify({
      root: table.root,
      units: Object.fromEntries(table.units.map((unit) => [unit.path, { groups: unit.groups, people: unit.people }])),
      groups: table.groups,
      ...(table.parents && { parents: table.parents }),
    }),
  });

export const getSaveStatus = () => request<SaveStatus>('table/status');

export const getChanges = () => request<ChangeSummary[]>('changes');

export type DuplicatePeople = { name: string; people: { id: string; name: string; canMerge: boolean }[] };

export const getDuplicatePeople = () => request<DuplicatePeople[]>('people/duplicates');

export type NamedPeople = { name: string; personIds: string[] };

export const getPeopleNames = () => request<NamedPeople[]>('people');

/** Photos directly inside a folder, and in how many of them someone appears */
export type FolderAppearances = { path: string; photos: number; total: number };

export const getPeopleFolders = (personIds: string[]) =>
  request<FolderAppearances[]>('people/folders', { method: 'POST', body: JSON.stringify({ personIds }) });

export const undoChange = (at: string) =>
  request<{ restored: number }>('changes/undo', { method: 'POST', body: JSON.stringify({ at }) });

export const redoChange = (at: string) =>
  request<{ restored: number }>('changes/redo', { method: 'POST', body: JSON.stringify({ at }) });

export const getMoveFolders = () => request<{ folders: string[] }>('folders');

export const moveAssets = (body: { assetIds: string[]; folder: string; newFolder?: string }) =>
  request<{ moved: number; movedIds: string[]; alreadyThere: number; skipped: number }>('move', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export type DeletionPreview = { count: number; skipped: number; raws: string[]; days: number };

export const previewDeletion = (assetIds: string[]) =>
  request<DeletionPreview>('deletion/preview', { method: 'POST', body: JSON.stringify({ assetIds }) });

export const deleteAssets = (assetIds: string[], batch: string) =>
  request<{ running: boolean; deletedIds: string[]; skipped: number; failed: number }>('deletion', {
    method: 'POST',
    body: JSON.stringify({ assetIds, batch }),
  });

export const moveFolder = (body: { source: string; folder: string; name?: string }) =>
  request<{ folder: string; moved: number; files: number; albumId?: string }>('move-folder', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const renameFolder = (body: { folder: string; name: string }) =>
  request<{ folder: string; photos: number }>('rename-folder', { method: 'POST', body: JSON.stringify(body) });

export type MetadataField = 'description' | 'date' | 'gps' | 'rating' | 'keywords' | 'faces';

export type MetadataCounts = {
  checked: number;
  written: number;
  sidecarsRemoved: number;
  personTagsRemoved: number;
  failed: number;
};

export type MetadataStatus = MetadataCounts & {
  state: 'idle' | 'running' | 'finished' | 'stopped-busy' | 'failed';
  mode?: 'nightly' | 'manual';
  startedAt?: string;
  finishedAt?: string;
  errors: string[];
  running: boolean;
};

export type MetadataPreview = MetadataCounts & {
  busy: boolean;
  running: boolean;
  samples: { path: string; fields: MetadataField[]; removeSidecar: boolean; personTags: string[] }[];
};

export const getMetadataStatus = () => request<MetadataStatus>('metadata/status');

export const previewMetadata = () => request<MetadataPreview>('metadata/preview');

export const writeMetadata = () => request<{ started: boolean }>('metadata/run', { method: 'POST' });

export const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

export const sortFolders = (paths: string[]) => {
  const { compare } = new Intl.Collator(undefined, { numeric: true });
  return paths
    .map((path) => ({ path, segments: path.split('/') }))
    .sort((a, b) => {
      const index = a.segments.findIndex((segment, position) => segment !== b.segments[position]);
      if (index === -1 || index >= b.segments.length) {
        return a.segments.length - b.segments.length;
      }
      return compare(a.segments[index], b.segments[index]);
    })
    .map(({ path }) => path);
};

export const isSameOrBelow = (child: string, parent: string) =>
  child.toLowerCase() === parent.toLowerCase() || child.toLowerCase().startsWith(`${parent.toLowerCase()}/`);

export const findUnit = (table: PermissionTable, path: string) => {
  const wanted = path.toLowerCase();
  let best: PermissionUnit | undefined;
  for (const unit of table.units) {
    const { length } = unit.path;
    if (length > wanted.length || (best && length <= best.path.length)) {
      continue;
    }
    if ((length === wanted.length || wanted[length] === '/') && wanted.startsWith(unit.path.toLowerCase())) {
      best = unit;
    }
  }
  return best;
};

const LEVEL_ORDER: AccessLevel[] = ['none', 'view', 'edit'];

export type GroupAccess = { level: AccessLevel; group: string };

export const getInheritedAccess = (
  table: PermissionTable,
  path: string,
  group: string,
  email?: string,
): GroupAccess => {
  let above = findUnit(table, parentOf(path));
  while (above) {
    if (email && Object.hasOwn(above.people, email)) {
      return { level: getEffectiveLevel(table, above.path, email), group };
    }
    const setting = above.groups[group] ?? 'none';
    if (setting !== 'inherit') {
      return { level: setting, group };
    }
    above = findUnit(table, parentOf(above.path));
  }
  const parent = table.parents?.[group];
  return parent ? { level: getGroupLevel(table, path, parent, email), group: parent } : { level: 'none', group };
};

export const getGroupLevel = (table: PermissionTable, path: string, group: string, email?: string): AccessLevel => {
  const unit = findUnit(table, path);
  const setting = unit?.groups[group] ?? 'none';
  return unit && setting === 'inherit'
    ? getInheritedAccess(table, unit.path, group, email).level
    : (setting as AccessLevel);
};

export const getEffectiveLevel = (table: PermissionTable, path: string, email: string): AccessLevel => {
  const unit = findUnit(table, path);
  if (!unit) {
    return 'none';
  }
  const own = unit.people[email];
  if (own) {
    return own === 'inherit' ? getEffectiveLevel(table, parentOf(unit.path), email) : own;
  }
  let best: AccessLevel = 'none';
  for (const [group, members] of Object.entries(table.groups)) {
    if (!members.includes(email)) {
      continue;
    }
    const level = getGroupLevel(table, unit.path, group, email);
    if (LEVEL_ORDER.indexOf(level) > LEVEL_ORDER.indexOf(best)) {
      best = level;
    }
  }
  return best;
};

export const getAncestors = (path: string) => {
  const result: string[] = [];
  for (let parent = parentOf(path); parent; parent = parentOf(parent)) {
    result.push(parent);
  }
  return result;
};
