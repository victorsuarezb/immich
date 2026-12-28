import { Kysely } from 'kysely';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AssetFileType, AssetType, AssetVisibility, ExifOrientation, JobName } from 'src/enum.js';
import { FolderPermissionsAssetRepository } from 'src/folder-permissions/asset.repository.js';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { FolderMetadataRepository } from 'src/folder-permissions/file-metadata.repository.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { hashImageContent } from 'src/folder-permissions/image-content.js';
import { Box, rotateBox } from 'src/folder-permissions/rotation.js';
import { FolderRotationRepository } from 'src/folder-permissions/rotation.repository.js';
import { FolderRotationService } from 'src/folder-permissions/rotation.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MachineLearningRepository } from 'src/repositories/machine-learning.repository.js';
import { MetadataRepository } from 'src/repositories/metadata.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonUserRepository } from 'src/repositories/person-user.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { ViewRepository } from 'src/repositories/view-repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { diffLibrary } from 'src/services/library.service.js';
import { TINY_JPEG, TINY_MP4 } from 'test/fixtures/folder-rotation.stub.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory, newEmbedding, newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const env = vi.hoisted(() => {
  const base = `/tmp/folder-rotation-${process.pid}`;
  process.env.FOLDER_PERMISSIONS_FILE = `${base}/permissions.yaml`;
  process.env.FOLDER_PERMISSIONS_LOG = `${base}/changes.jsonl`;
  process.env.FOLDER_PERMISSIONS_BACKUPS = `${base}/backups`;
  return { base };
});

const real = [
  AccessRepository,
  AlbumRepository,
  AlbumUserRepository,
  AssetJobRepository,
  AssetRepository,
  ClusterGroupRepository,
  ConfigRepository,
  CryptoRepository,
  LibraryRepository,
  PartnerRepository,
  PersonRepository,
  PersonUserRepository,
  StorageRepository,
  SystemMetadataRepository,
  TagRepository,
  UserRepository,
  ViewRepository,
];
const mock = [
  EventRepository,
  JobRepository,
  LoggingRepository,
  MachineLearningRepository,
  ResourceRepository,
  WebsocketRepository,
];
const exif = new FolderExifRepository();
const metadataRepository = new MetadataRepository(LoggingRepository.create());

let database: Kysely<DB>;
let root: string;

