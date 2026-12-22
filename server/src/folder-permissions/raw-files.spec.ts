import { walkOrdered } from '@immich/walkrs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RAW_EXCLUSION_PATTERN, isRawFile, isRawSidecar } from 'src/folder-permissions/raw-files.js';
import { mimeTypes } from 'src/utils/mime-types.js';

describe('RAW files', () => {
  it('are left out of a library scan whatever the case of their extension', async () => {
    const root = await mkdtemp(join(tmpdir(), 'raw-'));
    await mkdir(join(root, 'Bodas'));
    for (const name of ['a.ARW', 'a.jpg', 'b.Cr2', 'c.dng', 'd.TIF', 'e.arw.jpg', 'arw.JPG', 'f.mp4']) {
      await writeFile(join(root, 'Bodas', name), '');
    }

    const found: string[] = [];
    for await (const { files } of walkOrdered({
      paths: [root],
      exclusionPatterns: [RAW_EXCLUSION_PATTERN],
      includeHidden: false,
      extensions: mimeTypes.getSupportedFileExtensions(),
    })) {
      found.push(...files.map((file) => posix.basename(file)));
    }
    await rm(root, { recursive: true });

    expect(found.toSorted()).toEqual(['a.jpg', 'arw.JPG', 'd.TIF', 'e.arw.jpg', 'f.mp4']);
  });

  it('are recognised by their extension, without counting Photoshop files', () => {
    expect(isRawFile('/mnt/nas/a.ARW')).toBe(true);
    expect(isRawFile('/mnt/nas/a.psd')).toBe(false);
    expect(isRawFile('/mnt/nas/arw')).toBe(false);
  });

  it('own the sidecar without the extension of the photo', () => {
    expect(isRawSidecar('/mnt/nas/boda.xmp', '/mnt/nas/boda.jpg')).toBe(true);
    expect(isRawSidecar('/mnt/nas/boda.jpg.xmp', '/mnt/nas/boda.jpg')).toBe(false);
    expect(isRawSidecar('/mnt/nas/boda.xmp', '/mnt/nas/boda.ARW')).toBe(false);
  });
});
