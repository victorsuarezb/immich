import { posix } from 'node:path';

export const REPEAT_METHOD = 'REPEAT';

export type RepeatKind = 'identical' | 'smaller' | 'similar';

export type RepeatField = 'dateTimeOriginal' | 'location' | 'description' | 'rating';

export const REPEAT_FIELDS: RepeatField[] = ['dateTimeOriginal', 'location', 'description', 'rating'];

export type RepeatReason =
  'resolution' | 'original' | 'folder' | 'name' | 'date' | 'raw' | 'motion' | 'data' | 'viewers' | 'size';

export type RepeatCopy = {
  id: string;
  ownerId: string;
  path: string;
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
  viewers: number;
};

export type RepeatFile = {
  id: string;
  type: string;
  path: string;
  width: number | null;
  height: number | null;
  duration: number | null;
  thumbhash: string | null;
};

const FORWARDED_NAMES = [
  /(^|[^a-z])WA\d{4}/i,
  /^WhatsApp (Image|Video|Imagen|Vídeo|Video) /i,
  /^(PHOTO|VIDEO)-\d{4}(-\d{2}){5}/i,
];

export const isForwardedName = (path: string) => FORWARDED_NAMES.some((name) => name.test(posix.basename(path)));

const NAME_DATE = /(?<!\d)((?:19|20)\d{2})([-_. ]?)(\d{2})\2(\d{2})(?:(?=\d{6}(?:\d{3})?(?!\d))|(?!\d))/;
const NAME_TIME = /^(?:[-_. T]| at )?(\d{2})([-_.:]?)(\d{2})\2(\d{2})(?:\d{3})?(?!\d)/;

/** The date written in the name of a file, such as IMG-20120812-WA0004 or 2012-08-12 15.30.00. Without a time, noon */
export const getNameDate = (path: string, now = new Date()): string | null => {
  const { name } = posix.parse(path);
  const match = NAME_DATE.exec(name);
  if (!match) {
    return null;
  }
  const day = `${match[1]}-${match[3]}-${match[4]}`;
  const time = NAME_TIME.exec(name.slice(match.index + match[0].length));
  const candidates = [time && `${day}T${time[1]}:${time[3]}:${time[4]}.000Z`, `${day}T12:00:00.000Z`];
  for (const candidate of candidates) {
    const date = new Date(candidate ?? NaN);
    // A day that does not exist, such as 31 February, would move to another one
    if (!Number.isNaN(date.getTime()) && date.toISOString() === candidate) {
      return date.getTime() < now.getTime() + 24 * 60 * 60 * 1000 ? candidate : null;
    }
  }
  return null;
};

type Sized = { width: number | null; height: number | null };

const pixels = ({ width, height }: Sized) => (width ?? 0) * (height ?? 0);

export const hasSameShape = (a: Sized, b: Sized) => {
  if (!a.width || !a.height || !b.width || !b.height) {
    return false;
  }
  const ratio = a.width / a.height / (b.width / b.height);
  return Math.abs(ratio - 1) <= 0.02;
};

const isSameSize = (a: Sized, b: Sized) => a.width === b.width && a.height === b.height;

export const findContentCandidates = (files: RepeatFile[]): RepeatFile[] => {
  const candidates = new Map<string, RepeatFile>();
  const keys = [(file: RepeatFile) => file.thumbhash, (file: RepeatFile) => posix.basename(file.path).toLowerCase()];
  for (const getKey of keys) {
    const groups = new Map<string, RepeatFile[]>();
    for (const file of files) {
      const key = getKey(file);
      if (!key) {
        continue;
      }
      const name = [key, file.type, file.width, file.height].join('/');
      groups.set(name, [...(groups.get(name) ?? []), file]);
    }
    const repeated = groups
      .values()
      .filter((group) => group.length > 1)
      .toArray();
    for (const file of repeated.flat()) {
      candidates.set(file.id, file);
    }
  }
  return candidates.values().toArray();
};

/** Whether two files that look alike can be the same photo: one may be smaller, but not cut differently */
export const canBeSamePhoto = (a: RepeatFile, b: RepeatFile) =>
  a.type === b.type && hasSameShape(a, b) && Math.abs((a.duration ?? 0) - (b.duration ?? 0)) <= 1000;

const PICTURE_SIZE = 64;

/** Shrinks RGBA pixels to a small grey square, averaging, so copies of different sizes can be compared */
export const toPicture = ({ data, width, height }: { data: Uint8Array; width: number; height: number }) => {
  const picture = new Uint8Array(PICTURE_SIZE * PICTURE_SIZE);
  for (let row = 0; row < PICTURE_SIZE; row++) {
    const top = Math.floor((row * height) / PICTURE_SIZE);
    const bottom = Math.max(top + 1, Math.ceil(((row + 1) * height) / PICTURE_SIZE));
    for (let column = 0; column < PICTURE_SIZE; column++) {
      const left = Math.floor((column * width) / PICTURE_SIZE);
      const right = Math.max(left + 1, Math.ceil(((column + 1) * width) / PICTURE_SIZE));
      let total = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const index = (y * width + x) * 4;
          total += data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
        }
      }
      picture[row * PICTURE_SIZE + column] = Math.round(total / ((bottom - top) * (right - left)));
    }
  }
  return picture;
};

