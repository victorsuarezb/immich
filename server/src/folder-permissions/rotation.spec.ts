import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExifOrientation } from 'src/enum.js';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import { toStoredRegion } from 'src/folder-permissions/file-metadata.js';
import { hashImageContent } from 'src/folder-permissions/image-content.js';
import {
  ROTATION_TAGS,
  RotationAngle,
  UnsupportedRotationError,
  getOppositeAngle,
  getOverlap,
  planImageRotation,
  rotateBox,
  rotateOrientation,
  rotateVideoFile,
} from 'src/folder-permissions/rotation.js';
import { TINY_JPEG, TINY_MP4 } from 'test/fixtures/folder-rotation.stub.js';

const angles: RotationAngle[] = [90, 180, 270];
const orientations = [1, 2, 3, 4, 5, 6, 7, 8] as ExifOrientation[];
const box = { x1: 10, y1: 20, x2: 40, y2: 60, imageWidth: 400, imageHeight: 300 };

const toStored = ({ x1, y1, x2, y2, imageWidth: w, imageHeight: h }: typeof box, orientation: number) =>
  toStoredRegion({ x: (x1 + x2) / 2 / w, y: (y1 + y2) / 2 / h, w: (x2 - x1) / w, h: (y2 - y1) / h }, orientation);

describe('rotateOrientation', () => {
  it('turns the photo as it is shown', () => {
    expect(orientations.map((value) => rotateOrientation(value, 90))).toEqual([6, 7, 8, 5, 2, 3, 4, 1]);
    expect(rotateOrientation(null, 270)).toBe(ExifOrientation.Rotate270CW);
    expect(rotateOrientation('6', 90)).toBe(ExifOrientation.Rotate180);
  });

  it('comes back when it is undone', () => {
    for (const orientation of orientations) {
      for (const angle of angles) {
        expect(rotateOrientation(rotateOrientation(orientation, angle), getOppositeAngle(angle))).toBe(orientation);
      }
    }
  });
});

describe('rotateBox', () => {
  it('turns a face with its photo', () => {
    expect(rotateBox(box, 90)).toEqual({ x1: 240, y1: 10, x2: 280, y2: 40, imageWidth: 300, imageHeight: 400 });
    expect(rotateBox(box, 270)).toEqual({ x1: 20, y1: 360, x2: 60, y2: 390, imageWidth: 300, imageHeight: 400 });
    expect(rotateBox(rotateBox(box, 90), 270)).toEqual(box);
  });

  it('leaves the faces written in the file where they were, whatever the orientation', () => {
    for (const orientation of orientations) {
      const before = toStored(box, orientation);
      for (const angle of angles) {
        const after = toStored(rotateBox(box, angle), rotateOrientation(orientation, angle));
        for (const key of ['x', 'y', 'w', 'h'] as const) {
          expect(after[key]).toBeCloseTo(before[key], 9);
        }
      }
    }
  });
});

describe('getOverlap', () => {
  it('compares faces measured on images of different sizes', () => {
    const half = { x1: 5, y1: 10, x2: 20, y2: 30, imageWidth: 200, imageHeight: 150 };
    expect(getOverlap(box, half)).toBeCloseTo(1);
    expect(getOverlap(box, { ...box, x1: 200, x2: 230 })).toBe(0);
  });
});

