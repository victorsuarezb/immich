import { extname, posix } from 'node:path';
import type { ChangeSummary } from 'src/folder-permissions/change-log.js';
import { getFreeFileName } from 'src/folder-permissions/contributions.js';
import type { CoverChange } from 'src/folder-permissions/deletion.js';
import type { RemovedCopy, RepeatItem } from 'src/folder-permissions/repeats.js';
import type { Box } from 'src/folder-permissions/rotation.js';

export const REPLACE_METHOD = 'REPLACE';
export const RENAME_METHOD = 'RENAME';

export const MAX_REPLACEMENTS = 50;

/** Turns a position in the old photo, from 0 to 1 as it is shown, into the same place of the new one */
export type FrameMatrix = [[number, number, number], [number, number, number]];

export type OldPhoto = { path: string; matrix: FrameMatrix };

/**
The first old photo is the one that is replaced. The others are more copies of it, which are set aside. `folder` is
where the new photo has to end, in the folder of the old one if it is not there
*/
export type ReplacementRequest = { newPath: string; old: OldPhoto[]; folder?: string };

export type ReplacementProblem =
  'missing-new' | 'missing-old' | 'ambiguous' | 'format' | 'edited' | 'smaller' | 'failed';

export type FaceState = Box & { id: string; deletedAt: string | null };

export type PhotoState = {
  width: number | null;
  height: number | null;
  exifImageWidth: number | null;
  exifImageHeight: number | null;
  orientation: string | null;
};

export type FeaturedFace = { ownerId: string; personGroupId: string; from: string; to: string };

export type ReplacementItem = Pick<RepeatItem, 'tags' | 'assigned' | 'copiedFaces' | 'albums'> & {
  id: string;
  path: string;
  matrix: FrameMatrix;
  photo: PhotoState;
  mtimeMs: number;
  lockedProperties: string[];
  /** The name that Immich showed. The first replacements did not change it, and do not have it */
  fileName?: string;
  /** The replaced file and its .xmp, out of the folders */
  file: string;
  sidecar: string | null;
  faces: FaceState[];
  /** Faces that the new photo does not show */
  lost: string[];
  featured: FeaturedFace[];
  covers: CoverChange[];
  removed: RemovedCopy[];
  /** What was written on the photo, to tell it from what people edit later */
  written: Record<string, unknown>;
};

/** A new photo that was already in its folder. It only got what the old ones had and it did not */
export type KeptItem = RepeatItem & { path: string; featured: FeaturedFace[]; covers: CoverChange[] };

export type ReplacementBody = { batch: string; items: (ReplacementItem | KeptItem)[]; assetIds: string[] };

export const isKeptItem = (item: ReplacementItem | KeptItem): item is KeptItem => 'keepId' in item;

export type RenameStep = { id: string; from: string; to: string; fileName: string };

export type RenameBody = { renames: RenameStep[]; assetIds: string[] };

const isMatrix = (value: unknown): value is FrameMatrix =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((row) => Array.isArray(row) && row.length === 3 && row.every((item) => Number.isFinite(item)));

const getDeterminant = ([[a, b], [c, d]]: FrameMatrix) => a * d - b * c;

const isPath = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && !value.split('/').includes('..');

export const parseReplacements = (body: unknown): ReplacementRequest[] => {
  const { items } = (body ?? {}) as { items?: unknown };
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_REPLACEMENTS) {
    throw new TypeError(`Expected between 1 and ${MAX_REPLACEMENTS} photos to replace`);
  }
  const seen = new Set<string>();
  return items.map((item) => {
    const { newPath, old, folder } = (item ?? {}) as Partial<ReplacementRequest>;
    if (!isPath(newPath) || !Array.isArray(old) || old.length === 0 || old.length > 20) {
      throw new TypeError('Expected the new photo and the old ones');
    }
    if (folder !== undefined && !isPath(folder)) {
      throw new TypeError(`The folder of ${newPath} is not valid`);
    }
    const photos = old.map(({ path, matrix }) => {
      // Smaller than a tenth of the photo, or more than ten times it, is a mistake in the list
      if (!isPath(path)) {
        throw new TypeError('Expected the path of every old photo');
      }
      if (!isMatrix(matrix) || Math.abs(Math.log10(Math.abs(getDeterminant(matrix)))) > 1) {
        throw new TypeError(`The frame of ${path} is not valid`);
      }
      return { path, matrix };
    });
    for (const path of [newPath, ...photos.map((photo) => photo.path)]) {
      const key = normalizePath(path);
      if (seen.has(key)) {
        throw new TypeError(`${path} is in the list twice`);
      }
      seen.add(key);
    }
    return { newPath, old: photos, ...(folder && { folder }) };
  });
};

