import { ExifTool } from 'exiftool-vendored';
import { mkdtemp, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import { MetadataTarget, getFieldValues, planFileMetadata } from 'src/folder-permissions/file-metadata.js';
import { exiftoolOptions } from 'src/repositories/metadata.repository.js';

const TINY_MP4 =
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAAm9tZGF0AAACVQYF//9R3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCByMzEwOCAzMWUxOWY5IC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyMyAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTEgZGVibG9jaz0wOi0zOi0zIGFuYWx5c2U9MDowIG1lPWRpYSBzdWJtZT0wIHBzeT0xIHBzeV9yZD0yLjAwOjAuNzAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTI1MCBrZXlpbnRfbWluPTEgc2NlbmVjdXQ9MCBpbnRyYV9yZWZyZXNoPTAgcmM9Y3JmIG1idHJlZT0wIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTAAgAAAAApliIQ6JigACQLgAAAC6G1vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAPoAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAI3dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAPoAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAQAAAAEAAAAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAAD6AAAAAAAAQAAAAABr21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAQAAAAEAAVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAAAVptaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAEac3RibAAAALZzdHNkAAAAAAAAAAEAAACmYXZjMQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAQABAASAAAAEgAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABj//wAAACxhdmNDAULACv/hABVnQsAK2nsBEAAAAwAQAAADACDxImoBAARozg/IAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAEzgAABM4AAAAGHN0dHMAAAAAAAAAAQAAAAEAAEAAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAABAAAAAQAAABRzdHN6AAAAAAAAAmcAAAABAAAAFHN0Y28AAAAAAAAAAQAAADAAAAA9dWR0YQAAADVtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAAhpbHN0';

const TINY_JPEG =
  '/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAAGAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AH//Z';

describe(FolderExifRepository.name, () => {
  let folder: string;
  let file: string;
  const sut = new FolderExifRepository();
  const immich = new ExifTool({ ...exiftoolOptions, geolocation: false });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'folder-metadata-'));
  });

  afterAll(async () => {
    await sut.end();
    await immich.end();
    await rm(folder, { recursive: true, force: true });
  });

  beforeEach(async () => {
    file = join(folder, `photo-${Date.now()}.jpg`);
    await writeFile(file, Buffer.from(TINY_JPEG, 'base64'));
    await utimes(file, new Date('2020-01-01T10:00:00Z'), new Date('2020-01-01T10:00:00Z'));
  });

  const asset = {
    id: 'a1',
    originalPath: '',
    sidecarPath: null,
    description: 'Cumpleaños de la abuela',
    dateTimeOriginal: '1987-06-14T16:30:00.000Z',
    timeZone: 'Europe/Madrid',
    lockedProperties: ['dateTimeOriginal'],
    latitude: 39.47,
    longitude: -0.37,
    rating: 4,
    orientation: null,
    width: 8,
    height: 6,
    tags: ['Viajes/Italia'],
    faces: [{ name: 'Ana García López', x1: 2, y1: 1, x2: 4, y2: 4, imageWidth: 8, imageHeight: 6 }],
  };

  it('writes everything inside the photo and keeps its modification date', async () => {
    const plan = planFileMetadata(getFieldValues(asset), MetadataTarget.Full, undefined);

    await sut.write(file, plan.tags);

    const info = await stat(file);
    expect(info.mtime.toISOString()).toBe('2020-01-01T10:00:00.000Z');
    const tags = (await immich.read(file)) as Record<string, any>;
    expect(tags.ImageDescription).toBe('Cumpleaños de la abuela');
    expect(tags['Caption-Abstract']).toBe('Cumpleaños de la abuela');
    expect(tags.TagsList).toEqual(['Viajes/Italia']);
    expect(tags.Subject).toEqual(['Viajes', 'Italia', 'Ana García López']);
    expect(tags.Rating).toBe(4);
    expect(String(tags.DateTimeOriginal)).toBe('1987-06-14T18:30:00+02:00');
    expect(tags.GPSLatitude).toBeCloseTo(39.47);
    expect(tags.GPSLongitude).toBeCloseTo(-0.37);
    expect(tags.RegionInfo.RegionList[0]).toMatchObject({ Name: 'Ana García López', Type: 'Face' });
    expect(tags.RegionInfoMP.Regions[0].PersonDisplayName).toBe('Ana García López');
  });

  it('reports old keywords and regions, and removes them', async () => {
    const plan = planFileMetadata(getFieldValues(asset), MetadataTarget.Full, undefined);
    await sut.write(file, plan.tags);
    expect(await sut.getExisting(file)).toEqual({ keywords: true, faces: true });

    const empty = { ...asset, tags: [], faces: [] };
    const clear = planFileMetadata(getFieldValues(empty), MetadataTarget.Full, undefined, {
      keywords: true,
      faces: true,
    });
    await sut.write(file, clear.tags);

    expect(await sut.getExisting(file)).toEqual({ keywords: false, faces: false });
  });

  it.each(['jpg', 'mp4'])('ignores embedded json tags in a .%s file', async (extension) => {
    const target = join(folder, `json-${Date.now()}.${extension}`);
    await sut.write(file, { XiaomiSettings: '{"Keywords":"x","RegionInfo":"y"}' } as Record<string, unknown>);
    await rename(file, target);

    expect(await sut.getExisting(target)).toEqual({ keywords: false, faces: false });
  });

  it('writes everything inside an MP4 where Windows, Apple and Immich read it', async () => {
    const video = join(folder, `video-${Date.now()}.mp4`);
    await writeFile(video, Buffer.from(TINY_MP4, 'base64'));
    await utimes(video, new Date('2020-01-01T10:00:00Z'), new Date('2020-01-01T10:00:00Z'));
    const plan = planFileMetadata(getFieldValues(asset), MetadataTarget.Video, undefined);
    expect(plan.fields).not.toContain('faces');

    await sut.write(video, plan.tags);

    const info = await stat(video);
    expect(info.mtime.toISOString()).toBe('2020-01-01T10:00:00.000Z');
    const tags = (await immich.read(video)) as Record<string, any>;
    expect(tags.Description).toBe('Cumpleaños de la abuela');
    expect(tags.TagsList).toEqual(['Viajes/Italia']);
    expect(tags.Rating).toBe(4);
    expect(String(tags.DateTimeOriginal)).toBe('1987-06-14T18:30:00+02:00');
    expect(tags.GPSLatitude).toBeCloseTo(39.47);
    const grouped = new ExifTool({ readArgs: ['-G1', '-a'] });
    try {
      const raw = (await grouped.read(video)) as Record<string, any>;
      expect(raw['Keys:Keywords']).toBe('Viajes, Italia, Ana García López');
      expect(raw['Keys:Description']).toBe('Cumpleaños de la abuela');
      expect(raw['Keys:CreationDate']).toBeDefined();
      expect(raw['ItemList:Comment']).toBe('Cumpleaños de la abuela');
      expect(raw['Microsoft:Category']).toEqual(['Viajes', 'Italia', 'Ana García López']);
      expect(raw['Microsoft:Keywords']).toBe('Viajes, Italia, Ana García López');
      expect(raw['Microsoft:Comments']).toBe('Cumpleaños de la abuela');
      expect(raw['Microsoft:SharedUserRating']).toBe(75);
    } finally {
      await grouped.end();
    }
    expect(await sut.getExisting(video)).toEqual({ keywords: true, faces: false });

    const clear = planFileMetadata(
      getFieldValues({ ...asset, tags: [], faces: [], description: null }),
      MetadataTarget.Video,
      plan.hashes,
    );
    await sut.write(video, clear.tags);
    expect(await sut.getExisting(video)).toEqual({ keywords: false, faces: false });
    const cleared = (await immich.read(video)) as Record<string, any>;
    expect(cleared.Description).toBeUndefined();
  });

  it('creates an XMP sidecar for files it must not touch', async () => {
    const sidecar = join(folder, 'IMG_1.CR2.xmp');
    const plan = planFileMetadata(getFieldValues(asset), MetadataTarget.Sidecar, undefined);

    await sut.write(sidecar, plan.tags);

    const tags = (await immich.read(sidecar)) as Record<string, any>;
    expect(tags.Description).toBe('Cumpleaños de la abuela');
    expect(tags.TagsList).toEqual(['Viajes/Italia']);
    expect(String(tags.DateTimeOriginal)).toBe('1987-06-14T18:30:00+02:00');
  });
});
