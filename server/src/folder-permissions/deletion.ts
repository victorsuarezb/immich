import type { RemovedCopy } from 'src/folder-permissions/repeats.js';

export const DELETE_METHOD = 'DELETE_ASSETS';

export const MAX_DELETION = 1000;

/** The cover of an album before its photo was deleted, and the one that took its place */
export type CoverChange = { albumId: string; from: string; to: string | null };

export type DeletionBody = {
  trash: string;
  batch: string;
  /** The photos that were chosen. The removed files also include the video of motion photos */
  assetIds: string[];
  removed: RemovedCopy[];
  covers: CoverChange[];
};

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export const parseDeletionIds = (body: unknown): string[] => {
  const { assetIds } = (body ?? {}) as { assetIds?: unknown };
  if (
    !Array.isArray(assetIds) ||
    assetIds.length === 0 ||
    assetIds.length > MAX_DELETION ||
    assetIds.some((id) => typeof id !== 'string' || !UUID.test(id))
  ) {
    throw new TypeError(`Expected between 1 and ${MAX_DELETION} photos`);
  }
  return [...new Set(assetIds as string[])];
};
