import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetFileType } from 'src/enum.js';
import { MetadataAssetRow } from 'src/folder-permissions/file-metadata.repository.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const row = (overrides: Partial<MetadataAssetRow> = {}): MetadataAssetRow => ({
  id: 'a1',
  ownerId: 'unit',
  originalPath: '/mnt/nas/Familia/IMG_1.jpg',
  sidecarPath: null,
  description: 'Cumpleaños',
  dateTimeOriginal: null,
  timeZone: null,
  lockedProperties: ['description'],
  latitude: null,
  longitude: null,
  rating: null,
  orientation: null,
  width: 400,
  height: 300,
  ...overrides,
});

const face = {
  assetId: 'a1',
  name: 'Ana García López',
  x1: 160,
  y1: 75,
  x2: 240,
  y2: 165,
  imageWidth: 400,
  imageHeight: 300,
};

describe(FolderMetadataService.name, () => {
  let sut: FolderMetadataService;
  let mocks: ServiceMocks;
  let folder: string;
  let files: {
    getAssets: ReturnType<typeof vi.fn<(afterId: string | null) => Promise<MetadataAssetRow[]>>>;
    getTags: ReturnType<typeof vi.fn>;
    getFaces: ReturnType<typeof vi.fn>;
    removeTags: ReturnType<typeof vi.fn>;
  };
  let exif: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };

  const idle = { active: 0, waiting: 0, delayed: 0, completed: 0, failed: 0 };

  beforeEach(async () => {
    ({ sut, mocks } = newTestService(FolderMetadataService));
    folder = await mkdtemp(join(tmpdir(), 'folder-metadata-service-'));
    sut.folder = join(folder, 'state');
    sut.trashFolder = join(folder, 'trash');
    files = {
      getAssets: vi.fn<(afterId: string | null) => Promise<MetadataAssetRow[]>>(),
      getTags: vi.fn().mockResolvedValue([]),
      getFaces: vi.fn().mockResolvedValue([]),
      removeTags: vi.fn().mockResolvedValue(undefined),
    };
    exif = {
      write: vi.fn().mockResolvedValue(undefined),
      end: vi.fn(),
    };
    sut.metadataFileRepository = files as any;
    sut.exifFileRepository = exif as any;
    mocks.job.getJobCounts.mockResolvedValue(idle);
    mocks.storage.checkFileExists.mockImplementation((path) => Promise.resolve(!path.endsWith('.xmp')));
    mocks.metadata.readTags.mockResolvedValue({ SourceFile: 'photo' } as any);
    mocks.asset.upsertFile.mockResolvedValue();
    mocks.asset.deleteFile.mockResolvedValue();
    mocks.asset.upsertExif.mockResolvedValue();
    mocks.tag.deleteEmptyTags.mockResolvedValue();
    mocks.job.queueAll.mockResolvedValue();
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  const serve = (rows: MetadataAssetRow[]) => {
    files.getAssets.mockImplementation((afterId) =>
      Promise.resolve(afterId === null ? rows : rows.filter((item) => item.id > afterId)),
    );
  };

  it('writes changed photos once and remembers what it wrote', async () => {
    serve([row()]);

    const first = await sut.run('manual');
    const second = await sut.run('nightly');

    expect(first).toMatchObject({ state: 'finished', checked: 1, written: 1, failed: 0 });
    expect(exif.write).toHaveBeenCalledTimes(1);
    expect(exif.write).toHaveBeenCalledWith(
      '/mnt/nas/Familia/IMG_1.jpg',
      expect.objectContaining({ 'XMP-dc:Description': 'Cumpleaños', 'IPTC:Caption-Abstract': 'Cumpleaños' }),
    );
    expect(second).toMatchObject({ state: 'finished', checked: 1, written: 0 });
    const state = JSON.parse(await readFile(join(sut.folder, 'metadata-state.json'), 'utf8'));
    expect(Object.keys(state.assets)).toEqual(['a1']);
    expect(existsSync(join(sut.folder, 'metadata.lock'))).toBe(false);
  });

  it('does not touch the files while Immich is busy', async () => {
    serve([row()]);
    mocks.job.getJobCounts.mockResolvedValue({ ...idle, waiting: 3 });

    const status = await sut.run('nightly');

    expect(status.state).toBe('stopped-busy');
    expect(exif.write).not.toHaveBeenCalled();
  });

  it('moves the sidecar Immich wrote to the trash once its content is inside the photo', async () => {
    mocks.storage.checkFileExists.mockResolvedValue(true);
    const library = join(folder, 'library');
    await mkdir(library, { recursive: true });
    const original = join(library, 'IMG_1.jpg');
    await writeFile(`${original}.xmp`, 'xmp');
    serve([
      row({
        originalPath: original,
        sidecarPath: `${original}.xmp`,
        dateTimeOriginal: '2001-02-03T10:00:00.000Z',
        timeZone: 'Europe/Madrid',
      }),
    ]);
    mocks.metadata.readTags.mockImplementation((path) =>
      Promise.resolve({
        SourceFile: path,
        ...(path.endsWith('.xmp') && { DateTimeOriginal: '2001:02:03 11:00:00' }),
      } as any),
    );

    const status = await sut.run('manual');

    expect(status).toMatchObject({ written: 1, sidecarsRemoved: 1 });
    expect(exif.write).toHaveBeenCalledWith(
      original,
      expect.objectContaining({ 'EXIF:DateTimeOriginal': '2001:02:03 11:00:00', 'EXIF:OffsetTimeOriginal': '+01:00' }),
    );
    expect(existsSync(`${original}.xmp`)).toBe(false);
    expect(existsSync(join(sut.trashFolder, 'metadata-sidecars', `${original}.xmp`))).toBe(true);
    expect(mocks.asset.deleteFile).toHaveBeenCalledWith({ assetId: 'a1', type: AssetFileType.Sidecar, edited: false });
  });

  it('does not write the date of the file when neither the photo nor its sidecar has one', async () => {
    mocks.storage.checkFileExists.mockResolvedValue(true);
    serve([
      row({
        sidecarPath: '/mnt/nas/Familia/IMG_1.jpg.xmp',
        dateTimeOriginal: '2024-05-06T10:00:00.000Z',
        lockedProperties: ['description'],
      }),
    ]);

    const preview = await sut.preview();
    const status = await sut.run('manual');

    expect(preview.samples[0].fields).toEqual(['description']);
    expect(status).toMatchObject({ written: 1, failed: 0 });
    expect(Object.keys(exif.write.mock.calls[0][1]).filter((tag) => tag.includes('Date'))).toEqual([]);
  });

  it('leaves alone a sidecar that belongs to another photo or that Immich already reads', async () => {
    const present = new Set(['/mnt/nas/Cena/IMG_1.jpg', '/mnt/nas/Cena/IMG_1.jpg.xmp', '/mnt/nas/Familia/IMG_2.xmp']);
    mocks.storage.checkFileExists.mockImplementation((path) => Promise.resolve(present.has(path)));
    serve([
      row({ sidecarPath: '/mnt/nas/Cena/IMG_1.jpg.xmp' }),
      row({ id: 'a2', originalPath: '/mnt/nas/Familia/IMG_2.heic', sidecarPath: '/mnt/nas/Familia/IMG_2.xmp' }),
    ]);

    await expect(sut.run('nightly')).resolves.toMatchObject({ state: 'finished', checked: 2, failed: 0 });

    expect(mocks.job.queueAll).toHaveBeenCalledWith([]);
  });

  it('keeps the sidecar when writing into the photo fails', async () => {
    serve([row({ sidecarPath: '/mnt/nas/Familia/IMG_1.jpg.xmp' })]);
    exif.write.mockRejectedValue(new Error('Not a valid JPEG'));

    const status = await sut.run('manual');

    expect(status).toMatchObject({ state: 'finished', failed: 1, sidecarsRemoved: 0 });
    expect(status.errors).toEqual(['/mnt/nas/Familia/IMG_1.jpg: Not a valid JPEG']);
    expect(mocks.asset.deleteFile).not.toHaveBeenCalled();
    const state = JSON.parse(await readFile(join(sut.folder, 'metadata-state.json'), 'utf8'));
    expect(state.assets).toEqual({});
  });

  it('writes RAW files into a sidecar and tells Immich about it', async () => {
    serve([row({ originalPath: '/mnt/nas/Familia/IMG_1.CR2' })]);

    await sut.run('manual');

    expect(exif.write).toHaveBeenCalledWith('/mnt/nas/Familia/IMG_1.CR2.xmp', expect.any(Object));
    expect(mocks.asset.upsertFile).toHaveBeenCalledWith({
      assetId: 'a1',
      type: AssetFileType.Sidecar,
      path: '/mnt/nas/Familia/IMG_1.CR2.xmp',
    });
  });

  it('writes MP4 videos inside the file, even if an older run wrote them into a sidecar', async () => {
    const library = join(folder, 'library');
    await mkdir(library, { recursive: true });
    const original = join(library, 'clip.mp4');
    await writeFile(`${original}.xmp`, 'xmp');
    await mkdir(sut.folder, { recursive: true });
    await writeFile(
      join(sut.folder, 'metadata-state.json'),
      JSON.stringify({ assets: { a1: { description: 'old', date: 'none', gps: 'none', rating: 'none' } } }),
    );
    serve([row({ originalPath: original, sidecarPath: `${original}.xmp` })]);

    const status = await sut.run('manual');

    expect(status).toMatchObject({ written: 1, sidecarsRemoved: 1 });
    expect(exif.write).toHaveBeenCalledWith(
      original,
      expect.objectContaining({ 'Keys:Description': 'Cumpleaños', 'Microsoft:WindowsComments': 'Cumpleaños' }),
    );
    expect(mocks.asset.upsertFile).not.toHaveBeenCalled();
    const state = JSON.parse(await readFile(join(sut.folder, 'metadata-state.json'), 'utf8'));
    expect(state.assets.a1.target).toBe('video');

    exif.write.mockClear();
    await sut.run('nightly');
    expect(exif.write).not.toHaveBeenCalled();
  });

  it('removes tags that only repeat a person and protects the tags from being read again', async () => {
    serve([row({ description: null })]);
    files.getFaces.mockResolvedValue([face]);
    files.getTags.mockResolvedValue([
      { assetId: 'a1', tagId: 't1', value: 'People/Ana García López' },
      { assetId: 'a1', tagId: 't2', value: 'Boda' },
    ]);

    const status = await sut.run('manual');

    expect(status.personTagsRemoved).toBe(1);
    expect(files.removeTags).toHaveBeenCalledWith('a1', ['t1']);
    expect(mocks.asset.upsertExif).toHaveBeenCalledWith({
      exif: { assetId: 'a1', tags: ['Boda'], lockedProperties: ['tags'] },
      lockedPropertiesBehavior: 'append',
    });
    expect(mocks.tag.deleteEmptyTags).toHaveBeenCalled();
    expect(exif.write).toHaveBeenCalledWith(
      '/mnt/nas/Familia/IMG_1.jpg',
      expect.objectContaining({ 'XMP-dc:Subject': ['Boda', 'Ana García López'], 'XMP-digiKam:TagsList': ['Boda'] }),
    );
  });

  it('leaves alone the photos nobody edited in Immich', async () => {
    serve([row({ lockedProperties: null, rating: 4, latitude: 39.47, longitude: -0.37 })]);

    await expect(sut.preview()).resolves.toMatchObject({ checked: 1, written: 0, samples: [] });
    await expect(sut.run('nightly')).resolves.toMatchObject({ checked: 1, written: 0 });

    expect(mocks.metadata.readTags).not.toHaveBeenCalled();
    expect(exif.write).not.toHaveBeenCalled();
  });

  it('writes the edited field and leaves the rest of the photo as it was', async () => {
    serve([row({ rating: 4 })]);
    mocks.metadata.readTags.mockResolvedValue({ SourceFile: 'photo', Rating: 4, ImageDescription: 'DCIM' } as any);

    await sut.run('nightly');

    const [, tags] = exif.write.mock.calls[0];
    expect(tags).toMatchObject({ 'EXIF:ImageDescription': 'Cumpleaños' });
    expect(Object.keys(tags).some((key) => key.includes('Rating'))).toBe(false);
  });

  it('keeps the people Lightroom left in the photo, also after naming and removing someone', async () => {
    const Area = { X: 0.9, Y: 0.9, W: 0.05, H: 0.05, Unit: 'normalized' };
    mocks.metadata.readTags.mockResolvedValue({
      SourceFile: 'photo',
      ImageDescription: 'Cumpleaños',
      RegionInfo: { RegionList: [{ Name: 'Carmen', Type: 'Face', Area }] },
    } as any);
    serve([row({ lockedProperties: null })]);
    files.getFaces.mockResolvedValue([face]);
    await sut.run('nightly');
    files.getFaces.mockResolvedValue([]);
    await sut.run('nightly');

    const names = exif.write.mock.calls.map(([, tags]) =>
      tags['XMP-mwg-rs:RegionInfo'].RegionList.map(({ Name }: { Name: string }) => Name),
    );
    expect(names).toEqual([[face.name, 'Carmen'], ['Carmen']]);
    expect(mocks.metadata.readTags).toHaveBeenCalledTimes(1);
  });

  it('does not write into a photo it could not read', async () => {
    serve([row()]);
    mocks.metadata.readTags.mockResolvedValue({} as any);

    await expect(sut.run('nightly')).resolves.toMatchObject({ failed: 1, written: 0 });
    expect(exif.write).not.toHaveBeenCalled();
  });

  it('previews without changing anything', async () => {
    serve([row(), row({ id: 'a2', description: null, originalPath: '/mnt/nas/Familia/notes.txt' })]);

    const preview = await sut.preview();

    expect(preview).toMatchObject({ checked: 2, written: 1, busy: false, running: false });
    expect(preview.samples).toEqual([
      { path: '/mnt/nas/Familia/IMG_1.jpg', fields: ['description'], removeSidecar: false, personTags: [] },
    ]);
    expect(exif.write).not.toHaveBeenCalled();
    expect(files.removeTags).not.toHaveBeenCalled();
  });

  it('refuses to start while Immich is busy or another run is writing', async () => {
    mocks.job.getJobCounts.mockResolvedValue({ ...idle, active: 1 });
    await expect(sut.start()).rejects.toThrow('Immich is busy');

    mocks.job.getJobCounts.mockResolvedValue(idle);
    await mkdir(sut.folder, { recursive: true });
    await writeFile(join(sut.folder, 'metadata.lock'), '{}');
    await expect(sut.start()).rejects.toThrow('already being written');
    const status = await sut.getStatus();
    expect(status.running).toBe(true);
  });

  it('schedules the nightly run only when folder permissions are on', async () => {
    mocks.storage.checkFileExists.mockResolvedValue(false);
    await sut.onConfigInit();
    expect(mocks.cron.create).not.toHaveBeenCalled();

    mocks.storage.checkFileExists.mockResolvedValue(true);
    mocks.cron.create.mockReturnValue(undefined as any);
    await sut.onConfigInit();
    expect(mocks.cron.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'folderMetadataWrite', expression: '0 5 * * *' }),
    );
  });
});