/** Compares two small grey pictures of the same size. Photos of a burst differ in some spots, a resent copy does not */
export const isSamePicture = (a: Uint8Array, b: Uint8Array) => {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  const differences = new Uint32Array(256);
  let total = 0;
  for (const [index, value] of a.entries()) {
    const difference = Math.abs(value - b[index]);
    differences[difference]++;
    total += difference;
  }
  let large = 0;
  for (let difference = 25; difference < 256; difference++) {
    large += differences[difference];
  }
  return total / a.length <= 3 && large / a.length <= 0.005;
};

export const groupRepeats = (
  files: RepeatFile[],
  hashes: Map<string, string>,
  pairs: [string, string][],
): string[][] => {
  const parents = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parents.has(root)) {
      root = parents.get(root)!;
    }
    return root;
  };
  const join = (a: string, b: string) => {
    const [first, second] = [find(a), find(b)];
    if (first !== second) {
      parents.set(second, first);
    }
  };

  const byHash = new Map<string, string>();
  for (const [id, hash] of hashes) {
    const known = byHash.get(hash);
    if (known) {
      join(known, id);
    } else {
      byHash.set(hash, id);
    }
  }
  for (const [a, b] of pairs) {
    join(a, b);
  }

  const groups = new Map<string, RepeatFile[]>();
  for (const file of files) {
    const root = find(file.id);
    groups.set(root, [...(groups.get(root) ?? []), file]);
  }
  return groups
    .values()
    .filter((group) => group.length > 1)
    .map((group) => group.map(({ id }) => id).toSorted())
    .toArray();
};

export const getRepeatKind = (files: RepeatFile[], hashes: Map<string, string>): RepeatKind => {
  if (new Set(files.map(({ id }) => hashes.get(id) ?? id)).size === 1) {
    return 'identical';
  }
  // Different pictures of the same size, both forwarded or both not, can be two photos of a burst
  const canBeBurst = files.some((a, index) =>
    files
      .slice(index + 1)
      .some(
        (b) =>
          isSameSize(a, b) &&
          isForwardedName(a.path) === isForwardedName(b.path) &&
          (hashes.get(a.id) ?? a.id) !== (hashes.get(b.id) ?? b.id),
      ),
  );
  return canBeBurst ? 'similar' : 'smaller';
};

/** Groups the administrator decided to keep. They stay hidden while no new copy joins them */
export const isDismissed = (ids: string[], dismissed: string[][]) =>
  dismissed.some((group) => ids.every((id) => group.includes(id)));

const dataCount = ({ description, latitude, rating, tags, people }: RepeatCopy) =>
  (description ? 1 : 0) + (latitude === null ? 0 : 1) + (rating ? 1 : 0) + tags.length + people.length;

const TEMPORARY_FOLDER = /^0[ _]|volcado|organizar|ordenar|clasificar|wetransfer|backup|copia de seguridad/i;

/** Whether a photo is still among the unsorted ones, such as "0 Volcados DVD" or "0_A_ORGANIZAR" */
export const isTemporaryFolder = (path: string) =>
  posix
    .dirname(path)
    .split('/')
    .some((segment) => TEMPORARY_FOLDER.test(segment));

const hasNameDate = (copy: RepeatCopy) => (getNameDate(copy.path) ? 1 : 0);

/** From the most to the least important. A copy with more pixels always wins, whatever its folder */
const CRITERIA: [RepeatReason, (copy: RepeatCopy) => number][] = [
  ['resolution', (copy) => pixels(copy)],
  ['original', (copy) => (copy.isForwarded ? 0 : 1)],
  ['folder', (copy) => (isTemporaryFolder(copy.path) ? 0 : 1)],
  ['date', (copy) => (copy.hasFileDate ? 1 : 0)],
  ['raw', (copy) => (copy.hasRaw ? 1 : 0)],
  ['motion', (copy) => (copy.hasMotion ? 1 : 0)],
  ['data', (copy) => dataCount(copy)],
  ['name', hasNameDate],
  ['viewers', (copy) => copy.viewers],
  ['size', (copy) => copy.size],
];

