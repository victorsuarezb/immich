import { request } from '#lib/folder-permissions/api.ts';

export type FrameMatrix = number[][];

/** The first old photo is the one that is replaced. The others are more copies of it. `folder` is where the new one ends */
export type ReplacementRequest = {
  newPath: string;
  old: { path: string; matrix: FrameMatrix }[];
  folder?: string;
};

export type ReplacementProblem =
  'missing-new' | 'missing-old' | 'ambiguous' | 'format' | 'edited' | 'smaller' | 'failed';

export type ReplacementPhoto = {
  id: string;
  folder: string;
  name: string;
  width: number | null;
  height: number | null;
};

/** What another copy says, when it is something else and is not used */
export type UnusedValue = {
  field: 'dateTimeOriginal' | 'location' | 'description' | 'rating';
  dateTimeOriginal: string | null;
  timeZone: string | null;
  description: string | null;
  rating: number | null;
  latitude: number | null;
  longitude: number | null;
};

export type ReplacementPreview = {
  newPath: string;
  oldPath: string;
  problem?: ReplacementProblem;
  missing: string[];
  fresh?: ReplacementPhoto;
  old?: ReplacementPhoto;
  others: ReplacementPhoto[];
  /** Where the photo will be, and what it will be called */
  folder: string | null;
  name: string | null;
  /** Left, top, right and bottom, from 0 to 1. Some faces are only in one of the photos */
  faces: { name: string; before: number[] | null; after: number[] | null }[];
  addedPeople: string[];
  likeness: number | null;
  date: string | null;
  timeZone: string | null;
  hasDate: boolean;
  description: string | null;
  rating: number | null;
  latitude: number | null;
  longitude: number | null;
  tags: string[];
  unused: UnusedValue[];
};

export type ReplacementResult = {
  replaced: { newPath: string; id: string }[];
  skipped: { newPath: string; reason: ReplacementProblem }[];
};

export const previewReplacements = (items: ReplacementRequest[]) =>
  request<ReplacementPreview[]>('replacement/preview', { method: 'POST', body: JSON.stringify({ items }) });

/** The requests with the same batch are undone together */
export const replacePhotos = (items: ReplacementRequest[], batch: string) =>
  request<ReplacementResult>('replacement', { method: 'POST', body: JSON.stringify({ items, batch }) });

/** A replaced photo that still has the name of the old file */
export type ReplacementRename = { id: string; folder: string; from: string; to: string };

export const getRenames = () => request<ReplacementRename[]>('replacement/names');

export const renameReplaced = () => request<{ renamed: number }>('replacement/names', { method: 'POST' });

type ListedPair = {
  vieja?: unknown;
  nueva?: unknown;
  principal?: unknown;
  matriz_vieja_a_nueva?: unknown;
  carpeta_destino?: unknown;
};

/** Reads the list of pairs, with one line for each old photo */
export const parsePairList = (text: string): ReplacementRequest[] => {
  const content = JSON.parse(text) as ListedPair[] | { parejas?: ListedPair[] };
  const pairs = Array.isArray(content) ? content : content.parejas;
  if (!Array.isArray(pairs) || pairs.length === 0) {
    throw new TypeError('Expected a list of pairs');
  }
  const requests = new Map<string, ReplacementRequest>();
  for (const { vieja, nueva, principal, matriz_vieja_a_nueva: matrix, carpeta_destino: folder } of pairs) {
    if (typeof vieja !== 'string' || typeof nueva !== 'string' || !Array.isArray(matrix)) {
      throw new TypeError('Expected the old photo, the new one and how to go from one to the other');
    }
    const { old } = requests.get(nueva) ?? { old: [] };
    const photo = { path: vieja, matrix: matrix as FrameMatrix };
    requests.set(nueva, {
      newPath: nueva,
      old: principal === true ? [photo, ...old] : [...old, photo],
      ...(typeof folder === 'string' && folder && { folder }),
    });
  }
  return [...requests.values()];
};

/** Under this, the two photos may not be the same */
const MIN_LIKENESS = 0.5;

export const isUnlike = ({ likeness }: ReplacementPreview) => likeness !== null && likeness < MIN_LIKENESS;

export const getLostNames = ({ faces }: ReplacementPreview) =>
  faces.filter(({ after }) => after === null).map(({ name }) => name);

/** An old scan often has the date of its scan, so another date is not a reason to doubt */
export const isDoubtful = (preview: ReplacementPreview) =>
  isUnlike(preview) ||
  getLostNames(preview).length > 0 ||
  preview.unused.some(({ field }) => field !== 'dateTimeOriginal');
