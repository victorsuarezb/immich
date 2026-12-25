import { CONTRIBUTE_METHOD, MOVE_METHOD } from 'src/folder-permissions/contributions.js';
import { DELETE_METHOD } from 'src/folder-permissions/deletion.js';
import { RENAME_FOLDER_METHOD } from 'src/folder-permissions/folder-rename.js';
import { PICTURE_METHOD } from 'src/folder-permissions/people-pictures.js';
import { PHONE_COPY_METHOD } from 'src/folder-permissions/phone-copy.js';
import { REPEAT_METHOD, RepeatBody } from 'src/folder-permissions/repeats.js';
import { RENAME_METHOD, REPLACE_METHOD } from 'src/folder-permissions/replacement.js';
import { ROTATE_METHOD } from 'src/folder-permissions/rotation.js';

export type AssetSnapshot = {
  id: string;
  dateTimeOriginal: string | null;
  timeZone: string | null;
  latitude: number | null;
  longitude: number | null;
  description: string | null;
  rating: number | null;
  tags?: string[];
  faces?: FaceSnapshot[];
};

export type FaceSnapshot = { id: string; personId: string | null };

export type PersonSnapshot = { ownerId: string; personId: string; name: string; birthDate: string | null };

export type ChangeEntry = {
  at: string;
  userId: string;
  email: string;
  ownerId: string;
  method: string;
  path: string;
  body: Record<string, unknown>;
  before: AssetSnapshot[];
  people?: PersonSnapshot[];
  undoOf?: string;
  redoOf?: string;
};

export type ChangeSummary = ChangeEntry & {
  assetIds: string[];
  fields: UndoField[];
  undone: boolean;
  undoneBy?: string;
  personIds: string[];
  supersededBy: string[];
};

export type UndoField =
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
  | 'folder-rename';

export const UNDO_METHOD = 'UNDO';
export const REDO_METHOD = 'REDO';
export const TAGS_METHOD = 'TAGS';
export const PERSON_METHOD = 'PERSON';
export const MERGE_METHOD = 'MERGE';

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

export const getChangedFields = ({ method, path, body = {} }: Pick<ChangeEntry, 'method' | 'path' | 'body'>) => {
  if (path.startsWith('/api/faces')) {
    return ['faces'] as UndoField[];
  }
  if (method === PERSON_METHOD) {
    return ['name'] as UndoField[];
  }
  if (method === PICTURE_METHOD) {
    return ['picture'] as UndoField[];
  }
  if (method === MERGE_METHOD) {
    return ['merge'] as UndoField[];
  }
  if (method === CONTRIBUTE_METHOD) {
    return ['contribution'] as UndoField[];
  }
  if (method === MOVE_METHOD) {
    return ['move'] as UndoField[];
  }
  if (method === PHONE_COPY_METHOD) {
    return ['copy'] as UndoField[];
  }
  if (method === ROTATE_METHOD) {
    return ['rotation'] as UndoField[];
  }
  if (method === DELETE_METHOD) {
    return ['deletion'] as UndoField[];
  }
  if (method === REPLACE_METHOD) {
    return ['replacement'] as UndoField[];
  }
  if (method === RENAME_METHOD) {
    return ['rename'] as UndoField[];
  }
  if (method === RENAME_FOLDER_METHOD) {
    return ['folder-rename'] as UndoField[];
  }
  if (method === REPEAT_METHOD) {
    const { items = [] } = body as Partial<RepeatBody>;
    return [...new Set<UndoField>(['repeat', ...items.flatMap(({ fields }) => fields)])];
  }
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
  if (has('add') || has('remove')) {
    fields.add('tags');
  }
  return [...fields];
};