const getCriteria = (copies: RepeatCopy[], kind: RepeatKind) => {
  // Being forwarded only matters when it spoiled the picture
  const criteria = CRITERIA.filter(([reason]) => kind !== 'identical' || reason !== 'original');
  if (copies.some(({ hasFileDate }) => hasFileDate)) {
    return criteria;
  }
  // The name is the only place with the date: it goes before the folder, because the photo can be moved
  const others = criteria.filter(([reason]) => reason !== 'name');
  const index = others.findIndex(([reason]) => reason === 'folder');
  return others.toSpliced(index, 0, ['name', hasNameDate]);
};

export const suggestCopy = (copies: RepeatCopy[], kind: RepeatKind): { id: string; reasons: RepeatReason[] } => {
  const criteria = getCriteria(copies, kind);
  const [best] = copies.toSorted((a, b) => {
    for (const [, score] of criteria) {
      const difference = score(b) - score(a);
      if (difference !== 0) {
        return difference;
      }
    }
    return a.path.localeCompare(b.path);
  });
  const others = copies.filter(({ id }) => id !== best.id);
  const reasons = criteria
    .filter(
      ([, score]) =>
        others.some((copy) => score(copy) < score(best)) && others.every((copy) => score(copy) <= score(best)),
    )
    .map(([reason]) => reason);
  return { id: best.id, reasons };
};

type FieldValues = Pick<
  RepeatCopy,
  'id' | 'hasFileDate' | 'dateTimeOriginal' | 'timeZone' | 'latitude' | 'longitude' | 'description' | 'rating'
>;

const FIELD_VALUES: Record<RepeatField, (copy: FieldValues) => string | null> = {
  dateTimeOriginal: ({ hasFileDate, dateTimeOriginal }) =>
    hasFileDate && dateTimeOriginal ? new Date(dateTimeOriginal).toISOString() : null,
  location: ({ latitude, longitude }) =>
    latitude === null || longitude === null ? null : `${latitude.toFixed(5)},${longitude.toFixed(5)}`,
  description: ({ description }) => description?.trim() || null,
  rating: ({ rating }) => (rating ? String(rating) : null),
};

/** Fields where the copies say different things, so the administrator has to choose */
export const getConflicts = (copies: FieldValues[]): RepeatField[] =>
  REPEAT_FIELDS.filter(
    (field) => new Set(copies.map((copy) => FIELD_VALUES[field](copy)).filter((value) => value !== null)).size > 1,
  );

/** For each field, the copy whose value has to be written on the kept one */
export const planFields = (
  keep: FieldValues,
  removed: FieldValues[],
  chosen: Partial<Record<RepeatField, string>>,
): Partial<Record<RepeatField, string>> => {
  const plan: Partial<Record<RepeatField, string>> = {};
  for (const field of REPEAT_FIELDS) {
    const getValue = FIELD_VALUES[field];
    const wanted = removed.find(({ id }) => id === chosen[field]);
    const isChosen = !!wanted && getValue(wanted) !== null;
    if (!isChosen && (chosen[field] === keep.id || getValue(keep) !== null)) {
      continue;
    }
    const source = isChosen ? wanted : removed.find((copy) => getValue(copy) !== null);
    if (source && getValue(source) !== getValue(keep)) {
      plan[field] = source.id;
    }
  }
  return plan;
};

type DatedCopy = Pick<RepeatCopy, 'path' | 'hasFileDate' | 'dateTimeOriginal'>;

/** The date in the name of a removed copy, when it would be lost. The real date of any copy goes first */
export const planNameDate = (keep: DatedCopy, removed: DatedCopy[]): string | null => {
  if (getNameDate(keep.path) || [keep, ...removed].some(({ hasFileDate }) => hasFileDate)) {
    return null;
  }
  const date = removed.map(({ path }) => getNameDate(path)).find((value) => value !== null);
  if (!date) {
    return null;
  }
  // The date of the file already says the same day, with its time
  const difference = keep.dateTimeOriginal ? Date.parse(keep.dateTimeOriginal) - Date.parse(date) : Infinity;
  return Math.abs(difference) < 14 * 60 * 60 * 1000 ? null : date;
};

export type RepeatFace = {
  id: string;
  assetId: string;
  personGroupId: string | null;
  name: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  imageWidth: number;
  imageHeight: number;
};

const toBox = ({ x1, y1, x2, y2, imageWidth, imageHeight }: RepeatFace) => ({
  x1: x1 / imageWidth,
  y1: y1 / imageHeight,
  x2: x2 / imageWidth,
  y2: y2 / imageHeight,
});

const getOverlap = (first: RepeatFace, second: RepeatFace) => {
  const [a, b] = [toBox(first), toBox(second)];
  const width = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const height = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  if (width <= 0 || height <= 0) {
    return 0;
  }
  const shared = width * height;
  const area = (box: typeof a) => (box.x2 - box.x1) * (box.y2 - box.y1);
  return shared / (area(a) + area(b) - shared);
};

