import { getBaseUrl } from '@immich/sdk';

export type AccessLevel = 'none' | 'view' | 'edit';

export type PermissionUnit = {
  path: string;
  groups: Record<string, AccessLevel>;
  people: Record<string, AccessLevel>;
};

export type PermissionTable = {
  root: string;
  privatePaths: string[];
  units: PermissionUnit[];
  groups: Record<string, string[]>;
};

export type PanelUser = { id: string; email: string; name: string; isAdmin: boolean };

export type Panel = { table: PermissionTable; users: PanelUser[]; folders: string[] };

export type ApplyResult = { applied: boolean; actions: unknown[]; warnings: string[]; errors: string[] };

export type ChangeSummary = {
  at: string;
  email: string;
  ownerId: string;
  ownerName: string | null;
  method: string;
  assetIds: string[];
  fields: Array<'dateTimeOriginal' | 'location' | 'description' | 'rating'>;
  undoOf?: string;
  undone: boolean;
  supersededBy: string[];
};

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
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
  request<ApplyResult>('table', {
    method: 'PUT',
    body: JSON.stringify({
      root: table.root,
      private: table.privatePaths,
      units: Object.fromEntries(table.units.map((unit) => [unit.path, { groups: unit.groups, people: unit.people }])),
      groups: table.groups,
    }),
  });

export const getChanges = () => request<ChangeSummary[]>('changes');

export const undoChange = (at: string) =>
  request<{ restored: number }>('changes/undo', { method: 'POST', body: JSON.stringify({ at }) });

export const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

export const isSameOrBelow = (child: string, parent: string) =>
  child.toLowerCase() === parent.toLowerCase() || child.toLowerCase().startsWith(`${parent.toLowerCase()}/`);

export const findUnit = (table: PermissionTable, path: string) => {
  let best: PermissionUnit | undefined;
  for (const unit of table.units) {
    if (isSameOrBelow(path, unit.path) && (!best || unit.path.length > best.path.length)) {
      best = unit;
    }
  }
  return best;
};