const setup = async () => {
  const { ctx, sut } = newMediumService(FolderRotationService, { database, real, mock });
  const { sut: folders, ctx: foldersCtx } = newMediumService(FolderPermissionsService, { database, real, mock });
  const { sut: writer, ctx: writerCtx } = newMediumService(FolderMetadataService, { database, real, mock });
  folders.movableAssetRepository = new FolderPermissionsAssetRepository(database);
  folders.faceRepository = new FolderPermissionsFaceRepository(database);
  writer.folder = join(env.base, 'metadata');
  writer.trashFolder = join(env.base, 'trash');
  writer.metadataFileRepository = new FolderMetadataRepository(database);
  writer.exifFileRepository = exif;
  (writer as any).metadataRepository = metadataRepository;
  sut.folders = folders;
  sut.metadataWriter = writer;
  sut.rotationRepository = new FolderRotationRepository(database);
  sut.exifFileRepository = exif;
  sut.onAppBootstrap();

  const jobs = ctx.getMock(JobRepository);
  for (const context of [ctx, foldersCtx, writerCtx]) {
    context.getMock(EventRepository).emit.mockResolvedValue();
    context.getMock(JobRepository).queue.mockResolvedValue();
    context.getMock(JobRepository).queueAll.mockResolvedValue();
    context.getMock(JobRepository).searchJobs.mockResolvedValue([]);
    context.getMock(JobRepository).getJobCounts.mockResolvedValue({ active: 0, waiting: 0, delayed: 0 } as any);
  }

  ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();

  const { user: admin } = await ctx.newUser({ isAdmin: true, name: 'Víctor' });
  const { clusterGroupId } = admin;
  const { user: aunt } = await ctx.newUser({ clusterGroupId, name: 'Carmen' });
  const { user: cousin } = await ctx.newUser({ clusterGroupId, name: 'Luis' });
  await mkdir(join(root, 'Familia'), { recursive: true });
  await writeFile(
    process.env.FOLDER_PERMISSIONS_FILE!,
    `root: ${root}\nunits:\n  Familia:\n    people:\n      ${aunt.email}: view\n      ${cousin.email}: edit\ngroups: {}\n`,
  );
  await expect(folders.apply()).resolves.toMatchObject({ errors: [] });
  const libraries = await ctx.get(LibraryRepository).getAll();
  const library = libraries.find(({ importPaths }) => importPaths.includes(join(root, 'Familia')))!;

  const newFile = async (name: string, content: Buffer, dto: Record<string, unknown> = {}) => {
    const originalPath = join(root, 'Familia', name);
    await mkdir(dirname(originalPath), { recursive: true });
    await writeFile(originalPath, content);
    const day = new Date('2007-09-29T10:00:00.000Z');
    await utimes(originalPath, day, day);
    const { asset } = await ctx.newAsset({
      ownerId: library.ownerId,
      libraryId: library.id,
      isExternal: true,
      originalPath,
      originalFileName: name,
      visibility: AssetVisibility.Timeline,
      fileCreatedAt: day,
      fileModifiedAt: day,
      width: 800,
      height: 600,
      ...dto,
    });
    await ctx.newExif({
      assetId: asset.id,
      orientation: '1',
      exifImageWidth: 800,
      exifImageHeight: 600,
      fileSizeInByte: content.length,
      dateTimeOriginal: day,
      timeZone: 'UTC',
    });
    return { id: asset.id, path: originalPath };
  };
  const newFace = async (assetId: string, name: string, dto: Record<string, unknown> = {}) => {
    const { person } = await ctx.newPerson({ ownerId: library.ownerId, name });
    const { assetFace } = await ctx.newAssetFace({
      assetId,
      personGroupId: person.personGroupId,
      imageWidth: 800,
      imageHeight: 600,
      boundingBoxX1: 100,
      boundingBoxY1: 50,
      boundingBoxX2: 200,
      boundingBoxY2: 170,
      ...dto,
    });
    return { person, faceId: assetFace.id! };
  };

  const session = { id: 'session', hasElevatedPermission: false, explicit: false };
  const toAuth = (user: typeof admin, isAdmin = false) => ({
    ...factory.auth({ user: { ...user, isAdmin } as any }),
    session,
  });
  const getAsset = (id: string) =>
    database
      .selectFrom('asset')
      .innerJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select(['width', 'height', 'orientation', 'fileSizeInByte', 'fileModifiedAt', 'exifImageWidth'])
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
  const getFaces = (assetId: string) =>
    database.selectFrom('asset_face').selectAll().where('assetId', '=', assetId).orderBy('boundingBoxX1').execute();
  const scan = async () => {
    const changes = [];
    const files = ctx.get(StorageRepository).walkOrdered({ pathsToCrawl: library.importPaths, includeHidden: false });
    for await (const change of diffLibrary(files, ctx.get(AssetRepository).streamLibraryScan(library.id))) {
      changes.push(change);
    }
    return changes;
  };
  return {
    ctx,
    sut,
    jobs,
    folders,
    writer,
    library,
    newFile,
    newFace,
    getAsset,
    getFaces,
    scan,
    admin: toAuth(admin, true),
    viewer: toAuth(aunt),
    editor: toAuth(cousin),
  };
};

const jpeg = Buffer.from(TINY_JPEG, 'base64');
const video = Buffer.from(TINY_MP4, 'base64');
const readOrientation = async (path: string) => {
  const tags = await exif.read(path, ['IFD0:Orientation']);
  return tags['IFD0:Orientation'];
};
const readMatrix = async (path: string) => {
  const content = await readFile(path);
  const start = content.indexOf('tkhd') + 4 + 40;
  return [0, 4, 12, 16].map((offset) => content.readInt32BE(start + offset) / 65_536);
};