describe('planImageRotation', () => {
  it('changes both marks of a HEIC file only when they said the same', () => {
    const heic = { 'File:FileType': 'HEIC', 'QuickTime:Rotation': [3, 3] };
    expect(planImageRotation({ ...heic, 'IFD0:Orientation': 6 }, 90)).toEqual({
      orientation: 3,
      tags: { 'QuickTime:Rotation#': 2, 'IFD0:Orientation#': 3 },
    });
    expect(planImageRotation({ ...heic, 'IFD0:Orientation': 1 }, 270)).toEqual({
      orientation: 1,
      tags: { 'QuickTime:Rotation#': 0 },
    });
  });

  it('refuses what it cannot rotate for sure', () => {
    for (const tags of [
      { 'File:FileType': 'HEIC' },
      { 'File:FileType': 'HEIC', 'QuickTime:Rotation': [0, 3] },
      { 'File:FileType': 'HEIC', 'QuickTime:Rotation': 0, 'QuickTime:Mirroring': 1 },
      { 'File:FileType': 'ARW', 'IFD0:Orientation': 1 },
      { 'File:FileType': 'WEBP' },
      { 'File:FileType': 'GIF' },
      { 'File:FileType': 'JPEG', 'XMP-GPano:ProjectionType': 'equirectangular' },
    ]) {
      expect(() => planImageRotation(tags, 90)).toThrow(UnsupportedRotationError);
    }
  });
});

describe('files', () => {
  let folder: string;
  const exif = new FolderExifRepository();

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'folder-rotation-'));
  });

  afterAll(async () => {
    await exif.end();
    await rm(folder, { recursive: true, force: true });
  });

  it('rotates a photo without touching its image, also where Lightroom wrote the orientation', async () => {
    const file = join(folder, 'photo.jpg');
    await writeFile(file, Buffer.from(TINY_JPEG, 'base64'));
    const image = await hashImageContent(file);
    const rotate = async () => {
      const plan = planImageRotation(await exif.read(file, ROTATION_TAGS), 90);
      await exif.write(file, plan.tags);
      return exif.read(file, ROTATION_TAGS);
    };

    await expect(rotate()).resolves.toMatchObject({ 'IFD0:Orientation': 6 });
    await exif.write(file, { 'XMP-tiff:Orientation#': 6 });
    await expect(rotate()).resolves.toMatchObject({ 'IFD0:Orientation': 3, 'XMP-tiff:Orientation': 3 });
    await expect(hashImageContent(file)).resolves.toBe(image);
  });

  it('rotates a video in place and leaves it as it was when undone', async () => {
    const file = join(folder, 'video.mp4');
    const original = Buffer.from(TINY_MP4, 'base64');
    await writeFile(file, original);
    const matrix = async () => {
      const tags = await exif.read(file, ['Track1:MatrixStructure']);
      return tags['Track1:MatrixStructure'];
    };

    await expect(rotateVideoFile(file, 90, { dryRun: true })).resolves.toEqual({ orientation: 6 });
    await expect(readFile(file)).resolves.toEqual(original);

    await expect(rotateVideoFile(file, 90)).resolves.toEqual({ orientation: 6 });
    await expect(matrix()).resolves.toBe('0 1 0 -1 0 0 16 0 1');
    const rotated = await readFile(file);
    expect(rotated.length).toBe(original.length);
    expect(rotated.filter((byte, index) => byte !== original[index]).length).toBeLessThanOrEqual(36);

    await expect(rotateVideoFile(file, 90)).resolves.toEqual({ orientation: 3 });
    await expect(matrix()).resolves.toBe('-1 0 0 0 -1 0 16 16 1');
    await expect(rotateVideoFile(file, 180)).resolves.toEqual({ orientation: 1 });
    await expect(readFile(file)).resolves.toEqual(original);
  });

  it('leaves alone the videos that do not say how to show them', async () => {
    const file = join(folder, 'video.avi');
    await writeFile(file, 'RIFF....AVI LIST');
    const copy = join(folder, 'copy.avi');
    await copyFile(file, copy);
    await expect(rotateVideoFile(file, 90)).rejects.toThrow(UnsupportedRotationError);
    await expect(readFile(file)).resolves.toEqual(await readFile(copy));
    await writeFile(file, '');
    await expect(rotateVideoFile(file, 90)).rejects.toThrow(UnsupportedRotationError);
    await expect(stat(file)).resolves.toMatchObject({ size: 0 });
  });
});