export const summarizeChanges = (entries: ChangeEntry[]): ChangeSummary[] => {
  const lastAction = new Map<string, ChangeEntry>();
  for (const entry of entries) {
    const target = entry.undoOf ?? entry.redoOf;
    if (target) {
      lastAction.set(target, entry);
    }
  }
  const isAction = (entry: ChangeEntry) => !!(entry.undoOf ?? entry.redoOf);
  return entries.map((entry, index) => {
    const assetIds = entry.before.map(({ id }) => id);
    const personIds = [...new Set((entry.people ?? []).map(({ personId }) => personId))];
    const fields = isAction(entry) ? [] : getChangedFields(entry);
    const undoneBy = lastAction.get(entry.at)?.undoOf ? lastAction.get(entry.at)?.at : undefined;
    const supersededBy = entries
      .slice(index + 1)
      .filter(
        (later) =>
          !isAction(later) &&
          (later.before.some(({ id }) => assetIds.includes(id)) ||
            (later.people ?? []).some(({ personId }) => personIds.includes(personId))),
      )
      .filter((later) => getChangedFields(later).some((field) => fields.includes(field)))
      .map((later) => later.at);
    return { ...entry, assetIds, personIds, fields, undone: !!undoneBy, undoneBy, supersededBy };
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

export const getTagDifference = (current: string[], wanted: string[]) => ({
  add: wanted.filter((value) => !current.includes(value)),
  remove: current.filter((value) => !wanted.includes(value)),
});

export const parseTagValues = (value: unknown): string[] => {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > 50) {
    throw new TypeError('Tags must be a list of up to 50 names');
  }
  const values = value.map((item) => (typeof item === 'string' ? item.trim().replaceAll(/\/+/g, '/') : ''));
  if (values.some((item) => !item || item.startsWith('/') || item.endsWith('/') || item.length > 200)) {
    throw new TypeError('Invalid tag name');
  }
  return [...new Set(values)];
};

export type FaceUndo = { faceId: string; personId: string | null; action: 'assign' | 'remove' | 'restore' };

export type FaceScope = { faceIds?: string[]; createdFor?: string };

export const getFaceScope = ({ method, path, body = {} }: Pick<ChangeEntry, 'method' | 'path' | 'body'>): FaceScope => {
  switch (method.toUpperCase()) {
    case 'PUT': {
      return { faceIds: [String(body.id)] };
    }
    case 'DELETE': {
      return { faceIds: [path.split('/').at(-1)!] };
    }
    case 'POST': {
      return { createdFor: String(body.personId) };
    }
    default: {
      return {};
    }
  }
};

export const getFaceUndo = (before: FaceSnapshot[], current: FaceSnapshot[], scope: FaceScope = {}): FaceUndo[] =>
  getAllFaceUndo(before, current).filter((step) => {
    if (scope.faceIds) {
      return scope.faceIds.includes(step.faceId);
    }
    if (scope.createdFor) {
      return step.action === 'remove' && step.personId === scope.createdFor;
    }
    return true;
  });

const getAllFaceUndo = (before: FaceSnapshot[], current: FaceSnapshot[]): FaceUndo[] => {
  const steps: FaceUndo[] = [];
  const now = new Map(current.map((face) => [face.id, face.personId]));
  for (const face of before) {
    if (!now.has(face.id)) {
      steps.push({ faceId: face.id, personId: face.personId, action: 'restore' });
    } else if (now.get(face.id) !== face.personId) {
      steps.push({ faceId: face.id, personId: face.personId, action: 'assign' });
    }
  }
  const earlier = new Set(before.map(({ id }) => id));
  for (const face of current) {
    if (!earlier.has(face.id)) {
      steps.push({ faceId: face.id, personId: face.personId, action: 'remove' });
    }
  }
  return steps;
};

export const getPersonChanges = (before: PersonSnapshot[], after: PersonSnapshot[]) => {
  const earlier = new Map(before.map((person) => [`${person.ownerId}/${person.personId}`, person]));
  return after
    .map((person) => ({ now: person, then: earlier.get(`${person.ownerId}/${person.personId}`) }))
    .filter(({ now, then }) => then && (then.name !== now.name || then.birthDate !== now.birthDate))
    .map(({ then }) => then!);
};

export const getNamePropagation = (
  people: PersonSnapshot[],
  { editorId, previous, next }: { editorId: string; previous: PersonSnapshot; next: PersonSnapshot },
) => {
  const nameChanged = previous.name !== next.name;
  const birthDateChanged = previous.birthDate !== next.birthDate;
  return people
    .filter((person) => person.ownerId !== editorId)
    .map((person) => ({
      person,
      name: nameChanged && (person.name === '' || person.name === previous.name) ? next.name : undefined,
      birthDate:
        birthDateChanged && (person.birthDate === null || person.birthDate === previous.birthDate)
          ? next.birthDate
          : undefined,
    }))
    .filter(
      ({ person, name, birthDate }) =>
        (name !== undefined && name !== person.name) || (birthDate !== undefined && birthDate !== person.birthDate),
    );
};
