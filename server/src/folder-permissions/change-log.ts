export type AssetSnapshot = {
  id: string;
  dateTimeOriginal: string | null;
  timeZone: string | null;
  latitude: number | null;
  longitude: number | null;
  description: string | null;
  rating: number | null;
};

export type ChangeEntry = {
  at: string;
  userId: string;
  email: string;
  ownerId: string;
  method: string;
  path: string;
  body: Record<string, unknown>;
  before: AssetSnapshot[];
  undoOf?: string;
};

export type ChangeSummary = ChangeEntry & {
  assetIds: string[];
  fields: UndoField[];
  undone: boolean;
  supersededBy: string[];
};

export type UndoField = 'dateTimeOriginal' | 'location' | 'description' | 'rating';

export const UNDO_METHOD = 'UNDO';

export const parseChangeLog = (text: string): ChangeEntry[] => {
  const entries: ChangeEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    try {
      const entry = JSON.parse(line) as ChangeEntry;
      if (entry && typeof entry.at === 'string' && Array.isArray(entry.before)) {
        entries.push(entry);
      }
    } catch {
      continue;
    }
  }
  return entries;
};

export const getChangedFields = (body: Record<string, unknown>): UndoField[] => {
  const fields = new Set<UndoField>();
  const has = (key: string) => body[key] !== undefined;
  if (has('dateTimeOriginal') || has('dateTimeRelative') || has('timeZone')) {
    fields.add('dateTimeOriginal');
  }
  if (has('latitude') || has('longitude')) {
    fields.add('location');
  }
  if (has('description')) {
    fields.add('description');
  }
  if (has('rating')) {
    fields.add('rating');
  }
  return [...fields];
};

export const summarizeChanges = (entries: ChangeEntry[]): ChangeSummary[] => {
  const undone = new Set(entries.filter((entry) => entry.undoOf).map((entry) => entry.undoOf));
  return entries.map((entry, index) => {
    const assetIds = entry.before.map(({ id }) => id);
    const fields = entry.undoOf ? [] : getChangedFields(entry.body ?? {});
    const supersededBy = entries
      .slice(index + 1)
      .filter((later) => !later.undoOf && later.before.some(({ id }) => assetIds.includes(id)))
      .filter((later) => getChangedFields(later.body ?? {}).some((field) => fields.includes(field)))
      .map((later) => later.at);
    return { ...entry, assetIds, fields, undone: undone.has(entry.at), supersededBy };
  });
};

export const getUndoExif = (snapshot: AssetSnapshot, fields: UndoField[]) => {
  const exif: Record<string, unknown> = {};
  if (fields.includes('dateTimeOriginal')) {
    exif.dateTimeOriginal = snapshot.dateTimeOriginal;
    exif.timeZone = snapshot.timeZone;
  }
  if (fields.includes('location')) {
    exif.latitude = snapshot.latitude;
    exif.longitude = snapshot.longitude;
  }
  if (fields.includes('description')) {
    exif.description = snapshot.description ?? '';
  }
  if (fields.includes('rating')) {
    exif.rating = snapshot.rating;
  }
  return exif;
};