/** A Mac may write accents as two characters */
const normalizePath = (path: string) => path.normalize('NFC').replaceAll(/^\/+|\/+$/g, '');

/**
Where the photo ends, and whether the new one stays: it was already in that folder or in one above it, so people may
have worked on it. Otherwise it takes the place of the old one
*/
export const getDestination = (
  { newPath, folder = '' }: ReplacementRequest,
  freshPath: string,
  oldPath: string,
): { stays: boolean; folder: string } => {
  const [current, wanted] = [posix.dirname(normalizePath(newPath)), normalizePath(folder)];
  const oldFolder = posix.dirname(oldPath);
  if (wanted !== current && !wanted.startsWith(`${current}/`)) {
    return { stays: false, folder: oldFolder };
  }
  const isWithOld = wanted !== current && oldFolder.normalize('NFC').endsWith(`/${wanted}`);
  return { stays: true, folder: isWithOld ? oldFolder : posix.dirname(freshPath) };
};

/** Finds photos by the end of their path, because the list was made with the folders seen from another computer */
export const createPathFinder = <T extends { path: string }>(files: T[]) => {
  const byName = new Map<string, T[]>();
  for (const file of files) {
    const name = posix.basename(file.path).normalize('NFC');
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
  return (path: string): T[] => {
    const wanted = normalizePath(path);
    const matches = byName.get(posix.basename(wanted)) ?? [];
    return matches.filter((file) => file.path.normalize('NFC').endsWith(`/${wanted}`));
  };
};

export const hasSameFormat = (a: string, b: string) => {
  const [first, second] = [a, b].map((path) => extname(path).toLowerCase().replace('.jpeg', '.jpg'));
  return first === second && ['.jpg', '.png', '.tif', '.tiff', '.heic', '.heif'].includes(first);
};

/** A name for a photo in its folder. A .xmp without its photo keeps the name taken, or its data would pass to this one */
export const getNewName = (wanted: string, current: string, names: string[]) => {
  const taken = new Set<string>();
  for (const name of names) {
    for (const file of [name, name.replace(/\.xmp$/i, '')]) {
      if (file !== current) {
        taken.add(file);
      }
    }
  }
  return getFreeFileName(wanted, taken);
};

/** The name of the better file, which is set aside after the other copies */
export const getBetterName = ({ path, removed }: Pick<ReplacementItem, 'path' | 'removed'>) => {
  const better = removed.findLast((copy) => hasSameFormat(copy.path, path));
  return better && posix.basename(better.path);
};

/** Photos that were replaced when they still kept the name of the old file */
export const getUnnamed = (changes: Pick<ChangeSummary, 'method' | 'body' | 'undone'>[]) => {
  const wanted = new Map<string, string>();
  for (const { method, body, undone } of changes) {
    if (undone) {
      continue;
    }
    if (method === REPLACE_METHOD) {
      for (const item of (body as ReplacementBody).items) {
        if (isKeptItem(item)) {
          continue;
        }
        const name = item.fileName === undefined ? getBetterName(item) : undefined;
        if (name) {
          wanted.set(item.id, name);
        } else {
          wanted.delete(item.id);
        }
      }
    }
    if (method === RENAME_METHOD) {
      for (const { id } of (body as RenameBody).renames) {
        wanted.delete(id);
      }
    }
  }
  return wanted;
};

export const applyMatrix = ([[a, b, c], [d, e, f]]: FrameMatrix, x: number, y: number) =>
  [a * x + b * y + c, d * x + e * y + f] as const;

export const invertMatrix = (matrix: FrameMatrix): FrameMatrix => {
  const [[a, b, c], [d, e, f]] = matrix;
  const determinant = getDeterminant(matrix);
  return [
    [e / determinant, -b / determinant, (b * f - c * e) / determinant],
    [-d / determinant, a / determinant, (c * d - a * f) / determinant],
  ];
};

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export type Frame = { width: number; height: number };

/** Moves a face to its place in a photo with another frame. Nothing when most of it was left out */
export const moveBox = (box: Box, matrix: FrameMatrix, { width, height }: Frame): Box | null => {
  const [left, right] = [box.x1 / box.imageWidth, box.x2 / box.imageWidth];
  const [top, bottom] = [box.y1 / box.imageHeight, box.y2 / box.imageHeight];
  const corners = [
    applyMatrix(matrix, left, top),
    applyMatrix(matrix, right, top),
    applyMatrix(matrix, right, bottom),
    applyMatrix(matrix, left, bottom),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const [x1, x2] = [Math.min(...xs), Math.max(...xs)];
  const [y1, y2] = [Math.min(...ys), Math.max(...ys)];
  const seen = (clamp(x2) - clamp(x1)) * (clamp(y2) - clamp(y1));
  if (!(seen > 0.4 * (x2 - x1) * (y2 - y1))) {
    return null;
  }
  return {
    x1: Math.round(clamp(x1) * width),
    y1: Math.round(clamp(y1) * height),
    x2: Math.round(clamp(x2) * width),
    y2: Math.round(clamp(y2) * height),
    imageWidth: width,
    imageHeight: height,
  };
};

export const moveFaces = <T extends Box>(faces: T[], matrix: FrameMatrix, frame: Frame) => {
  const moved: T[] = [];
  const lost: T[] = [];
  for (const face of faces) {
    const box = face.imageWidth > 0 && face.imageHeight > 0 ? moveBox(face, matrix, frame) : null;
    if (box) {
      moved.push({ ...face, ...box });
    } else {
      lost.push(face);
    }
  }
  return { moved, lost };
};

export const IDENTITY: FrameMatrix = [
  [1, 0, 0],
  [0, 1, 0],
];

/**
How much two small grey squares look alike once their frames match, from -1 to 1. Colours and contrast do not count,
because an old scan has others
*/
export const getLikeness = (before: Uint8Array, after: Uint8Array, matrix: FrameMatrix): number => {
  const size = Math.round(Math.sqrt(before.length));
  const pairs: [number, number][] = [];
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const [x, y] = applyMatrix(matrix, (column + 0.5) / size, (row + 0.5) / size);
      const [toColumn, toRow] = [Math.floor(x * size), Math.floor(y * size)];
      if (toColumn >= 0 && toColumn < size && toRow >= 0 && toRow < size) {
        pairs.push([before[row * size + column], after[toRow * size + toColumn]]);
      }
    }
  }
  if (pairs.length < before.length / 4) {
    return 0;
  }
  const mean = (index: 0 | 1) => pairs.reduce((total, pair) => total + pair[index], 0) / pairs.length;
  const [first, second] = [mean(0), mean(1)];
  let shared = 0;
  let firstTotal = 0;
  let secondTotal = 0;
  for (const [a, b] of pairs) {
    shared += (a - first) * (b - second);
    firstTotal += (a - first) ** 2;
    secondTotal += (b - second) ** 2;
  }
  return firstTotal === 0 || secondTotal === 0 ? 0 : shared / Math.sqrt(firstTotal * secondTotal);
};

/** Tags where the date of a scan can be. An old photo without a date must not get the day when it was scanned again */
export const NO_DATE_TAGS: Record<string, null> = Object.fromEntries(
  [
    'EXIF:DateTimeOriginal',
    'EXIF:CreateDate',
    'EXIF:OffsetTimeOriginal',
    'EXIF:OffsetTimeDigitized',
    'EXIF:SubSecTimeOriginal',
    'EXIF:SubSecTimeDigitized',
    'EXIF:GPSDateStamp',
    'EXIF:GPSTimeStamp',
    'IPTC:DateCreated',
    'IPTC:TimeCreated',
    'IPTC:DigitalCreationDate',
    'IPTC:DigitalCreationTime',
    'XMP-exif:DateTimeOriginal',
    'XMP-exif:DateTimeDigitized',
    'XMP-exif:GPSDateTime',
    'XMP-photoshop:DateCreated',
    'XMP-xmp:CreateDate',
  ].map((tag) => [tag, null]),
);
