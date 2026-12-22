import { posix } from 'node:path';
import { mimeTypes } from 'src/utils/mime-types.js';

const RAW_EXTENSIONS = Object.keys(mimeTypes.raw)
  .filter((extension) => extension !== '.psd')
  .toSorted();

export const RAW_EXCLUSION_PATTERN = `**/*.{${RAW_EXTENSIONS.map((extension) => extension.slice(1)).join(',')}}`;

export const isRawFile = (path: string) => RAW_EXTENSIONS.includes(posix.extname(path).toLowerCase());

export const hasRawSibling = (path: string, names: string[]) =>
  names.some((name) => isRawFile(name) && posix.parse(name).name === posix.parse(path).name);
