import { posix } from 'node:path';
import { getFreeFileName, toFileName } from 'src/folder-permissions/contributions.js';

export const PHONE_COPY_METHOD = 'PHONE_COPY';

export type PhoneAsset = {
  id: string;
  originalPath: string;
  originalFileName: string;
  livePhotoVideoId: string | null;
};

export type PhoneFile = { source: string; name: string };

export type PhoneCopy = { id: string; files: string[] };

export type PhoneCopyBody = { folder: string; copies: PhoneCopy[] };

const withExtension = (name: string, path: string) => {
  const extension = posix.extname(path);
  const current = posix.extname(name);
  if (!extension || current.toLowerCase() === extension.toLowerCase()) {
    return name;
  }
  return `${current ? name.slice(0, -current.length) : name}${extension}`;
};

export const planPhoneFiles = (
  asset: PhoneAsset,
  motion: { originalPath: string } | undefined,
  taken: Set<string>,
): PhoneFile[] => {
  const name = getFreeFileName(withExtension(toFileName(asset.originalFileName), asset.originalPath), taken);
  taken.add(name);
  const files = [{ source: asset.originalPath, name }];
  if (motion) {
    const stem = name.slice(0, name.length - posix.extname(name).length);
    const motionName = getFreeFileName(`${stem}${posix.extname(motion.originalPath)}`, taken);
    taken.add(motionName);
    files.push({ source: motion.originalPath, name: motionName });
  }
  return files;
};

export const findPhoneOriginals = (
  changes: { body: Record<string, unknown> }[],
  root: string,
  paths: string[],
): Map<string, string> => {
  const wanted = new Set(paths);
  const originals = new Map<string, string>();
  for (const { body } of changes) {
    if (!Array.isArray(body?.copies)) {
      continue;
    }
    for (const { id, files } of body.copies as PhoneCopy[]) {
      const path = posix.join(root, files[0]);
      if (wanted.has(path)) {
        originals.set(path, id);
      }
    }
  }
  return originals;
};