beforeAll(async () => {
  database = await getKyselyDB();
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rotation-'));
  await mkdir(env.base, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(env.base, { recursive: true, force: true });
  await database.deleteFrom('asset').execute();
  await database.deleteFrom('library').execute();
  await database.deleteFrom('user').execute();
});

afterAll(async () => {
  await exif.end();
  await metadataRepository.teardown();
  await database.destroy();
});

describe(FolderRotationService.name, () => {
  it('turns the photo in its file, with its faces, and undoes and redoes it from the changes', async () => {
    const { sut, jobs, folders, editor, admin, newFile, newFace, getAsset, getFaces, scan } = await setup();
    const { id, path } = await newFile('a.jpg', jpeg);
    const { person } = await newFace(id, 'Abuela');
    const pixels = await hashImageContent(path);
    const before = { asset: await getAsset(id), faces: await getFaces(id) };
    await expect(scan()).resolves.toEqual([]);

    await expect(sut.rotate(editor, { assetIds: [id], angle: 90 })).resolves.toEqual({
      running: false,
      rotated: 1,
      skipped: [],
    });
    await expect(readOrientation(path)).resolves.toBe(6);
    await expect(hashImageContent(path)).resolves.toEqual(pixels);
    const { size, mtimeMs } = await stat(path);
    expect(mtimeMs - before.asset.fileModifiedAt.getTime()).toBe(1000);
    const rotated = await getAsset(id);
    expect(rotated).toMatchObject({ width: 600, height: 800, orientation: '6', fileSizeInByte: size });
    expect(rotated.exifImageWidth).toBe(800);
    await expect(getFaces(id)).resolves.toEqual([
      expect.objectContaining({
        personGroupId: person.personGroupId,
        boundingBoxX1: 430,
        boundingBoxY1: 100,
        boundingBoxX2: 550,
        boundingBoxY2: 200,
        imageWidth: 600,
        imageHeight: 800,
      }),
    ]);
    expect(jobs.queue.mock.calls).toEqual([[{ name: JobName.AssetGenerateThumbnails, data: { id, source: 'edit' } }]]);
    await expect(scan()).resolves.toEqual([]);

    const [change] = await folders.getChanges();
    expect(change).toMatchObject({ method: 'ROTATE', body: { angle: 90, assetIds: [id] }, fields: ['rotation'] });
    await expect(folders.undoChange(admin, change.at)).resolves.toEqual({ restored: 1 });
    await expect(readOrientation(path)).resolves.toBe(1);
    await expect(getAsset(id)).resolves.toMatchObject({ width: 800, height: 600, orientation: '1' });
    const faces = await getFaces(id);
    const positions = ({ updatedAt: _, updateId: __, ...face }: (typeof faces)[number]) => face;
    expect(faces.map((face) => positions(face))).toEqual(before.faces.map((face) => positions(face)));
    await expect(scan()).resolves.toEqual([]);

    await expect(folders.redoChange(admin, change.at)).resolves.toEqual({ restored: 1 });
    await expect(readOrientation(path)).resolves.toBe(6);
    await expect(getAsset(id)).resolves.toMatchObject({ width: 600, height: 800, orientation: '6' });
  });

  it('mirrors a slide scanned backwards, and undoes each change without losing the later ones', async () => {
    const { sut, folders, editor, admin, newFile, newFace, getAsset, getFaces, scan, writer } = await setup();
    const { id, path } = await newFile('slide.jpg', jpeg);
    await newFace(id, 'Abuela');
    const pixels = await hashImageContent(path);
    await expect(writer.run('manual')).resolves.toMatchObject({ failed: 0 });
    const getState = async () => {
      const [{ width, height, orientation }, [face]] = await Promise.all([getAsset(id), getFaces(id)]);
      const { boundingBoxX1: x1, boundingBoxY1: y1, boundingBoxX2: x2, boundingBoxY2: y2 } = face;
      expect(Number(orientation)).toBe(await readOrientation(path));
      return { orientation: Number(orientation), size: [width, height], face: [x1, y1, x2, y2] };
    };

    await expect(sut.rotate(editor, { assetIds: [id], mirror: true })).resolves.toMatchObject({ rotated: 1 });
    const mirrored = { orientation: 2, size: [800, 600], face: [600, 50, 700, 170] };
    await expect(getState()).resolves.toEqual(mirrored);
    await expect(hashImageContent(path)).resolves.toEqual(pixels);

    await sut.rotate(editor, { assetIds: [id], angle: 90 });
    await expect(getState()).resolves.toEqual({ orientation: 7, size: [600, 800], face: [430, 600, 550, 700] });
    await expect(writer.run('nightly')).resolves.toMatchObject({ written: 0, failed: 0 });
    await expect(scan()).resolves.toEqual([]);

    const [rotation, mirror] = await folders.getChanges();
    expect(mirror).toMatchObject({ method: 'ROTATE', fields: ['rotation'], body: { mirror: true, assetIds: [id] } });
    await folders.undoChange(admin, mirror.at);
    await expect(getState()).resolves.toEqual({ orientation: 6, size: [600, 800], face: [430, 100, 550, 200] });
    await folders.redoChange(admin, mirror.at);
    await expect(getState()).resolves.toMatchObject({ orientation: 7 });
    await folders.undoChange(admin, rotation.at);
    await expect(getState()).resolves.toEqual(mirrored);
  });

  it('turns the faces in the database as in the code', async () => {
    const { sut, newFile, newFace, getFaces } = await setup();
    const { id } = await newFile('a.jpg', jpeg);
    await newFace(id, 'Abuela');
    let box: Box = { x1: 100, y1: 50, x2: 200, y2: 170, imageWidth: 800, imageHeight: 600 };
    for (const orientation of [2, 3, 4, 5, 6, 7, 8] as ExifOrientation[]) {
      await sut.rotationRepository.saveRotation(id, orientation, { orientation, size: 1, modifiedAt: new Date() });
      box = rotateBox(box, orientation);
      const [face] = await getFaces(id);
      expect({ ...box }).toEqual({
        x1: face.boundingBoxX1,
        y1: face.boundingBoxY1,
        x2: face.boundingBoxX2,
        y2: face.boundingBoxY2,
        imageWidth: face.imageWidth,
        imageHeight: face.imageHeight,
      });
    }
  });

  it('does not mirror videos', async () => {
    const { sut, editor, newFile } = await setup();
    const { id, path } = await newFile('v.mp4', video, { type: AssetType.Video });
    const skipped = [{ id, reason: 'format' }];
    await expect(sut.rotate(editor, { assetIds: [id], mirror: true })).resolves.toMatchObject({ rotated: 0, skipped });
    await expect(readFile(path)).resolves.toEqual(video);
    await expect(sut.rotate(editor, { assetIds: [id], mirror: true, angle: 90 })).rejects.toThrow('mirror');
  });

  it('leaves nothing to write at night, and the names in the file stay on their faces', async () => {
    const { sut, writer, editor, newFile, newFace } = await setup();
    const { id, path } = await newFile('a.jpg', jpeg);
    await newFace(id, 'Abuela');
    await expect(writer.run('manual')).resolves.toMatchObject({ state: 'finished', errors: [] });
    await newFace(id, 'Tía', { boundingBoxX1: 410, boundingBoxX2: 497, boundingBoxY1: 33, boundingBoxY2: 171 });
    await expect(writer.run('manual')).resolves.toMatchObject({ state: 'finished', written: 1, failed: 0 });
    const tags = ['XMP-mwg-rs:all'];
    const regions = await exif.read(path, tags);
    expect(JSON.stringify(regions)).toContain('Abuela');

    for (const angle of [90, 180, 270]) {
      await expect(sut.rotate(editor, { assetIds: [id], angle })).resolves.toMatchObject({ rotated: 1 });
      const written = await readFile(path);
      await expect(writer.run('nightly')).resolves.toMatchObject({ state: 'finished', written: 0, failed: 0 });
      await expect(readFile(path)).resolves.toEqual(written);
    }
    await expect(exif.read(path, tags)).resolves.toEqual(regions);
  });

  it('turns a video and its converted copy without writing them again', async () => {
    const { ctx, sut, jobs, editor, newFile, getAsset } = await setup();
    const { id, path } = await newFile('v.mp4', video, { type: AssetType.Video });
    const encoded = join(root, 'encoded.mp4');
    await writeFile(encoded, video);
    await ctx.newAssetFile({ assetId: id, type: AssetFileType.EncodedVideo, path: encoded });

    await expect(sut.rotate(editor, { assetIds: [id], angle: 90 })).resolves.toMatchObject({ rotated: 1 });
    for (const file of [path, encoded]) {
      await expect(readMatrix(file)).resolves.toEqual([0, 1, -1, 0]);
      await expect(stat(file)).resolves.toMatchObject({ size: video.length });
    }
    await expect(getAsset(id)).resolves.toMatchObject({ width: 600, height: 800, orientation: '6' });

    await writeFile(encoded, 'not a video');
    await expect(sut.rotate(editor, { assetIds: [id], angle: 270 })).resolves.toMatchObject({ rotated: 1 });
    await expect(readFile(path)).resolves.toEqual(video);
    expect(jobs.queue).toHaveBeenCalledWith({ name: JobName.AssetEncodeVideo, data: { id } });
  });

  it('turns the moving part of a live photo and the orientation of the .xmp', async () => {
    const { ctx, sut, editor, newFile, getAsset } = await setup();
    const motion = await newFile('live.mov', video, { type: AssetType.Video, visibility: AssetVisibility.Hidden });
    const { id, path } = await newFile('live.jpg', jpeg, { livePhotoVideoId: motion.id });
    const sidecar = `${path}.xmp`;
    await writeFile(
      sidecar,
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="1"/></rdf:RDF></x:xmpmeta>',
    );
    await ctx.newAssetFile({ assetId: id, type: AssetFileType.Sidecar, path: sidecar });

    await expect(sut.rotate(editor, { assetIds: [id], angle: 270 })).resolves.toMatchObject({ rotated: 1 });
    await expect(exif.read(sidecar, ['XMP-tiff:Orientation'])).resolves.toMatchObject({ 'XMP-tiff:Orientation': 8 });
    await expect(readMatrix(motion.path)).resolves.toEqual([0, -1, 1, 0]);
    await expect(getAsset(motion.id)).resolves.toMatchObject({ width: 600, height: 800 });
  });

  it('only lets those with Edit turn photos, and touches nothing otherwise', async () => {
    const { sut, viewer, admin, folders, newFile } = await setup();
    const { id, path } = await newFile('a.jpg', jpeg);
    await expect(sut.rotate(viewer, { assetIds: [id], angle: 90 })).rejects.toThrow('You cannot edit this folder');
    await expect(readFile(path)).resolves.toEqual(jpeg);
    await expect(folders.getChanges()).resolves.toEqual([]);
    await expect(sut.rotate(admin, { assetIds: [id], angle: 45 })).rejects.toThrow('angle');
    await expect(sut.rotate(admin, { assetIds: [id], angle: 90 })).resolves.toMatchObject({ rotated: 1 });
  });

  it('turns what it can and says why it left the rest', async () => {
    const { ctx, sut, editor, newFile } = await setup();
    const good = await newFile('a.jpg', jpeg);
    const raw = await newFile('b.nef', jpeg);
    const gone = await newFile('c.jpg', jpeg);
    await rm(gone.path);
    const avi = await newFile('d.avi', Buffer.from('RIFF0000AVI LIST'), { type: AssetType.Video });
    const edited = await newFile('e.jpg', jpeg, { isEdited: true });
    const { asset: own } = await ctx.newAsset({ ownerId: editor.user.id });
    const unknown = newUuid();
    const assetIds = [good.id, raw.id, gone.id, avi.id, edited.id, own.id, unknown];

    const { rotated, skipped } = await sut.rotate(editor, { assetIds, angle: 90 });
    expect(rotated).toBe(1);
    expect(skipped).toEqual([
      { id: raw.id, reason: 'format' },
      { id: gone.id, reason: 'missing' },
      { id: avi.id, reason: 'format' },
      { id: edited.id, reason: 'edited' },
      { id: own.id, reason: 'own' },
      { id: unknown, reason: 'missing' },
    ]);
    await expect(readFile(raw.path)).resolves.toEqual(jpeg);
  });

  it('puts the file back when the database fails', async () => {
    const { sut, editor, folders, newFile, getAsset, scan } = await setup();
    const { id, path } = await newFile('a.jpg', jpeg);
    const { id: videoId, path: videoPath } = await newFile('v.mp4', video, { type: AssetType.Video });
    vi.spyOn(sut.rotationRepository, 'saveRotation').mockRejectedValue(new Error('no database'));
    const { rotated, skipped } = await sut.rotate(editor, { assetIds: [id, videoId], angle: 90 });
    expect(rotated).toBe(0);
    expect(skipped.map(({ reason }) => reason)).toEqual(['failed', 'failed']);
    await expect(readOrientation(path)).resolves.toBe(1);
    await expect(readFile(videoPath)).resolves.toEqual(video);
    await expect(getAsset(id)).resolves.toMatchObject({ width: 800, orientation: '1' });
    await expect(folders.getChanges()).resolves.toEqual([]);
    await expect(scan()).resolves.toEqual([]);
  });

  it('waits for the nightly write', async () => {
    const { sut, editor, writer, newFile } = await setup();
    const { id, path } = await newFile('a.jpg', jpeg);
    await mkdir(writer.folder, { recursive: true });
    await writeFile(join(writer.folder, 'metadata.lock'), '{}');
    await expect(sut.rotate(editor, { assetIds: [id], angle: 90 })).rejects.toThrow('being written');
    await expect(readFile(path)).resolves.toEqual(jpeg);
  });

  it('adds the faces that are found once it is upright and keeps the ones it had', async () => {
    const { ctx, sut, jobs, newFile, newFace, getFaces } = await setup();
    const { id } = await newFile('a.jpg', jpeg);
    const { person, faceId } = await newFace(id, 'Abuela');
    await database
      .updateTable('person')
      .set({ faceAssetId: faceId })
      .where('personGroupId', '=', person.personGroupId)
      .execute();
    await ctx.newAssetFile({ assetId: id, type: AssetFileType.Preview, path: '/preview.jpg' });
    const embedding = newEmbedding();
    ctx.getMock(MachineLearningRepository).detectFaces.mockResolvedValue({
      imageWidth: 400,
      imageHeight: 300,
      faces: [
        { boundingBox: { x1: 51, y1: 26, x2: 100, y2: 84 }, embedding, score: 0.9 },
        { boundingBox: { x1: 300, y1: 100, x2: 350, y2: 160 }, embedding, score: 0.9 },
      ],
    });

    await sut.finish(id);
    const faces = await getFaces(id);
    expect(faces).toHaveLength(2);
    expect(new Set(faces.map(({ personGroupId }) => personGroupId))).toEqual(new Set([person.personGroupId, null]));
    const queued = jobs.queueAll.mock.calls.flatMap(([items]) => items);
    const { ownerId, personGroupId } = person;
    expect(queued).toContainEqual({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
    expect(queued.map(({ name }) => name)).toEqual(
      expect.arrayContaining([JobName.SmartSearch, JobName.Ocr, JobName.FacialRecognition]),
    );
    expect(ctx.getMock(WebsocketRepository).clientSend).toHaveBeenCalledWith(
      'on_asset_update',
      ownerId,
      expect.objectContaining({ id }),
    );
  });
});
