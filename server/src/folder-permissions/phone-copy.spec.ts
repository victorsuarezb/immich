import { describe, expect, it } from 'vitest';
import { findPhoneOriginals, planPhoneFiles } from 'src/folder-permissions/phone-copy.js';

const asset = (
  originalFileName: string,
  originalPath = `/data/library/Victor/2026/2026-12-24/${originalFileName}`,
) => ({
  id: 'a',
  originalPath,
  originalFileName,
  livePhotoVideoId: null,
});

describe('planPhoneFiles', () => {
  it('keeps the name the photo had on the phone', () => {
    expect(planPhoneFiles(asset('IMG_1234.HEIC'), undefined, new Set())).toEqual([
      { source: '/data/library/Victor/2026/2026-12-24/IMG_1234.HEIC', name: 'IMG_1234.HEIC' },
    ]);
  });

  it('does not overwrite a file that is already in the folder', () => {
    const taken = new Set(['img_1234.heic']);

    expect(planPhoneFiles(asset('IMG_1234.HEIC'), undefined, taken)[0].name).toBe('IMG_1234 (2).HEIC');
    expect(taken.has('IMG_1234 (2).HEIC')).toBe(true);
  });

  it('uses the extension of the stored file', () => {
    const files = planPhoneFiles(asset('IMG_1234', '/data/upload/u/ab/cd/0f9e.jpg'), undefined, new Set());

    expect(files[0].name).toBe('IMG_1234.jpg');
  });

  it('cleans names that cannot be used on the NAS', () => {
    expect(planPhoneFiles(asset('a:b?.jpg'), undefined, new Set())[0].name).toBe('a_b_.jpg');
  });

  it('copies the video of a live photo next to it with the same name', () => {
    const files = planPhoneFiles(
      asset('IMG_1234.HEIC'),
      { originalPath: '/data/library/Victor/2026/2026-12-24/IMG_1234.MOV' },
      new Set(['IMG_1234.HEIC']),
    );

    expect(files.map(({ name }) => name)).toEqual(['IMG_1234 (2).HEIC', 'IMG_1234 (2).MOV']);
  });
});

describe('findPhoneOriginals', () => {
  it('finds the latest photo of the phone behind each copy', () => {
    const changes = [
      { body: { folder: 'Familia', copies: [{ id: 'old', files: ['Familia/a.heic', 'Familia/a.mov'] }] } },
      { body: { rating: 5 } },
      { body: { folder: 'Familia', copies: [{ id: 'new', files: ['Familia/a.heic'] }] } },
      { body: { folder: 'Viajes', copies: [{ id: 'other', files: ['Viajes/b.jpg'] }] } },
    ];

    const originals = findPhoneOriginals(changes, '/mnt/nas', ['/mnt/nas/Familia/a.heic', '/mnt/nas/Familia/a.mov']);

    expect([...originals]).toEqual([['/mnt/nas/Familia/a.heic', 'new']]);
  });
});
