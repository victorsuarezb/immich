import { describe, expect, it } from 'vitest';
import {
  getDownloadArchiveName,
  getDownloadEntries,
  getDownloadFolder,
  planDownloadArchives,
} from 'src/folder-permissions/download.js';

const root = '/mnt/nas';

const file = (id: string, originalPath: string, size: number | null = 10, sidecarPath: string | null = null) => ({
  id,
  originalPath,
  sidecarPath,
  size,
});

describe('getDownloadFolder', () => {
  it('turns a folder of the Folders view into a path inside the archive', () => {
    expect(getDownloadFolder(root, '')).toBe('/mnt/nas');
    expect(getDownloadFolder(root, 'Familia/Navidad 1980')).toBe('/mnt/nas/Familia/Navidad 1980');
    expect(getDownloadFolder(root, 'Familia/')).toBe('/mnt/nas/Familia');
  });

  it('refuses folders outside the archive', () => {
    expect(getDownloadFolder(root, '../etc')).toBeNull();
    expect(getDownloadFolder(root, 'Familia/../../etc')).toBeNull();
    expect(getDownloadFolder(root, '/data/upload/user')).toBeNull();
  });
});

describe('getDownloadArchiveName', () => {
  it('names the archive after the folder', () => {
    expect(getDownloadArchiveName(root, '/mnt/nas')).toBe('nas');
    expect(getDownloadArchiveName(root, '/mnt/nas/Familia/Navidad 1980')).toBe('Familia - Navidad 1980');
    expect(getDownloadArchiveName('/', '/')).toBe('archivo');
  });
});

describe('planDownloadArchives', () => {
  it('keeps everything in one archive when it fits', () => {
    expect(planDownloadArchives([file('b', '/mnt/nas/B/1.jpg'), file('a', '/mnt/nas/A/1.jpg', null)], 100)).toEqual({
      totalSize: 10,
      archives: [{ size: 10, assetIds: ['a', 'b'] }],
    });
  });

  it('splits in folder order without going over the limit', () => {
    const files = [
      file('c', '/mnt/nas/B/2.jpg', 40),
      file('a', '/mnt/nas/A/1.jpg', 40),
      file('b', '/mnt/nas/B/1.jpg', 40),
      file('d', '/mnt/nas/C/huge.mp4', 500),
    ];

    expect(planDownloadArchives(files, 100)).toEqual({
      totalSize: 620,
      archives: [
        { size: 80, assetIds: ['a', 'b'] },
        { size: 40, assetIds: ['c'] },
        { size: 500, assetIds: ['d'] },
      ],
    });
  });

  it('returns no archives for an empty folder', () => {
    expect(planDownloadArchives([])).toEqual({ totalSize: 0, archives: [] });
  });
});

describe('getDownloadEntries', () => {
  it('keeps the folders of the archive and adds the sidecars', () => {
    const files = [
      file('b', '/mnt/nas/Familia/Navidad 1980/IMG_2.CR2', 10, '/mnt/nas/Familia/Navidad 1980/IMG_2.CR2.xmp'),
      file('a', '/mnt/nas/Familia/boda.jpg'),
      file('c', '/data/upload/user/elsewhere.jpg'),
    ];

    expect(getDownloadEntries(root, files)).toEqual([
      { source: '/mnt/nas/Familia/boda.jpg', name: 'Familia/boda.jpg' },
      { source: '/mnt/nas/Familia/Navidad 1980/IMG_2.CR2', name: 'Familia/Navidad 1980/IMG_2.CR2' },
      { source: '/mnt/nas/Familia/Navidad 1980/IMG_2.CR2.xmp', name: 'Familia/Navidad 1980/IMG_2.CR2.xmp' },
    ]);
  });
});
