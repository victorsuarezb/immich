import { request } from '#lib/folder-permissions/api.ts';

export type RepeatKind = 'identical' | 'smaller' | 'similar';
export type RepeatField = 'dateTimeOriginal' | 'location' | 'description' | 'rating';
export type RepeatReason =
  'resolution' | 'original' | 'folder' | 'name' | 'date' | 'raw' | 'motion' | 'data' | 'viewers' | 'size';

export type RepeatCopy = {
  id: string;
  ownerId: string;
  folder: string;
  name: string;
  type: string;
  width: number | null;
  height: number | null;
  size: number;
  hasFileDate: boolean;
  dateTimeOriginal: string | null;
  timeZone: string | null;
  latitude: number | null;
  longitude: number | null;
  place: string | null;
  description: string | null;
  rating: number | null;
  camera: string | null;
  tags: string[];
  people: string[];
  hasRaw: boolean;
  hasMotion: boolean;
  isForwarded: boolean;
  /** In a folder of photos that are not sorted yet */
  isTemporary: boolean;
  /** The date written in the name of the file */
  nameDate: string | null;
};

export type RepeatGroup = {
  copies: RepeatCopy[];
  suggestion: { id: string; reasons: RepeatReason[] };
  conflicts: RepeatField[];
};

export type RepeatPage = {
  counts: Record<RepeatKind, number>;
  total: number;
  pairs: { folders: [string, string]; count: number }[];
  groups: RepeatGroup[];
  viewers: Record<string, string[]>;
};

export type RepeatScan = {
  running: boolean;
  step?: 'content' | 'similar' | 'dates';
  done?: number;
  total?: number;
  scannedAt: string | null;
  failed: number;
  error?: string;
};

export type RepeatChoice = {
  keepId: string;
  removeIds: string[];
  values?: Partial<Record<RepeatField, string>>;
  folderOf?: string;
};

export type RepeatResult = {
  removed: number;
  skipped: { keepId: string; reason: 'missing' | 'changed' | 'not-repeated' | 'failed' }[];
};

export const getRepeatScan = () => request<RepeatScan>('repeats/scan');

export const startRepeatScan = () => request<RepeatScan>('repeats/scan', { method: 'POST' });

export const getRepeats = (query: {
  kind: RepeatKind;
  folders?: [string, string];
  offset?: number;
  limit?: number;
}) => {
  const { kind, folders, offset = 0, limit = 20 } = query;
  const params = new URLSearchParams({ kind, offset: String(offset), limit: String(limit) });
  if (folders) {
    params.set('first', folders[0]);
    params.set('second', folders[1]);
  }
  return request<RepeatPage>(`repeats?${params}`);
};

export const dismissRepeat = (ids: string[]) =>
  request<{ dismissed: number }>('repeats/dismiss', { method: 'POST', body: JSON.stringify({ ids }) });

export const resolveRepeats = (choices: RepeatChoice[]) =>
  request<RepeatResult>('repeats/resolve', { method: 'POST', body: JSON.stringify({ choices }) });

/** People who see some copy now and will not see the one that stays, in the folder where it ends up */
export const getLostViewers = (copies: RepeatCopy[], finalOwnerId: string, viewers: Record<string, string[]>) => {
  const kept = new Set(viewers[finalOwnerId]);
  const lost = copies.flatMap(({ ownerId }) => viewers[ownerId] ?? []).filter((name) => !kept.has(name));
  return [...new Set(lost)].sort((a, b) => a.localeCompare(b));
};

/** Named faces are passed on by their position, so a copy that is cut differently cannot give them */
export const getLostPeople = (copies: RepeatCopy[], keep: RepeatCopy) => {
  const ratio = (copy: RepeatCopy) => (copy.width ?? 0) / (copy.height ?? 1);
  const lost = copies
    .filter((copy) => Math.abs(ratio(copy) / ratio(keep) - 1) > 0.02)
    .flatMap(({ people }) => people)
    .filter((name) => !keep.people.includes(name));
  return [...new Set(lost)];
};

/** Whether both sides have names and they differ: if they are on the same face, the name of the kept copy stays */
export const hasOtherPeople = (copies: RepeatCopy[], keep: RepeatCopy) =>
  keep.people.length > 0 && copies.some(({ people }) => people.some((name) => !keep.people.includes(name)));

/** The date in the name of a copy, when nothing else in the group has a date */
export const getOnlyNameDate = (copies: RepeatCopy[], keep: RepeatCopy) =>
  keep.nameDate || copies.some(({ hasFileDate }) => hasFileDate)
    ? undefined
    : copies.find(({ nameDate }) => nameDate !== null);

/** Choices to keep every identical photo in one folder and remove its copy from another, leaving out the doubtful ones */
export const planFolderChoices = (groups: RepeatGroup[], keep: string, remove: string): RepeatChoice[] => {
  const choices: RepeatChoice[] = [];
  for (const { copies, conflicts } of groups) {
    const own = copies.filter(({ folder }) => folder === keep);
    const pair = copies.filter(({ folder }) => folder === keep || folder === remove);
    if (conflicts.length > 0 || own.length !== 1 || pair.length < 2) {
      continue;
    }
    // They are the same photo: the one with the date in its name stays, in the chosen folder
    const named = getOnlyNameDate(pair, own[0]);
    const kept = named ?? own[0];
    const removed = pair.filter(({ id }) => id !== kept.id);
    if (
      hasOtherPeople(removed, kept) ||
      (named && pair.some(({ hasRaw }) => hasRaw)) ||
      removed.some(({ hasRaw, hasMotion }) => (hasRaw && !kept.hasRaw) || (hasMotion && !kept.hasMotion))
    ) {
      continue;
    }
    choices.push({ keepId: kept.id, removeIds: removed.map(({ id }) => id), ...(named && { folderOf: own[0].id }) });
  }
  return choices;
};