export type FacePlan = {
  assign: { faceId: string; previous: string | null; personGroupId: string }[];
  copy: RepeatFace[];
};

/**
Named faces that only the removed copies have. A name already on the kept photo is never replaced, nor repeated on the
same face when the person was created twice
*/
export const planFaces = (kept: RepeatFace[], removed: RepeatFace[]): FacePlan => {
  const plan: FacePlan = { assign: [], copy: [] };
  const present = new Set(kept.filter(({ name }) => name).map(({ personGroupId }) => personGroupId));
  const used = new Set<string>();
  for (const face of removed) {
    if (!face.name || !face.personGroupId || present.has(face.personGroupId)) {
      continue;
    }
    if (kept.some((candidate) => candidate.name === face.name && getOverlap(face, candidate) > 0)) {
      continue;
    }
    const [match] = kept
      .map((candidate) => ({ candidate, overlap: getOverlap(face, candidate) }))
      .filter(({ candidate, overlap }) => overlap >= 0.4 && !used.has(candidate.id))
      .toSorted((a, b) => b.overlap - a.overlap);
    if (match?.candidate.name) {
      continue;
    }
    present.add(face.personGroupId);
    if (match) {
      used.add(match.candidate.id);
      plan.assign.push({
        faceId: match.candidate.id,
        previous: match.candidate.personGroupId,
        personGroupId: face.personGroupId,
      });
    } else {
      plan.copy.push(face);
    }
  }
  return plan;
};

export type RemovedFile = { from: string; to: string };

export type RemovedCopy = {
  id: string;
  libraryId: string;
  path: string;
  sidecarPath: string | null;
  files: RemovedFile[];
};

export type RepeatItem = {
  keepId: string;
  removed: RemovedCopy[];
  fields: RepeatField[];
  /** The date was not set by hand before, so undoing must not leave it as if it was */
  isDateFree?: boolean;
  tags: string[];
  assigned: FacePlan['assign'];
  copiedFaces: string[];
  albums: string[];
};

export type RepeatBody = { folder: string; trash: string; items: RepeatItem[]; batch?: string };

export type RepeatChoice = {
  keepId: string;
  removeIds: string[];
  values: Partial<Record<RepeatField, string>>;
  folderOf?: string;
};

export const parseChoices = (body: unknown): RepeatChoice[] => {
  const { choices } = (body ?? {}) as { choices?: unknown };
  if (!Array.isArray(choices) || choices.length === 0 || choices.length > 50) {
    throw new TypeError('Expected between 1 and 50 groups of repeated photos');
  }
  const seen = new Set<string>();
  return choices.map((choice) => {
    const { keepId, removeIds, values = {}, folderOf } = (choice ?? {}) as Record<string, unknown>;
    if (
      typeof keepId !== 'string' ||
      !Array.isArray(removeIds) ||
      removeIds.length === 0 ||
      removeIds.some((id) => typeof id !== 'string') ||
      typeof values !== 'object' ||
      values === null ||
      (folderOf !== undefined && (typeof folderOf !== 'string' || ![keepId, ...removeIds].includes(folderOf)))
    ) {
      throw new TypeError('Expected the photo to keep and the ones to remove');
    }
    const ids = [keepId, ...(removeIds as string[])];
    if (new Set(ids).size !== ids.length || ids.some((id) => seen.has(id))) {
      throw new TypeError('A photo cannot be in the list twice');
    }
    for (const id of ids) {
      seen.add(id);
    }
    const chosen: RepeatChoice['values'] = {};
    for (const field of REPEAT_FIELDS) {
      const value = (values as Record<string, unknown>)[field];
      if (typeof value === 'string' && ids.includes(value)) {
        chosen[field] = value;
      }
    }
    return { keepId, removeIds: removeIds as string[], values: chosen, folderOf };
  });
};

/** Name that several requests share, so that all of them can be undone at once */
export const parseBatch = (body: unknown): string | undefined => {
  const { batch } = (body ?? {}) as { batch?: unknown };
  if (batch !== undefined && (typeof batch !== 'string' || !/^[\w-]{1,64}$/.test(batch))) {
    throw new TypeError('The name of the batch is not valid');
  }
  return batch;
};

export const TRASH_DAYS = 30;

export const toTrashName = (at: string) => at.replaceAll(/[^\dA-Za-z]/g, '');

/** Folders of the repeats trash are named after the moment of the change, such as 20261223T093400000Z */
export const isExpiredTrash = (name: string, now: Date) => {
  const parts = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/.exec(name);
  if (!parts) {
    return false;
  }
  const [year, month, day, hours, minutes, seconds, ms] = parts.slice(1).map(Number);
  const at = Date.UTC(year, month - 1, day, hours, minutes, seconds, ms);
  return now.getTime() - at > TRASH_DAYS * 24 * 60 * 60 * 1000;
};
