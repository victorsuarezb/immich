import { posix } from 'node:path';
import { isSameOrBelow } from 'src/folder-permissions/permission-table.js';

export type DownloadFile = { id: string; originalPath: string; sidecarPath: string | null; size: number | null };

export type DownloadArchive = { size: number; assetIds: string[] };

export type DownloadEntry = { source: string; name: string };

export const DOWNLOAD_ARCHIVE_SIZE = 4 * 1024 ** 3;

export const MAX_ASSETS_PER_ARCHIVE = 20_000;

const byPath = (a: DownloadFile, b: DownloadFile) => a.originalPath.localeCompare(b.originalPath);

export const planDownloadArchives = (files: DownloadFile[], limit = DOWNLOAD_ARCHIVE_SIZE) => {
  const archives: DownloadArchive[] = [];
  let current: DownloadArchive = { size: 0, assetIds: [] };
  for (const file of files.toSorted(byPath)) {
    const size = file.size ?? 0;
    const full = current.size + size > limit || current.assetIds.length >= MAX_ASSETS_PER_ARCHIVE;
    if (current.assetIds.length > 0 && full) {
      archives.push(current);
      current = { size: 0, assetIds: [] };
    }
    current.assetIds.push(file.id);
    current.size += size;
  }
  if (current.assetIds.length > 0) {
    archives.push(current);
  }
  return { totalSize: archives.reduce((total, { size }) => total + size, 0), archives };
};

export const getDownloadEntries = (root: string, files: DownloadFile[]): DownloadEntry[] => {
  const entries: DownloadEntry[] = [];
  const seen = new Set<string>();
  const add = (source: string | null) => {
    if (!source || source === root || !isSameOrBelow(source, root)) {
      return;
    }
    const name = posix.relative(root, source);
    if (seen.has(name)) {
      return;
    }
    seen.add(name);
    entries.push({ source, name });
  };
  for (const file of files.toSorted(byPath)) {
    add(file.originalPath);
    add(file.sidecarPath);
  }
  return entries;
};

export const getDownloadFolder = (root: string, path: string) => {
  const relative = path.trim().replaceAll(/^\/+|\/+$/g, '');
  if (posix.isAbsolute(path.trim()) && relative) {
    return null;
  }
  const folder = relative ? posix.join(root, relative) : root;
  return isSameOrBelow(folder, root) ? folder : null;
};

export const getDownloadArchiveName = (root: string, folder: string) => {
  const name = folder === root ? posix.basename(root) : posix.relative(root, folder).replaceAll('/', ' - ');
  return name || 'archivo';
};
