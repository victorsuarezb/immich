import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumUserRole, AssetStatus, JobName } from 'src/enum.js';
import { getUnitEmail } from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsService, SAVE_WAIT_MS } from 'src/folder-permissions/folder-permissions.service.js';
import { RAW_EXCLUSION_PATTERN } from 'src/folder-permissions/raw-files.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

const table = `
root: /mnt/nas
units:
  Familia:
    groups:
      cercana: view
groups:
  cercana: [padre@x.com]
`;

const admin = { id: 'admin', email: 'victor@x.com', isAdmin: true, clusterGroupId: 'cg-admin' };
const padre = { id: 'padre', email: 'padre@x.com', isAdmin: false, clusterGroupId: 'cg-padre' };
const unitEmail = getUnitEmail({ path: 'Familia' });

describe(FolderPermissionsService.name, () => {
  let sut: FolderPermissionsService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(FolderPermissionsService));
    mocks.person.getAll.mockImplementation(() => makeStream([]));
    mocks.album.getMetadataForIds.mockResolvedValue([]);
    mocks.personUser.searchPeopleUsers.mockResolvedValue([]);
    mocks.job.searchJobs.mockResolvedValue([]);
    sut.movableAssetRepository = {
      getForAdoption: vi.fn().mockResolvedValue([]),
      getCoverIds: vi.fn().mockResolvedValue(new Set()),
      deleteEmptyAlbums: vi.fn().mockResolvedValue([]),
    } as any;
  });

  it('applies nothing when the table is invalid', async () => {
    mocks.storage.readFile.mockResolvedValue(Buffer.from('units:\n  ../x:\n'));

    const result = await sut.apply();

    expect(result.applied).toBe(false);
    expect(result.errors).toEqual(['units: "../x" is not a valid folder path']);
    expect(mocks.user.getList).not.toHaveBeenCalled();
  });

  it('does not take the own contributions folder for access to a shared one', async () => {
    (sut as any).snapshot = {
      loadedAt: Date.now(),
      active: true,
      editable: new Map(),
      visible: new Map([
        ['padre', new Set(['familia'])],
        ['nueva', new Set(['inbox'])],
      ]),
      units: new Map([
        ['familia', 'Familia'],
        ['inbox', 'Aportaciones/Nueva'],
      ]),
    };
    await expect(sut.getUserIdsWithAccess()).resolves.toEqual(new Set(['padre']));
  });

  describe('saveTable', () => {
    const input = { root: '/mnt/nas', units: { Familia: {} }, groups: {} };
    const result = { applied: true, actions: [], warnings: [], errors: [] };
    let work: PromiseWithResolvers<typeof result>;

    beforeEach(() => {
      vi.useFakeTimers();
      work = Promise.withResolvers();
      vi.spyOn(sut as any, 'writeAndApply').mockReturnValue(work.promise);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('answers with the result when it is quick', async () => {
      const saved = sut.saveTable(input);
      work.resolve(result);
      await expect(saved).resolves.toEqual({ running: false, ...result });
    });

    it('answers before a long save ends, refuses another one meanwhile and keeps the result', async () => {
      expect(sut.getSaveStatus()).toEqual({ running: false });
      const saved = sut.saveTable(input);
      await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
      await expect(saved).resolves.toEqual({ running: true });
      await expect(sut.saveTable(input)).rejects.toThrow('still being applied');

      work.resolve(result);
      await vi.advanceTimersByTimeAsync(0);
      expect(sut.getSaveStatus()).toEqual({ running: false, ...result });
      await expect(sut.saveTable(input)).resolves.toEqual({ running: false, ...result });
    });

    it('reports an unexpected failure', async () => {
      const saved = sut.saveTable(input);
      work.reject(new Error('disk full'));
      await expect(saved).resolves.toEqual(expect.objectContaining({ running: false, errors: ['disk full'] }));
    });

    it('rejects an invalid table without starting', async () => {
      await expect(sut.saveTable({ units: { '../x': {} } })).rejects.toThrow('is not a valid folder path');
      expect(sut.getSaveStatus()).toEqual({ running: false });
    });
  });

  it('is off without a permission table', async () => {
    mocks.storage.checkFileExists.mockResolvedValue(false);

    await sut.onConfigInit();

    expect(mocks.cron.create).not.toHaveBeenCalled();
  });

  it('creates the unit account, its library and the partner share', async () => {
    mocks.storage.readFile.mockResolvedValue(Buffer.from(table));
    mocks.user.getList.mockResolvedValue([admin, padre] as any);
    mocks.library.getAll.mockResolvedValue([]);
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.user.getAdmin.mockResolvedValue(admin as any);
    mocks.user.getAdminIds.mockResolvedValue(['admin']);
    mocks.user.getByEmail.mockResolvedValue(undefined);
    mocks.clusterGroup.create.mockResolvedValue({ id: 'cg-new' } as any);
    mocks.user.create.mockResolvedValue({ id: 'unit', email: unitEmail, clusterGroupId: 'cg-new' } as any);
    mocks.user.update.mockResolvedValue({} as any);
    mocks.person.reassignCluster.mockResolvedValue();
    mocks.library.create.mockResolvedValue({ id: 'library' } as any);
    mocks.partner.create.mockResolvedValue({} as any);
    mocks.personUser.createAllForOwner.mockResolvedValue([]);

    const result = await sut.apply();

    expect(result.errors).toEqual([]);
    expect(mocks.user.create).toHaveBeenCalledWith(
      expect.objectContaining({ email: unitEmail, name: 'Carpeta: Familia', isAdmin: false }),
    );
    expect(mocks.user.update).toHaveBeenCalledWith('unit', { clusterGroupId: 'cg-admin' });
    expect(mocks.user.update).toHaveBeenCalledWith('padre', { clusterGroupId: 'cg-admin' });
    expect(mocks.library.create).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'unit', name: 'Familia', importPaths: ['/mnt/nas/Familia'] }),
    );
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.LibrarySyncFilesQueueAll, data: { id: 'library' } });
    expect(mocks.partner.create).toHaveBeenCalledWith({ sharedById: 'unit', sharedWithId: 'padre', inTimeline: true });
    expect(mocks.partner.create).toHaveBeenCalledWith({ sharedById: 'unit', sharedWithId: 'admin', inTimeline: true });
    expect(mocks.resource.send).toHaveBeenCalledWith({
      userIds: ['admin', 'padre'],
      changed: ['/folder-permissions/me'],
    });
  });

  it('keeps going when one action fails', async () => {
    mocks.storage.readFile.mockResolvedValue(Buffer.from(table));
    mocks.user.getList.mockResolvedValue([admin, padre] as any);
    mocks.library.getAll.mockResolvedValue([]);
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.user.getAdmin.mockResolvedValue(undefined);
    mocks.user.getByEmail.mockResolvedValue(undefined);
    mocks.user.update.mockResolvedValue({} as any);
    mocks.person.reassignCluster.mockResolvedValue();

    const result = await sut.apply();

    expect(result.applied).toBe(false);
    expect(result.errors).toContain('create account for Familia failed: no administrator');
    expect(mocks.user.update).toHaveBeenCalledWith('padre', { clusterGroupId: 'cg-admin' });
  });
  it('creates a shared album per folder of an existing unit', async () => {
    const unit = { id: 'unit', email: unitEmail, isAdmin: false, clusterGroupId: 'cg-admin' };
    mocks.storage.readFile.mockResolvedValue(Buffer.from(table));
    mocks.user.getList.mockResolvedValue([admin, { ...padre, clusterGroupId: 'cg-admin' }, unit] as any);
    mocks.library.getAll.mockResolvedValue([
      {
        id: 'library',
        ownerId: 'unit',
        importPaths: ['/mnt/nas/Familia'],
        exclusionPatterns: [
          '**/@eaDir/**',
          '**/._*',
          '**/#recycle/**',
          '**/#snapshot/**',
          '**/.stversions/**',
          '**/.stfolder/**',
          RAW_EXCLUSION_PATTERN,
        ],
      },
    ] as any);
    mocks.partner.getAll.mockImplementation((userId: string) =>
      Promise.resolve(
        userId === 'unit'
          ? ([
              { sharedById: 'unit', sharedWithId: 'padre', inTimeline: true },
              { sharedById: 'unit', sharedWithId: 'admin', inTimeline: true },
            ] as any)
          : [],
      ),
    );
    mocks.personUser.createAllForOwner.mockResolvedValue([]);
    mocks.view.getUniqueOriginalPaths.mockResolvedValue(['/mnt/nas/Familia/Navidad 1980']);
    mocks.view.getAssetsByOriginalPath.mockResolvedValue([{ id: 'a1' }, { id: 'a2' }] as any);
    mocks.album.getAll.mockResolvedValue([]);
    mocks.album.create.mockResolvedValue({ id: 'album' } as any);

    const result = await sut.apply();

    expect(result.errors).toEqual([]);
    expect(result.actions).toEqual([]);
    expect(mocks.personUser.createAllForOwner).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'unit', sharedWithIds: expect.arrayContaining(['padre']), role: 'read' }),
    );
    expect(mocks.person.getAll).toHaveBeenCalledWith({ ownerId: 'unit', thumbnailPath: '' });
    expect(mocks.album.create).toHaveBeenCalledWith(
      { albumName: 'Familia/Navidad 1980' },
      ['a1', 'a2'],
      [
        { userId: 'unit', role: AlbumUserRole.Owner },
        { userId: 'admin', role: AlbumUserRole.Viewer },
        { userId: 'padre', role: AlbumUserRole.Viewer },
      ],
      'unit',
    );
  });

  it('takes albums and people away when a folder leaves the table or loses its members', async () => {
    const gone = { id: 'gone', name: 'Carpeta: Viajes', email: getUnitEmail({ path: 'Viajes' }), clusterGroupId: 'cg' };
    const cartas = { id: 'cartas', name: 'Carpeta: Cartas', email: getUnitEmail({ path: 'Cartas' }) };
    mocks.storage.readFile.mockResolvedValue(Buffer.from('root: /mnt/nas\nunits:\n  Cartas:\n'));
    mocks.user.getList.mockResolvedValue([admin, padre, gone, { ...cartas, clusterGroupId: 'cg-admin' }] as any);
    mocks.library.getAll.mockResolvedValue([]);
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.library.create.mockResolvedValue({ id: 'library' } as any);
    mocks.user.getByEmail.mockResolvedValue({ ...cartas, clusterGroupId: 'cg-admin' } as any);
    mocks.partner.create.mockResolvedValue({} as any);
    mocks.personUser.createAllForOwner.mockResolvedValue([]);
    mocks.personUser.searchPeopleUsers.mockImplementation((ownerId: string) =>
      Promise.resolve([
        { personId: `person-${ownerId}`, sharedWithId: 'admin' },
        { personId: `person-${ownerId}`, sharedWithId: 'padre' },
      ] as any),
    );
    mocks.view.getUniqueOriginalPaths.mockResolvedValue([]);
    mocks.album.getAll.mockImplementation((ownerId: string) =>
      Promise.resolve([
        {
          id: `album-${ownerId}`,
          albumName: ownerId === 'gone' ? 'Viajes' : 'Cartas',
          albumUsers: [
            { role: AlbumUserRole.Owner, user: { id: ownerId } },
            { role: AlbumUserRole.Viewer, user: { id: 'padre' } },
          ],
        },
      ] as any),
    );
    mocks.album.getAssetIds.mockResolvedValue(new Set());
    mocks.albumUser.delete.mockResolvedValue();

    const result = await sut.apply();

    expect(result.errors).toEqual([]);
    expect(mocks.personUser.deleteAll).toHaveBeenCalledWith('cartas', [
      expect.objectContaining({ sharedWithId: 'padre' }),
    ]);
    expect(mocks.personUser.deleteAll).toHaveBeenCalledWith('gone', [
      expect.objectContaining({ sharedWithId: 'admin' }),
      expect.objectContaining({ sharedWithId: 'padre' }),
    ]);
    expect(mocks.albumUser.delete).toHaveBeenCalledWith({ albumId: 'album-gone', userId: 'padre' });
    expect(mocks.albumUser.delete).toHaveBeenCalledWith({ albumId: 'album-cartas', userId: 'padre' });
  });

  it('removes the albums without photos of the folder accounts only', async () => {
    const familia = { id: 'familia', email: getUnitEmail({ path: 'Familia' }), clusterGroupId: 'cg-admin' };
    const gone = { id: 'gone', email: getUnitEmail({ path: 'Viajes' }), clusterGroupId: 'cg-admin' };
    mocks.user.getList.mockResolvedValue([admin, padre, familia, gone] as any);
    mocks.library.getAll.mockResolvedValue([]);
    mocks.partner.getAll.mockResolvedValue([]);
    vi.mocked(sut.movableAssetRepository.deleteEmptyAlbums).mockResolvedValue([
      { id: 'album-boda', albumName: 'Familia/Boda', userIds: ['familia', 'admin'] },
      { id: 'album-playa', albumName: 'Familia/Playa', userIds: ['familia', 'admin', 'padre'] },
    ]);

    await expect((sut as any).syncAlbums({ root: '/mnt/nas', units: [], groups: {} })).resolves.toEqual([]);

    expect(sut.movableAssetRepository.deleteEmptyAlbums).toHaveBeenCalledExactlyOnceWith(['familia', 'gone']);
    expect(mocks.resource.send).toHaveBeenCalledExactlyOnceWith({
      userIds: ['familia', 'admin', 'padre'],
      changed: ['/albums'],
    });
  });

  it('reports empty albums that could not be removed without stopping', async () => {
    mocks.user.getList.mockResolvedValue([admin] as any);
    mocks.library.getAll.mockResolvedValue([]);
    mocks.partner.getAll.mockResolvedValue([]);
    vi.mocked(sut.movableAssetRepository.deleteEmptyAlbums).mockRejectedValue(new Error('connection lost'));

    await expect((sut as any).syncAlbums({ root: '/mnt/nas', units: [], groups: {} })).resolves.toEqual([
      'removing empty albums failed: connection lost',
    ]);
  });

  it('keeps the photos, people and tags of a subfolder that gets its own permissions', async () => {
    const boda = getUnitEmail({ path: 'Personal/Boda' });
    const personal = { id: 'personal', email: getUnitEmail({ path: 'Personal' }), clusterGroupId: 'cg-admin' };
    const created = { id: 'boda', email: boda, clusterGroupId: 'cg-admin' };
    const users: any[] = [admin, { ...padre, clusterGroupId: 'cg-admin' }, personal];
    const libraries: any[] = [
      { id: 'lib-personal', ownerId: 'personal', importPaths: ['/mnt/nas/Personal'], exclusionPatterns: [] },
    ];
    const asset = {
      id: 'photo',
      ownerId: 'personal',
      libraryId: 'lib-personal',
      originalPath: '/mnt/nas/Personal/Boda/a.jpg',
      sidecarPath: null,
      livePhotoVideoId: null,
    };
    const getForAdoption = vi.fn((ownerId: string) => Promise.resolve(ownerId === 'boda' ? [asset] : []));
    const move = vi.fn();
    sut.movableAssetRepository = {
      getForAdoption,
      getCoverIds: vi.fn().mockResolvedValue(new Set()),
      move,
      getFaces: vi.fn().mockResolvedValue([{ id: 'face', personGroupId: 'ana' }]),
    } as any;
    vi.spyOn(sut as any, 'getTagValues').mockResolvedValue(['Boda']);
    vi.spyOn(sut as any, 'syncAlbums').mockResolvedValue([]);
    const applyTags = vi.spyOn(sut as any, 'applyTagValues').mockResolvedValue({ tagged: 1, untagged: 0 });
    mocks.storage.readFile.mockResolvedValue(
      Buffer.from('root: /mnt/nas\nunits:\n  Personal:\n  Personal/Boda:\n    people:\n      padre@x.com: view\n'),
    );
    mocks.user.getList.mockImplementation(() => Promise.resolve([...users]));
    mocks.user.getAdmin.mockResolvedValue(admin as any);
    mocks.user.getAdminIds.mockResolvedValue(['admin']);
    mocks.user.getByEmail.mockImplementation((email) => Promise.resolve(users.find((user) => user.email === email)));
    mocks.clusterGroup.create.mockResolvedValue({ id: 'cg-new' } as any);
    mocks.user.create.mockImplementation(() => {
      users.push(created);
      return Promise.resolve(created as any);
    });
    mocks.user.update.mockResolvedValue({} as any);
    mocks.person.reassignCluster.mockResolvedValue();
    mocks.library.getAll.mockImplementation(() => Promise.resolve([...libraries]));
    mocks.library.create.mockImplementation((library) => {
      libraries.push({ ...library, id: 'lib-boda' });
      return Promise.resolve({ id: 'lib-boda' } as any);
    });
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.partner.create.mockResolvedValue({} as any);
    mocks.personUser.createAllForOwner.mockResolvedValue([]);
    mocks.person.getByGroupId.mockImplementation(({ ownerId }: any) =>
      Promise.resolve(ownerId === 'personal' ? ({ name: 'Ana Pérez', birthDate: null } as any) : undefined),
    );

    const result = await sut.apply();

    expect(result.errors).toEqual([]);
    expect(getForAdoption).toHaveBeenCalledWith('personal', ['boda'], '/mnt/nas/Personal', ['/mnt/nas/Personal/Boda']);
    expect(mocks.resource.send).toHaveBeenCalledWith(
      expect.objectContaining({ changed: ['/assets', '/albums', '/folder-permissions/view'] }),
    );
    expect(move).toHaveBeenCalledExactlyOnceWith(
      asset,
      expect.objectContaining({
        originalPath: asset.originalPath,
        libraryId: 'lib-boda',
        ownerId: 'boda',
        leaveAlbum: 'Personal/Boda',
      }),
    );
    expect(mocks.person.create).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'boda', personGroupId: 'ana', name: 'Ana Pérez' }),
    );
    expect(applyTags).toHaveBeenCalledWith('boda', ['photo'], ['Boda'], []);
    const scan = mocks.job.queue.mock.calls.findIndex(([{ name }]) => name === JobName.LibrarySyncFilesQueueAll);
    expect(move.mock.invocationCallOrder[0]).toBeLessThan(mocks.job.queue.mock.invocationCallOrder[scan]);
  });

  it('only syncs albums after library scans once the table is loaded', async () => {
    vi.useFakeTimers();
    const syncAlbums = vi.spyOn(sut as any, 'syncAlbums').mockResolvedValue([]);

    sut.onJobSuccess({ job: { name: JobName.LibrarySyncFiles, data: {} } as any });
    await vi.runAllTimersAsync();
    expect(syncAlbums).not.toHaveBeenCalled();

    (sut as any).table = { root: '/mnt/nas', units: [] };
    sut.onJobSuccess({ job: { name: JobName.AssetExtractMetadata, data: {} } as any });
    sut.onJobSuccess({ job: { name: JobName.LibrarySyncFiles, data: {} } as any });
    sut.onJobSuccess({ job: { name: JobName.LibrarySyncFiles, data: {} } as any });
    await vi.runAllTimersAsync();

    expect(syncAlbums).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('shares the people of the folders once faces are found or read from the files', async () => {
    vi.useFakeTimers();
    const table = { root: '/mnt/nas', units: [] };
    vi.spyOn(sut as any, 'loadTable').mockResolvedValue(table);
    const sharePeople = vi.spyOn(sut as any, 'sharePeople').mockResolvedValue(undefined);
    const syncAlbums = vi.spyOn(sut as any, 'syncAlbums').mockResolvedValue([]);
    (sut as any).table = table;

    sut.onJobSuccess({ job: { name: JobName.AssetExtractMetadata, data: {} } as any });
    sut.onJobSuccess({ job: { name: JobName.FacialRecognition, data: {} } as any });
    sut.onJobSuccess({ job: { name: JobName.AssetExtractMetadata, data: {} } as any });
    await vi.runAllTimersAsync();

    expect(sharePeople).toHaveBeenCalledTimes(1);
    expect(sharePeople).toHaveBeenCalledWith(table);
    expect(syncAlbums).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('makes the missing face pictures of the people of a folder', async () => {
    mocks.person.getAll.mockImplementation(() =>
      makeStream([
        { ownerId: 'unit', personGroupId: 'guillem', faceAssetId: 'face-1' },
        { ownerId: 'unit', personGroupId: 'isabel', faceAssetId: null },
        { ownerId: 'unit', personGroupId: 'empty', faceAssetId: null },
      ] as any),
    );
    mocks.person.getRandomFace.mockImplementation((personGroupId) =>
      Promise.resolve(personGroupId === 'isabel' ? ({ id: 'face-2' } as any) : undefined),
    );
    mocks.person.update.mockResolvedValue({} as any);

    await (sut as any).queueMissingPersonThumbnails('unit');

    expect(mocks.person.getAll).toHaveBeenCalledWith({ ownerId: 'unit', thumbnailPath: '' });
    expect(mocks.job.queueAll).toHaveBeenCalledWith([
      { name: JobName.PersonGenerateThumbnail, data: { ownerId: 'unit', personGroupId: 'guillem' } },
      { name: JobName.PersonGenerateThumbnail, data: { ownerId: 'unit', personGroupId: 'isabel' } },
    ]);
    expect(mocks.person.update).toHaveBeenCalledExactlyOnceWith({
      ownerId: 'unit',
      personGroupId: 'isabel',
      faceAssetId: 'face-2',
    });
  });

  it('removes the face pictures taken from folders their viewer cannot see', async () => {
    sut.faceRepository = {
      dropUnseenPictures: vi.fn().mockResolvedValue(['/data/thumbs/padre/ana.webp', '/data/thumbs/padre/luis.webp']),
    } as any;
    mocks.storage.unlink.mockRejectedValueOnce(new Error('missing'));
    mocks.storage.unlink.mockResolvedValue();

    await (sut as any).dropUnseenPictures();

    expect(mocks.storage.unlink.mock.calls).toEqual([
      ['/data/thumbs/padre/ana.webp'],
      ['/data/thumbs/padre/luis.webp'],
    ]);
  });

  it('lets members follow live changes of the folders they can see', async () => {
    (sut as any).snapshot = {
      loadedAt: Date.now(),
      editable: new Map(),
      visible: new Map([['padre', new Set(['unit'])]]),
    };

    sut.onAppBootstrap();
    const roomsFn = mocks.websocket.setRoomsFn.mock.calls[0][0];

    await expect(roomsFn({ user: { id: 'padre' } } as any)).resolves.toEqual(['unit']);
    await expect(roomsFn({ user: { id: 'amiga' } } as any)).resolves.toEqual([]);
    await expect(roomsFn({ user: { id: 'padre' }, sharedLink: {} } as any)).resolves.toEqual([]);
  });

  describe('tags', () => {
    const photo = '00000000-0000-4000-8000-000000000001';
    const editor = { user: { id: 'padre', email: 'padre@x.com' } } as any;

    beforeEach(() => {
      (sut as any).snapshot = {
        loadedAt: Date.now(),
        editable: new Map([['padre', new Set(['unit'])]]),
        visible: new Map([['padre', new Set(['unit', 'other'])]]),
      };
    });

    it('refuses tags on photos of folders the user cannot edit', async () => {
      mocks.asset.getByIds.mockResolvedValue([{ id: photo, ownerId: 'other' }] as any);

      await expect(sut.updateTagsForAssets(editor, { assetIds: [photo], add: ['Navidad'] })).rejects.toThrow(
        'You cannot edit this folder',
      );
      expect(mocks.tag.upsertAssetIds).not.toHaveBeenCalled();
    });

    it('tags photos of shared folders by name in the folder account and logs the change', async () => {
      const appendChange = vi.spyOn(sut as any, 'appendChange').mockResolvedValue(undefined);
      mocks.asset.getByIds.mockResolvedValue([{ id: photo, ownerId: 'unit' }] as any);
      mocks.asset.getById.mockResolvedValue({ id: photo, ownerId: 'unit', exifInfo: {} } as any);
      mocks.asset.getForUpdateTags.mockResolvedValue({ tags: [{ value: 'Playa' }] } as any);
      mocks.tag.upsertValue.mockResolvedValue({ id: 'tag-navidad', value: 'Navidad' } as any);
      mocks.tag.upsertAssetIds.mockResolvedValue([{ tagId: 'tag-navidad', assetId: photo }] as any);
      mocks.tag.getByValue.mockResolvedValue({ id: 'tag-playa', value: 'Playa' } as any);
      mocks.tag.deleteAssetIds.mockResolvedValue([{ tagId: 'tag-playa', assetId: photo }] as any);

      await expect(
        sut.updateTagsForAssets(editor, { assetIds: [photo], add: ['Navidad'], remove: ['Playa'] }),
      ).resolves.toEqual({ tagged: 1, untagged: 1 });

      expect(mocks.tag.upsertValue).toHaveBeenCalledWith({ userId: 'unit', value: 'Navidad', parentId: undefined });
      expect(mocks.tag.getByValue).toHaveBeenCalledWith('unit', 'Playa');
      expect(mocks.tag.deleteAssetIds).toHaveBeenCalledWith(['tag-playa'], [photo]);
      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: 'unit',
          method: 'TAGS',
          body: { add: ['Navidad'], remove: ['Playa'] },
          before: [expect.objectContaining({ id: photo, tags: ['Playa'] })],
        }),
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetTag', { assetId: photo, userId: 'unit' });
    });

    it('lists one tag per name from the user and the folders they can see', async () => {
      mocks.tag.getAll.mockImplementation((userId: string) =>
        Promise.resolve(
          (
            {
              padre: [{ id: 'p-navidad', value: 'Navidad' }],
              unit: [
                { id: 'u-navidad', value: 'Navidad' },
                { id: 'u-boda', value: 'Boda' },
              ],
              other: [{ id: 'o-viaje', value: 'Viaje' }],
            } as any
          )[userId] ?? [],
        ),
      );

      const tags = await sut.getSearchableTags(editor);

      expect(tags.map(({ id, value }) => [id, value])).toEqual([
        ['u-boda', 'Boda'],
        ['p-navidad', 'Navidad'],
        ['o-viaje', 'Viaje'],
      ]);
    });
  });

  describe('people', () => {
    const photo = '00000000-0000-4000-8000-000000000001';
    const face = '00000000-0000-4000-8000-000000000002';
    const ana = '00000000-0000-4000-8000-000000000003';
    const unitId = '00000000-0000-4000-8000-000000000004';
    const session = { id: 'session', hasElevatedPermission: false };
    const editor = { user: { id: 'padre', email: 'padre@x.com', isAdmin: false }, session } as any;
    const viewer = { user: { id: 'amiga', email: 'amiga@x.com', isAdmin: false }, session } as any;
    const person = (ownerId: string, name: string) => ({
      ownerId,
      personGroupId: ana,
      name,
      birthDate: null,
    });
    let faces: any;
    let appendChange: any;

    beforeEach(() => {
      (sut as any).snapshot = {
        loadedAt: Date.now(),
        active: true,
        editable: new Map([['padre', new Set([unitId])]]),
        visible: new Map([
          ['padre', new Set([unitId])],
          ['amiga', new Set([unitId])],
        ]),
        units: new Map([
          [unitId, 'Familia'],
          ['other-unit', 'Personal'],
        ]),
      };
      faces = {
        getFaces: vi.fn().mockResolvedValue([{ id: face, assetId: photo, personId: null }]),
        getAssetIds: vi.fn().mockResolvedValue([{ id: face, assetId: photo }]),
        assign: vi.fn(),
        restore: vi.fn(),
        remove: vi.fn(),
      };
      sut.faceRepository = faces;
      appendChange = vi.spyOn(sut as any, 'appendChange').mockResolvedValue(undefined);
      mocks.user.get.mockResolvedValue({ id: unitId, isAdmin: false, email: unitEmail, name: 'Carpeta' } as any);
      mocks.asset.getByIds.mockResolvedValue([{ id: photo, ownerId: unitId }] as any);
      mocks.asset.getById.mockResolvedValue({ id: photo, ownerId: unitId, exifInfo: {} } as any);
      mocks.personUser.createAllForOwner.mockResolvedValue([{}] as any);
    });

    it('lets an editor move a face to a person the folder did not have yet and shares it', async () => {
      const tasks: (() => Promise<void>)[] = [];
      mocks.person.getByGroupId.mockImplementation(({ ownerId }: any) =>
        Promise.resolve(ownerId === 'padre' ? (person('padre', 'Ana Pérez') as any) : undefined),
      );

      const auth = await sut.delegate(
        { method: 'PUT', path: `/api/faces/${ana}`, body: { id: face }, header: unitId },
        editor,
        (task) => {
          tasks.push(task);
        },
      );

      expect(auth.user.id).toBe(unitId);
      expect(mocks.person.create).toHaveBeenCalledWith({
        ownerId: unitId,
        personGroupId: ana,
        name: 'Ana Pérez',
        birthDate: null,
      });
      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({
          before: [expect.objectContaining({ id: photo, faces: [{ id: face, personId: null }] })],
        }),
      );

      await tasks[0]();
      expect(mocks.personUser.createAllForOwner).toHaveBeenCalledWith({
        ownerId: unitId,
        sharedWithIds: ['amiga'],
        role: 'read',
      });
      expect(mocks.personUser.createAllForOwner).toHaveBeenCalledWith({
        ownerId: unitId,
        sharedWithIds: ['padre'],
        role: 'write',
      });
    });

    it('adds a face with an API key only when it is of the administrator', async () => {
      mocks.person.getByGroupId.mockResolvedValue(person(unitId, 'Ana Pérez') as any);
      const request = { method: 'POST', path: '/api/faces', body: { assetId: photo, personId: ana }, header: unitId };
      const withKey = { ...editor, session: undefined, apiKey: { id: 'key' } } as any;

      await expect(sut.delegate(request, withKey)).rejects.toThrow('only available when signed in');
      expect(appendChange).not.toHaveBeenCalled();

      const adminKey = { ...withKey, user: { ...withKey.user, isAdmin: true } };
      await expect(sut.delegate(request, adminKey)).resolves.toMatchObject({ user: { id: unitId, isAdmin: false } });
      expect(appendChange).toHaveBeenCalledTimes(1);
    });

    it('refuses faces of photos from another folder', async () => {
      mocks.asset.getByIds.mockResolvedValue([{ id: photo, ownerId: 'other' }] as any);

      await expect(
        sut.delegate({ method: 'DELETE', path: `/api/faces/${face}`, body: { force: false }, header: unitId }, editor),
      ).rejects.toThrow('You cannot edit this folder');
    });

    it('refuses people the editor cannot see', async () => {
      mocks.person.getByGroupId.mockResolvedValue(undefined);

      await expect(
        sut.delegate({ method: 'PUT', path: `/api/faces/${ana}`, body: { id: face }, header: unitId }, editor),
      ).rejects.toThrow('You cannot use this person');
    });

    it('spreads a name given by an editor to everyone who had the old one and logs it', async () => {
      const tasks: (() => Promise<void>)[] = [];
      mocks.person.getForMergePerson
        .mockResolvedValueOnce([
          person('padre', ''),
          person(unitId, ''),
          person('amiga', ''),
          person('nieto', 'Abuela'),
        ] as any)
        .mockResolvedValueOnce([
          person('padre', 'Ana Pérez'),
          person(unitId, 'Ana Pérez'),
          person('amiga', ''),
          person('nieto', 'Abuela'),
        ] as any)
        .mockResolvedValueOnce([
          person('padre', 'Ana Pérez'),
          person(unitId, 'Ana Pérez'),
          person('amiga', 'Ana Pérez'),
          person('nieto', 'Abuela'),
        ] as any);

      const auth = await sut.delegate(
        { method: 'PATCH', path: `/api/people/${ana}`, body: { name: 'Ana Pérez' }, header: undefined },
        editor,
        (task) => {
          tasks.push(task);
        },
      );
      expect(auth).toBe(editor);
      await tasks[0]();

      expect(mocks.person.update).toHaveBeenCalledTimes(1);
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: 'amiga',
        personGroupId: ana,
        name: 'Ana Pérez',
        birthDate: undefined,
      });
      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'PERSON',
          body: { name: 'Ana Pérez', birthDate: null },
          people: [
            { ownerId: 'padre', personId: ana, name: '', birthDate: null },
            { ownerId: unitId, personId: ana, name: '', birthDate: null },
            { ownerId: 'amiga', personId: ana, name: '', birthDate: null },
          ],
        }),
      );
    });

    it('does not let viewers rename people of shared folders', async () => {
      mocks.person.getForMergePerson.mockResolvedValue([person('amiga', ''), person(unitId, '')] as any);

      await expect(
        sut.delegate(
          {
            method: 'PATCH',
            path: `/api/people/${ana}`,
            body: { name: 'Mi amiga', userId: 'amiga' },
            header: undefined,
          },
          viewer,
        ),
      ).rejects.toThrow('Only editors can rename people of shared folders');
    });

    it('lets viewers name people of their own photos', async () => {
      const tasks: (() => Promise<void>)[] = [];
      mocks.person.getForMergePerson.mockResolvedValue([person('amiga', '')] as any);

      await sut.delegate(
        { method: 'PATCH', path: `/api/people/${ana}`, body: { name: 'Mi amiga' }, header: undefined },
        viewer,
        (task) => {
          tasks.push(task);
        },
      );

      expect(tasks).toEqual([]);
    });

    it('acts as the folder only for the cover and only for editors with a session', async () => {
      const request = {
        method: 'PATCH',
        path: `/api/albums/${ana}`,
        body: { albumThumbnailAssetId: photo },
        header: undefined,
      };
      const albumUsers = [{ role: AlbumUserRole.Owner, user: { id: unitId } }];
      mocks.album.getById.mockResolvedValue({ id: ana, albumUsers } as any);

      await expect(sut.delegate(request, editor)).resolves.toMatchObject({ user: { id: unitId, isAdmin: false } });
      await expect(sut.delegate(request, viewer)).resolves.toBe(viewer);
      const withKey = { ...editor, session: undefined, apiKey: { id: 'key' } };
      await expect(sut.delegate(request, withKey)).resolves.toBe(withKey);
      const rename = { ...request, body: { albumName: 'Otra' } };
      await expect(sut.delegate(rename, editor)).resolves.toBe(editor);
      expect(appendChange).not.toHaveBeenCalled();

      mocks.album.getById.mockResolvedValue({ id: ana, albumUsers: [{ role: 'owner', user: { id: 'nieto' } }] } as any);
      await expect(sut.delegate(request, editor)).resolves.toBe(editor);
    });

    it('undoes a face change', async () => {
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([
        {
          at: '1',
          userId: 'padre',
          email: 'padre@x.com',
          ownerId: unitId,
          method: 'PUT',
          path: `/api/faces/${ana}`,
          body: { id: face },
          before: [{ id: photo, faces: [{ id: face, personId: null }] }],
        },
      ]);
      faces.getFaces.mockResolvedValue([{ id: face, assetId: photo, personId: ana }]);

      await sut.undoChange(editor, '1');

      expect(faces.assign).toHaveBeenCalledWith(face, null);
      expect(mocks.asset.upsertExif).not.toHaveBeenCalled();
    });

    it('undoes a face change after the photo went to another folder', async () => {
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([
        {
          at: '1',
          userId: 'padre',
          email: 'padre@x.com',
          ownerId: unitId,
          method: 'PUT',
          path: `/api/faces/${ana}`,
          body: { id: face },
          before: [{ id: photo, faces: [{ id: face, personId: null }] }],
        },
      ]);
      faces.getFaces.mockResolvedValue([{ id: face, assetId: photo, personId: ana }]);

      mocks.asset.getById.mockResolvedValue({ id: photo, ownerId: 'other-unit', exifInfo: {} } as any);

      await sut.undoChange(editor, '1');

      expect(faces.assign).toHaveBeenCalledWith(face, null);
      expect(mocks.asset.upsertExif).not.toHaveBeenCalled();
    });

    it('undoes a name change only where the name was not changed again', async () => {
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([
        {
          at: '1',
          userId: 'padre',
          email: 'padre@x.com',
          ownerId: 'padre',
          method: 'PERSON',
          path: `/api/people/${ana}`,
          body: { name: 'Ana Pérez', birthDate: null },
          before: [],
          people: [
            { ownerId: 'padre', personId: ana, name: 'Ana', birthDate: null },
            { ownerId: 'amiga', personId: ana, name: '', birthDate: null },
          ],
        },
      ]);
      mocks.person.getForMergePerson.mockResolvedValue([person('padre', 'Ana Pérez'), person('amiga', 'Anita')] as any);

      await sut.undoChange(editor, '1');

      expect(mocks.person.update).toHaveBeenCalledTimes(1);
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: 'padre',
        personGroupId: ana,
        name: 'Ana',
        birthDate: undefined,
      });
    });

    it('redoes an undone face change and remembers which faces an undo touched', async () => {
      const change = {
        at: '1',
        userId: 'padre',
        email: 'padre@x.com',
        ownerId: unitId,
        method: 'POST',
        path: '/api/faces',
        body: { assetId: photo, personId: ana },
        before: [{ id: photo, faces: [] }],
      };
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change]);
      faces.getFaces.mockResolvedValue([{ id: face, assetId: photo, personId: ana }]);

      await sut.undoChange(editor, '1');

      expect(faces.remove).toHaveBeenCalledWith(face);
      const undo = appendChange.mock.calls.at(-1)[0];
      expect(undo).toEqual(expect.objectContaining({ method: 'UNDO', undoOf: '1', body: { faceIds: [face] } }));

      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change, { ...undo, at: '2' }]);
      faces.getFaces.mockResolvedValue([]);
      mocks.person.getByGroupId.mockResolvedValue({ id: ana } as any);

      await sut.redoChange(editor, '1');

      expect(faces.restore).toHaveBeenCalledWith(face, ana);
      expect(appendChange).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'REDO', redoOf: '1' }));
    });

    it('redoes a name change only where the undone name is still there', async () => {
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([
        {
          at: '1',
          userId: 'padre',
          email: 'padre@x.com',
          ownerId: 'padre',
          method: 'PERSON',
          path: `/api/people/${ana}`,
          body: { name: 'Ana Pérez', birthDate: null },
          before: [],
          people: [
            { ownerId: 'padre', personId: ana, name: 'Ana', birthDate: null },
            { ownerId: 'amiga', personId: ana, name: '', birthDate: null },
          ],
        },
        {
          at: '2',
          userId: 'admin',
          email: 'admin@x.com',
          ownerId: 'padre',
          method: 'UNDO',
          path: '',
          body: {},
          before: [],
          people: [
            { ownerId: 'padre', personId: ana, name: 'Ana Pérez', birthDate: null },
            { ownerId: 'amiga', personId: ana, name: 'Ana Pérez', birthDate: null },
          ],
          undoOf: '1',
        },
      ]);
      mocks.person.getForMergePerson.mockResolvedValue([person('padre', 'Ana'), person('amiga', 'Anita')] as any);

      await expect(sut.undoChange(editor, '1')).rejects.toThrow('This change was already undone');
      await sut.redoChange(editor, '1');

      expect(mocks.person.update).toHaveBeenCalledTimes(1);
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: 'padre',
        personGroupId: ana,
        name: 'Ana Pérez',
        birthDate: undefined,
      });
    });

    it('refuses to redo a change that is not undone', async () => {
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([
        { at: '1', userId: 'p', email: 'p@x.com', ownerId: 'p', method: 'PATCH', path: '', body: {}, before: [] },
      ]);

      await expect(sut.redoChange(editor, '1')).rejects.toThrow('This change is not undone');
    });

    it('only lets the administrator merge people', async () => {
      const request = { method: 'POST', path: '/api/people/merge', body: { ids: [ana] }, header: undefined };

      await expect(sut.delegate(request, viewer)).rejects.toThrow('Only the administrator can merge people');
      await expect(
        sut.delegate({ ...request, path: `/api/people/${ana}/merge`, body: { ids: [] } }, viewer),
      ).rejects.toThrow('Only the administrator can merge people');
      await expect(
        sut.delegate(request, { ...editor, user: { ...editor.user, isAdmin: true } }),
      ).resolves.toBeDefined();
    });

    it('finishes a merge by the administrator in every account', async () => {
      const ines = '00000000-0000-4000-8000-000000000005';
      const admin = { user: { id: 'admin', email: 'victor@x.com', isAdmin: true }, session } as any;
      const tasks: (() => Promise<void>)[] = [];
      mocks.person.getByGroupId.mockResolvedValue({ name: 'x' } as any);
      mocks.person.getForMergePerson.mockResolvedValue([
        { ownerId: unitId, personGroupId: ana, name: 'Ana Pérez', birthDate: null },
        { ownerId: unitId, personGroupId: ines, name: 'Ana Perez', birthDate: '1950-01-01' },
        { ownerId: 'amiga', personGroupId: ines, name: 'Ana Perez', birthDate: null },
      ] as any);
      mocks.person.delete.mockResolvedValue([{ thumbnailPath: '/thumbs/x.jpeg' }] as any);
      mocks.storage.unlink.mockResolvedValue();

      await sut.delegate(
        { method: 'POST', path: '/api/people/merge', body: { ids: [ana, ines] }, header: undefined },
        admin,
        (task) => {
          tasks.push(task);
        },
      );
      await tasks[0]();

      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({ oldPersonGroupId: ines, newPersonGroupId: ana });
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: unitId,
        personGroupId: ana,
        name: undefined,
        birthDate: '1950-01-01',
      });
      expect(mocks.person.delete).toHaveBeenCalledWith([ines], unitId);
      expect(mocks.storage.unlink).toHaveBeenCalledWith('/thumbs/x.jpeg');
      expect(mocks.person.updateGroupId).toHaveBeenCalledWith({
        ownerId: 'amiga',
        oldPersonGroupId: ines,
        newPersonGroupId: ana,
      });
      expect(mocks.person.deleteEmptyGroups).toHaveBeenCalled();
      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'MERGE', body: { into: 'x', merged: ['x'] } }),
      );
    });
  });

  describe('contributions', () => {
    const unitId = '6f2b9c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
    const inboxId = '0b9c4d2e-1f3a-4c5b-9d8e-6f7081a2b3c5';
    const inbox = 'Aportaciones/Jose Suarez';
    const editor = { user: { id: 'padre', email: 'padre@x.com', name: 'José Suárez', isAdmin: false } } as any;
    const viewer = { user: { id: 'madre', email: 'madre@x.com', name: 'Madre', isAdmin: false } } as any;
    const admin = { user: { id: 'admin', email: 'victor@x.com', name: 'Víctor', isAdmin: true } } as any;
    let root: string;
    let appendChange: any;

    const upload = async (name: string) => {
      const path = join(root, `upload-${Math.random()}`);
      await writeFile(path, 'jpeg');
      return { path, originalname: Buffer.from(name, 'utf8').toString('latin1') };
    };

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'contributions-'));
      await mkdir(join(root, 'nas', 'Familia'), { recursive: true });
      mocks.storage.readFile.mockResolvedValue(Buffer.from(`root: ${join(root, 'nas')}\nunits:\n  Familia: {}\n`));
      mocks.library.getAll.mockResolvedValue([
        { id: 'library', ownerId: unitId },
        { id: 'inbox-library', ownerId: inboxId },
      ] as any);
      mocks.user.getList.mockResolvedValue([
        { id: 'padre', email: 'padre@x.com', name: 'José Suárez' },
        { id: 'madre', email: 'madre@x.com', name: 'Madre' },
      ] as any);
      mocks.album.getAll.mockResolvedValue([
        { albumName: 'Familia/Bodas' },
        { albumName: 'Familia' },
        { albumName: 'Otra carpeta' },
      ] as any);
      (sut as any).snapshot = {
        loadedAt: Date.now(),
        active: true,
        editable: new Map([['padre', new Set([unitId, inboxId])]]),
        visible: new Map([
          ['padre', new Set([unitId, inboxId])],
          ['madre', new Set([unitId])],
        ]),
        units: new Map([
          [unitId, 'Familia'],
          [inboxId, inbox],
        ]),
      };
      sut.trashFolder = join(root, 'trash');
      appendChange = vi.spyOn(sut as any, 'appendChange').mockResolvedValue(undefined);
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('lists the folders where the user can add photos', async () => {
      await expect(sut.getContributionFolders(editor)).resolves.toEqual({
        inbox,
        folders: [{ ownerId: unitId, path: 'Familia', albums: ['Familia', 'Familia/Bodas'] }],
      });
      await expect(sut.getContributionFolders(viewer)).resolves.toEqual({ inbox: 'Aportaciones/Madre', folders: [] });
      const stranger = { user: { id: 'x', email: 'x@x.com', name: 'X', isAdmin: false } } as any;
      await expect(sut.getContributionFolders(stranger)).resolves.toEqual({ inbox: null, folders: [] });
    });

    it('saves photos in the contributions folder of the person who adds them and imports them', async () => {
      const folder = join(root, 'nas', 'Aportaciones', 'Jose Suarez');

      await expect(sut.contribute(editor, '', await upload('Boda 1978.jpg'), { inbox: true })).resolves.toEqual({
        file: 'Boda 1978.jpg',
      });
      await expect(sut.contribute(editor, '', await upload('boda 1978.JPG'), { inbox: true })).resolves.toEqual({
        file: 'boda 1978 (2).JPG',
      });

      const saved = await readdir(folder);
      expect(saved.toSorted()).toEqual(['Boda 1978.jpg', 'boda 1978 (2).JPG']);
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.LibrarySyncFiles,
        data: { libraryId: 'inbox-library', paths: [join(folder, 'Boda 1978.jpg')] },
      });
    });

    it('prepares the contributions folder the first time someone uses it, even if they only view', async () => {
      const apply = vi.spyOn(sut, 'apply').mockResolvedValue({} as any);

      await sut.contribute(viewer, '', await upload('a.jpg'), { inbox: true });

      expect(await readdir(join(root, 'nas', 'Aportaciones', 'Madre'))).toEqual(['a.jpg']);
      expect(apply).toHaveBeenCalled();
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.user.getByEmail).toHaveBeenCalledWith(getUnitEmail({ path: 'Aportaciones/Madre' }));
      const table = await sut.loadTable();
      expect(table.units.map(({ path }) => path)).toEqual(['Familia', 'Aportaciones/Madre']);
      expect(table.units[1].people).toEqual({ 'madre@x.com': 'edit' });
    });

    it('imports the photo when its contributions folder comes back after being moved away', async () => {
      vi.spyOn(sut, 'apply').mockResolvedValue({} as any);
      mocks.user.getByEmail.mockResolvedValue({ id: inboxId } as any);

      await sut.contribute(viewer, '', await upload('a.jpg'), { inbox: true });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.LibrarySyncFiles,
        data: { libraryId: 'inbox-library', paths: [join(root, 'nas', 'Aportaciones', 'Madre', 'a.jpg')] },
      });
    });

    it('saves photos straight into an album of the folder', async () => {
      await mkdir(join(root, 'nas', 'Familia', 'Bodas'));

      await sut.contribute(editor, unitId, await upload('a.jpg'), { album: 'Familia/Bodas' });
      await expect(sut.contribute(editor, unitId, await upload('b.jpg'), { album: 'Otra carpeta' })).rejects.toThrow(
        'This album does not belong to the folder',
      );
      await sut.finishContribution(editor, { ownerId: unitId, files: ['a.jpg'], album: 'Familia/Bodas' });

      expect(await readdir(join(root, 'nas', 'Familia', 'Bodas'))).toEqual(['a.jpg']);
      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({ body: { folder: 'Familia/Bodas', files: ['a.jpg'] } }),
      );
    });

    it('creates a new folder inside a folder the editor can edit', async () => {
      mocks.storage.readFile.mockResolvedValue(
        Buffer.from(`root: ${join(root, 'nas')}\nunits:\n  Familia: {}\n  Familia/Rama: {}\n`),
      );

      await sut.contribute(editor, unitId, await upload('a.jpg'), { newFolder: 'Navidades 2027' });
      await sut.contribute(editor, unitId, await upload('b.jpg'), {
        album: 'Familia/Bodas',
        newFolder: 'Boda de Ana',
      });
      await expect(sut.contribute(editor, unitId, await upload('c.jpg'), { newFolder: 'Rama' })).rejects.toThrow(
        'That folder has its own permissions',
      );
      await expect(sut.contribute(editor, unitId, await upload('c.jpg'), { newFolder: ' / ' })).rejects.toThrow(
        'The new folder needs a name',
      );

      expect(await readdir(join(root, 'nas', 'Familia', 'Navidades 2027'))).toEqual(['a.jpg']);
      expect(await readdir(join(root, 'nas', 'Familia', 'Bodas', 'Boda de Ana'))).toEqual(['b.jpg']);

      await sut.finishContribution(editor, { ownerId: unitId, files: ['a.jpg'], newFolder: 'Navidades 2027' });
      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({ body: { folder: 'Familia/Navidades 2027', files: ['a.jpg'] } }),
      );
    });

    it('refuses viewers and files that are not photos or videos', async () => {
      const file = await upload('foto.jpg');
      await expect(sut.contribute(viewer, unitId, file)).rejects.toThrow('You cannot add photos to this folder');
      expect(existsSync(file.path)).toBe(false);

      await expect(sut.contribute(editor, unitId, await upload('notas.txt'))).rejects.toThrow(
        'notas.txt is not a photo or video',
      );
      await expect(sut.contribute(editor, unitId, await upload('foto.ARW'))).rejects.toThrow('foto.ARW is a RAW file');
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });

    it('logs a contribution and refuses files that are not there', async () => {
      await sut.contribute(editor, '', await upload('a.jpg'), { inbox: true });

      await expect(sut.finishContribution(editor, { files: ['../a.jpg'], inbox: true })).rejects.toThrow(
        'Some files were not found',
      );
      await sut.finishContribution(editor, { files: ['a.jpg'], inbox: true });

      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'CONTRIBUTE',
          ownerId: inboxId,
          body: { folder: inbox, files: ['a.jpg'] },
        }),
      );
    });

    it('undoes a contribution by moving the photos to the trash and redoes it', async () => {
      const folder = join(root, 'nas', 'Aportaciones', 'Jose Suarez');
      await sut.contribute(editor, '', await upload('a.jpg'), { inbox: true });
      await writeFile(join(folder, 'a.jpg.xmp'), 'xmp');
      const change = {
        at: '2026-12-11T12:00:00.000Z',
        userId: 'padre',
        email: 'padre@x.com',
        ownerId: inboxId,
        method: 'CONTRIBUTE',
        path: '',
        body: { folder: inbox, files: ['a.jpg'] },
        before: [],
      };
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change]);
      mocks.asset.getByLibraryIdAndOriginalPath.mockResolvedValue({ id: 'contributed-asset' } as any);

      await expect(sut.undoChange(admin, change.at)).resolves.toEqual({ restored: 1 });

      expect(existsSync(folder)).toBe(false);
      expect(mocks.asset.getByLibraryIdAndOriginalPath).toHaveBeenCalledWith('inbox-library', join(folder, 'a.jpg'));
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetDelete,
        data: { id: 'contributed-asset', deleteOnDisk: false },
      });
      const undo = appendChange.mock.calls.at(-1)[0];
      expect(undo).toEqual(
        expect.objectContaining({ undoOf: change.at, body: expect.objectContaining({ files: ['a.jpg'] }) }),
      );

      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change, { ...undo, at: '2026-12-11T12:01:00.000Z' }]);
      await expect(sut.redoChange(admin, change.at)).resolves.toEqual({ restored: 1 });

      const restored = await readdir(folder);
      expect(restored.toSorted()).toEqual(['a.jpg', 'a.jpg.xmp']);
      expect(mocks.job.queue).toHaveBeenLastCalledWith({
        name: JobName.LibrarySyncFiles,
        data: { libraryId: 'inbox-library', paths: [join(folder, 'a.jpg')] },
      });
    });
  });

  describe('folder view', () => {
    const familiaId = '6f2b9c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
    const viajesId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const madre = { user: { id: 'madre', email: 'madre@x.com', name: 'Madre', isAdmin: false } } as any;
    const admin = { user: { id: 'admin', email: 'victor@x.com', name: 'Víctor', isAdmin: true } } as any;

    beforeEach(() => {
      mocks.storage.readFile.mockResolvedValue(Buffer.from('root: /mnt/nas\nunits:\n  Familia: {}\n  Viajes: {}\n'));
      (sut as any).snapshot = {
        loadedAt: Date.now(),
        active: true,
        editable: new Map(),
        visible: new Map([['madre', new Set([familiaId])]]),
        units: new Map([
          [familiaId, 'Familia'],
          [viajesId, 'Viajes'],
        ]),
      };
      mocks.view.getUniqueOriginalPaths.mockImplementation((ownerId: string) =>
        Promise.resolve(
          {
            madre: ['/data/library/madre/2026'],
            [familiaId]: ['/mnt/nas/Familia', '/mnt/nas/Familia/Bodas'],
            [viajesId]: ['/mnt/nas/Viajes'],
          }[ownerId] ?? [],
        ),
      );
    });

    it('lists the folders of the archive that each person can see, starting at the archive', async () => {
      await expect(sut.getFolderPaths(madre)).resolves.toEqual([
        '/data/library/madre/2026',
        'Familia',
        'Familia/Bodas',
      ]);
      await expect(sut.getFolderPaths(admin)).resolves.toEqual(['Familia', 'Familia/Bodas', 'Viajes']);
    });

    it('shows the photos of a shared folder', async () => {
      const own = AssetFactory.create({ ownerId: 'madre', originalPath: '/mnt/nas/Familia/b.jpg' });
      const shared = AssetFactory.create({ ownerId: familiaId, originalPath: '/mnt/nas/Familia/a.jpg' });
      mocks.view.getAssetsByOriginalPath.mockImplementation((ownerId: string) =>
        Promise.resolve((ownerId === familiaId ? [shared] : ownerId === 'madre' ? [own] : []) as any),
      );

      const assets = await sut.getFolderAssets(madre, 'Familia');

      expect(assets.map(({ id }) => id)).toEqual([shared.id, own.id]);
      expect(mocks.view.getAssetsByOriginalPath).toHaveBeenCalledWith(familiaId, '/mnt/nas/Familia');
      expect(mocks.view.getAssetsByOriginalPath).not.toHaveBeenCalledWith(viajesId, expect.anything());
    });

    it('keeps the photos of the own library at their usual path', async () => {
      mocks.view.getAssetsByOriginalPath.mockResolvedValue([]);

      await sut.getFolderAssets(madre, '/data/library/madre/2026');

      expect(mocks.view.getAssetsByOriginalPath).toHaveBeenCalledWith('madre', '/data/library/madre/2026');
    });
  });

  describe('downloading a copy', () => {
    const familiaId = '6f2b9c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
    const viajesId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const photo = '0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9';
    const raw = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';
    const madre = { user: { id: 'madre', email: 'madre@x.com', name: 'Madre', isAdmin: false } } as any;
    let assets: any;
    let zip: any;

    beforeEach(() => {
      mocks.storage.readFile.mockResolvedValue(Buffer.from('root: /mnt/nas\nunits:\n  Familia: {}\n  Viajes: {}\n'));
      (sut as any).snapshot = {
        loadedAt: Date.now(),
        active: true,
        editable: new Map(),
        visible: new Map([['madre', new Set([familiaId])]]),
        units: new Map([
          [familiaId, 'Familia'],
          [viajesId, 'Viajes'],
        ]),
      };
      assets = {
        getForDownload: vi.fn().mockResolvedValue([
          { id: photo, originalPath: '/mnt/nas/Familia/Navidad 1980/a.jpg', sidecarPath: null, size: 100 },
          {
            id: raw,
            originalPath: '/mnt/nas/Familia/Navidad 1980/b.CR2',
            sidecarPath: '/mnt/nas/Familia/Navidad 1980/b.CR2.xmp',
            size: 200,
          },
        ]),
      };
      sut.movableAssetRepository = assets;
      zip = { stream: {}, addFile: vi.fn(), finalize: vi.fn().mockResolvedValue(undefined) };
      mocks.storage.createZipStream.mockReturnValue(zip);
      mocks.storage.realpath.mockImplementation((path: string) => Promise.resolve(path));
    });

    it('plans the download of a folder with only the accounts the person can see', async () => {
      await expect(sut.getDownloadInfo(madre, { path: 'Familia/Navidad 1980' })).resolves.toEqual({
        name: 'Familia - Navidad 1980',
        totalSize: 300,
        archives: [{ size: 300, count: 2, key: expect.any(String) }],
      });
      expect(assets.getForDownload).toHaveBeenCalledWith(['madre', familiaId], '/mnt/nas/Familia/Navidad 1980');
    });

    it('plans everything the person can see from the top of the archive', async () => {
      await sut.getDownloadInfo(madre, {});

      expect(assets.getForDownload).toHaveBeenCalledWith(['madre', familiaId], '/mnt/nas');
    });

    it('refuses folders outside the archive', async () => {
      await expect(sut.getDownloadInfo(madre, { path: '../../etc' })).rejects.toThrow('cannot be downloaded');
      await expect(sut.getDownloadInfo(madre, { path: '/data/library/madre' })).rejects.toThrow('cannot be downloaded');
      expect(assets.getForDownload).not.toHaveBeenCalled();
    });

    const prepare = async () => {
      const { archives } = await sut.getDownloadInfo(madre, { path: 'Familia/Navidad 1980' });
      return archives[0].key;
    };

    it('streams a ZIP that keeps the folders of the NAS', async () => {
      const key = await prepare();

      const result = await sut.downloadArchive(madre, key, 'Navidad 1980');

      expect(assets.getForDownload).toHaveBeenLastCalledWith(['madre', familiaId], '/mnt/nas', [photo, raw]);
      expect(zip.addFile.mock.calls).toEqual([
        ['/mnt/nas/Familia/Navidad 1980/a.jpg', 'Familia/Navidad 1980/a.jpg'],
        ['/mnt/nas/Familia/Navidad 1980/b.CR2', 'Familia/Navidad 1980/b.CR2'],
        ['/mnt/nas/Familia/Navidad 1980/b.CR2.xmp', 'Familia/Navidad 1980/b.CR2.xmp'],
      ]);
      expect(zip.finalize).toHaveBeenCalled();
      expect(result.disposition).toBe("attachment; filename*=UTF-8''Navidad%201980.zip");
    });

    it('can download the same part again', async () => {
      const key = await prepare();

      await sut.downloadArchive(madre, key, 'Navidad 1980');
      await sut.downloadArchive(madre, key, 'Navidad 1980');

      expect(mocks.storage.createZipStream).toHaveBeenCalledTimes(2);
    });

    it('skips a file that is no longer on the disk', async () => {
      const key = await prepare();
      mocks.storage.realpath.mockImplementation((path: string) =>
        path.endsWith('.xmp') ? Promise.reject(new Error('ENOENT')) : Promise.resolve(path),
      );

      await sut.downloadArchive(madre, key);

      expect(zip.addFile).toHaveBeenCalledTimes(2);
    });

    it('refuses photos the person can no longer see', async () => {
      const key = await prepare();
      assets.getForDownload.mockResolvedValue([]);

      await expect(sut.downloadArchive(madre, key)).rejects.toThrow('not in your folders');
      expect(mocks.storage.createZipStream).not.toHaveBeenCalled();
    });

    it('refuses an unknown download or one prepared for someone else', async () => {
      const key = await prepare();
      const padre = { user: { id: 'padre', email: 'padre@x.com', name: 'Padre', isAdmin: false } } as any;

      await expect(sut.downloadArchive(madre, 'x')).rejects.toThrow('expired');
      await expect(sut.downloadArchive(padre, key)).rejects.toThrow('expired');
      expect(mocks.storage.createZipStream).not.toHaveBeenCalled();
    });

    it('forgets downloads after a day', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-21T12:00:00Z') });
      try {
        const key = await prepare();
        vi.setSystemTime(new Date('2026-12-22T12:00:01Z'));

        await expect(sut.downloadArchive(madre, key)).rejects.toThrow('expired');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('moving photos', () => {
    const familiaId = '6f2b9c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
    const viajesId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const photo = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
    const ana = '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f';
    const admin = { user: { id: 'admin', email: 'victor@x.com', name: 'Víctor', isAdmin: true } } as any;
    let root: string;
    let nas: string;
    let assets: any;
    let appendChange: any;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'move-'));
      nas = join(root, 'nas');
      await mkdir(join(nas, 'Familia'), { recursive: true });
      await mkdir(join(nas, 'Viajes'), { recursive: true });
      await writeFile(join(nas, 'Familia', 'boda.jpg'), 'jpeg');
      await writeFile(join(nas, 'Familia', 'boda.jpg.xmp'), 'xmp');
      mocks.storage.readFile.mockResolvedValue(Buffer.from(`root: ${nas}\nunits:\n  Familia: {}\n  Viajes: {}\n`));
      mocks.storage.checkFileExists.mockImplementation((path: string) => Promise.resolve(existsSync(path)));
      mocks.crypto.hashSha1.mockImplementation((value: string | Buffer) => Buffer.from(String(value)));
      mocks.library.getAll.mockResolvedValue([
        { id: 'familia-library', ownerId: familiaId, importPaths: [join(nas, 'Familia')] },
        { id: 'viajes-library', ownerId: viajesId, importPaths: [join(nas, 'Viajes')] },
      ] as any);
      (sut as any).snapshot = {
        loadedAt: Date.now(),
        active: true,
        editable: new Map(),
        visible: new Map([['padre', new Set([familiaId])]]),
        units: new Map([
          [familiaId, 'Familia'],
          [viajesId, 'Viajes'],
        ]),
      };
      assets = {
        getForMove: vi.fn(() =>
          Promise.resolve([
            {
              id: photo,
              ownerId: familiaId,
              libraryId: 'familia-library',
              originalPath: join(nas, 'Familia', 'boda.jpg'),
              sidecarPath: null,
            },
          ]),
        ),
        getFaces: vi.fn().mockResolvedValue([{ id: 'face-1', personGroupId: ana }]),
        move: vi.fn(),
        getPhoneAssets: vi.fn().mockResolvedValue([]),
        getMotionParts: vi.fn().mockResolvedValue([]),
        getCoverIds: vi.fn().mockResolvedValue(new Set()),
      };
      sut.movableAssetRepository = assets;
      appendChange = vi.spyOn(sut as any, 'appendChange').mockResolvedValue(undefined);
      vi.spyOn(sut as any, 'syncAlbums').mockResolvedValue([]);
      vi.spyOn(sut as any, 'shareUnitPeople').mockResolvedValue(undefined);
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('leaves the RAW next to a photo and its development settings where they are', async () => {
      await rename(join(nas, 'Familia', 'boda.jpg.xmp'), join(nas, 'Familia', 'boda.xmp'));
      await writeFile(join(nas, 'Familia', 'boda.ARW'), 'raw');
      const [asset] = await assets.getForMove();
      assets.getForMove.mockResolvedValue([{ ...asset, sidecarPath: join(nas, 'Familia', 'boda.xmp') }]);

      await sut.moveAssets(admin, { assetIds: [photo], folder: 'Familia', newFolder: 'Bodas' });

      const left = await readdir(join(nas, 'Familia'));
      const moved = await readdir(join(nas, 'Familia', 'Bodas'));
      expect(left.toSorted()).toEqual(['Bodas', 'boda.ARW', 'boda.xmp']);
      expect(moved.toSorted()).toEqual(['boda.jpg', 'boda.jpg.xmp']);
      expect(assets.move).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ sidecarPath: join(nas, 'Familia', 'Bodas', 'boda.jpg.xmp') }),
      );
    });

    it('moves a photo and its sidecar to another folder of the same account', async () => {
      await expect(
        sut.moveAssets(admin, { assetIds: [photo], folder: 'Familia', newFolder: 'Bodas' }),
      ).resolves.toEqual({ moved: 1, movedIds: [photo], alreadyThere: 0, skipped: 0 });

      const moved = await readdir(join(nas, 'Familia', 'Bodas'));
      expect(moved.toSorted()).toEqual(['boda.jpg', 'boda.jpg.xmp']);
      expect(assets.move).toHaveBeenCalledWith(expect.objectContaining({ id: photo }), {
        id: photo,
        originalPath: join(nas, 'Familia', 'Bodas', 'boda.jpg'),
        checksum: Buffer.from(`path:${join(nas, 'Familia', 'Bodas', 'boda.jpg')}`),
        libraryId: 'familia-library',
        ownerId: familiaId,
        sidecarPath: join(nas, 'Familia', 'Bodas', 'boda.jpg.xmp'),
        leaveAlbum: 'Familia',
      });
      expect(assets.getFaces).not.toHaveBeenCalled();
      expect(appendChange).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'MOVE',
          ownerId: familiaId,
          body: {
            folder: 'Familia/Bodas',
            moves: [{ id: photo, from: 'Familia/boda.jpg', to: 'Familia/Bodas/boda.jpg', ownerId: familiaId }],
          },
        }),
      );
    });

    it('says which photos were already in the folder and leaves them alone', async () => {
      const elsewhere = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

      await expect(sut.moveAssets(admin, { assetIds: [photo, elsewhere], folder: 'Familia' })).resolves.toEqual({
        moved: 0,
        movedIds: [],
        alreadyThere: 1,
        skipped: 2,
      });

      expect(existsSync(join(nas, 'Familia', 'boda.jpg'))).toBe(true);
      expect(assets.move).not.toHaveBeenCalled();
      expect(appendChange).not.toHaveBeenCalled();
    });

    it('takes the sidecar next to the photo when Immich remembers another place', async () => {
      const [asset] = await assets.getForMove();
      assets.getForMove.mockResolvedValue([{ ...asset, sidecarPath: join(nas, 'Cena', 'boda.jpg.xmp') }]);

      await sut.moveAssets(admin, { assetIds: [photo], folder: 'Familia', newFolder: 'Bodas' });

      const moved = await readdir(join(nas, 'Familia', 'Bodas'));
      expect(moved.toSorted()).toEqual(['boda.jpg', 'boda.jpg.xmp']);
    });

    it('does not wait forever for what Immich writes, nor for other photos', async () => {
      const job = { id: '1', name: JobName.SidecarWrite, timestamp: 0 };
      mocks.job.searchJobs.mockResolvedValue([{ ...job, data: { id: photo } }]);
      sut.writeWaitMs = 150;
      const move = { assetIds: [photo], folder: 'Familia', newFolder: 'Bodas' };
      await expect(sut.moveAssets(admin, move)).resolves.toMatchObject({ moved: 1 });
      expect(mocks.job.searchJobs.mock.calls.length).toBeGreaterThan(1);

      mocks.job.searchJobs.mockClear();
      mocks.job.searchJobs.mockResolvedValue([{ ...job, data: { id: 'other' } }]);
      await sut.moveAssets(admin, move);
      expect(mocks.job.searchJobs).toHaveBeenCalledTimes(2);
    });

    it('hands the photo, its people and its tags to the account of the new folder', async () => {
      vi.spyOn(sut as any, 'getTagValues').mockResolvedValue(['Boda']);
      const applyTags = vi.spyOn(sut as any, 'applyTagValues').mockResolvedValue({ tagged: 1, untagged: 0 });
      mocks.person.getByGroupId.mockImplementation(({ ownerId }: any) =>
        Promise.resolve(ownerId === familiaId ? ({ name: 'Ana Pérez', birthDate: null } as any) : undefined),
      );

      await sut.moveAssets(admin, { assetIds: [photo], folder: 'Viajes' });

      expect(assets.move).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ libraryId: 'viajes-library', ownerId: viajesId }),
      );
      expect(mocks.person.create).toHaveBeenCalledWith({
        ownerId: viajesId,
        personGroupId: ana,
        faceAssetId: 'face-1',
        name: 'Ana Pérez',
        birthDate: null,
      });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: 'PersonGenerateThumbnail',
        data: { ownerId: viajesId, personGroupId: ana },
      });
      expect(applyTags).toHaveBeenCalledWith(viajesId, [photo], ['Boda'], []);
      expect(existsSync(join(nas, 'Viajes', 'boda.jpg'))).toBe(true);
    });

    it('gives a face picture to a person of the new account that has none', async () => {
      vi.spyOn(sut as any, 'getTagValues').mockResolvedValue([]);
      mocks.person.getByGroupId.mockImplementation(({ ownerId }: any) =>
        Promise.resolve(ownerId === viajesId ? ({ name: 'Ana Pérez', faceAssetId: null } as any) : undefined),
      );

      await sut.moveAssets(admin, { assetIds: [photo], folder: 'Viajes' });

      expect(mocks.person.create).not.toHaveBeenCalled();
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: viajesId,
        personGroupId: ana,
        faceAssetId: 'face-1',
      });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: 'PersonGenerateThumbnail',
        data: { ownerId: viajesId, personGroupId: ana },
      });
    });

    it('does not overwrite a photo with the same name', async () => {
      await writeFile(join(nas, 'Viajes', 'boda.jpg'), 'other');
      vi.spyOn(sut as any, 'getTagValues').mockResolvedValue([]);

      await sut.moveAssets(admin, { assetIds: [photo], folder: 'Viajes' });

      const files = await readdir(join(nas, 'Viajes'));
      expect(files.toSorted()).toEqual(['boda (2).jpg', 'boda (2).jpg.xmp', 'boda.jpg']);
    });

    it('refuses folders outside the archive', async () => {
      await expect(sut.moveAssets(admin, { assetIds: [photo], folder: '../etc' })).rejects.toThrow(
        'Choose a folder inside the archive',
      );
      await expect(sut.moveAssets(admin, { assetIds: [photo], folder: 'Otra' })).rejects.toThrow(
        'No library imports Otra',
      );
    });

    it('undoes and redoes a move', async () => {
      await sut.moveAssets(admin, { assetIds: [photo], folder: 'Familia', newFolder: 'Bodas' });
      const change = { ...appendChange.mock.calls[0][0], at: '2026-12-11T19:00:00.000Z' };
      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change]);
      assets.getForMove.mockResolvedValue([
        {
          id: photo,
          ownerId: familiaId,
          libraryId: 'familia-library',
          originalPath: join(nas, 'Familia', 'Bodas', 'boda.jpg'),
          sidecarPath: null,
        },
      ]);

      await expect(sut.undoChange(admin, change.at)).resolves.toEqual({ restored: 1 });

      expect(existsSync(join(nas, 'Familia', 'boda.jpg'))).toBe(true);
      expect(existsSync(join(nas, 'Familia', 'boda.jpg.xmp'))).toBe(true);
      const undo = { ...appendChange.mock.calls.at(-1)[0], at: '2026-12-11T19:01:00.000Z' };
      expect(undo).toEqual(expect.objectContaining({ method: 'UNDO', undoOf: change.at }));

      vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change, undo]);
      assets.getForMove.mockResolvedValue([
        {
          id: photo,
          ownerId: familiaId,
          libraryId: 'familia-library',
          originalPath: join(nas, 'Familia', 'boda.jpg'),
          sidecarPath: null,
        },
      ]);
      await expect(sut.redoChange(admin, change.at)).resolves.toEqual({ restored: 1 });

      expect(existsSync(join(nas, 'Familia', 'Bodas', 'boda.jpg'))).toBe(true);
      expect(appendChange).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'REDO', redoOf: change.at }));
    });

    it('moves the video of a live photo with it', async () => {
      const video = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
      await writeFile(join(nas, 'Familia', 'boda.mov'), 'mov');
      assets.getForMove.mockImplementation((ids: string[]) =>
        Promise.resolve(
          ids[0] === photo
            ? [
                {
                  id: photo,
                  ownerId: familiaId,
                  libraryId: 'familia-library',
                  originalPath: join(nas, 'Familia', 'boda.jpg'),
                  sidecarPath: null,
                  livePhotoVideoId: video,
                },
              ]
            : [
                {
                  id: video,
                  ownerId: familiaId,
                  libraryId: 'familia-library',
                  originalPath: join(nas, 'Familia', 'boda.mov'),
                  sidecarPath: null,
                  livePhotoVideoId: null,
                },
              ],
        ),
      );

      await expect(
        sut.moveAssets(admin, { assetIds: [photo], folder: 'Familia', newFolder: 'Bodas' }),
      ).resolves.toEqual({ moved: 1, movedIds: [photo], alreadyThere: 0, skipped: 0 });

      const moved = await readdir(join(nas, 'Familia', 'Bodas'));
      expect(moved.toSorted()).toEqual(['boda.jpg', 'boda.jpg.xmp', 'boda.mov']);
    });

    describe('a whole folder', () => {
      const photoA = '3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
      const photoB = '4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c';
      let paths: Map<string, { path: string; ownerId: string }>;
      let albums: any[];

      beforeEach(async () => {
        const cumple = join(nas, 'Familia', 'Cumple');
        await mkdir(join(cumple, 'Tarta'), { recursive: true });
        await writeFile(join(cumple, 'a.jpg'), 'jpeg');
        await writeFile(join(cumple, 'a.jpg.xmp'), 'xmp');
        await writeFile(join(cumple, 'notas.txt'), 'text');
        await writeFile(join(cumple, 'Tarta', 'b.jpg'), 'jpeg');
        paths = new Map([
          [photoA, { path: join(cumple, 'a.jpg'), ownerId: familiaId }],
          [photoB, { path: join(cumple, 'Tarta', 'b.jpg'), ownerId: familiaId }],
        ]);
        albums = [
          { id: 'album-cumple', albumName: 'Familia/Cumple', ownerId: familiaId },
          { id: 'album-tarta', albumName: 'Familia/Cumple/Tarta', ownerId: familiaId },
        ];
        assets.getIdsUnder = vi.fn((folder: string) =>
          Promise.resolve([...paths].filter(([, { path }]) => path.startsWith(`${folder}/`)).map(([id]) => id)),
        );
        assets.getForMove.mockImplementation((ids: string[]) =>
          Promise.resolve(
            ids.map((id) => ({
              id,
              ownerId: paths.get(id)!.ownerId,
              libraryId: 'library',
              originalPath: paths.get(id)!.path,
              sidecarPath: null,
              livePhotoVideoId: null,
            })),
          ),
        );
        assets.move.mockImplementation((_asset: any, move: any) => {
          paths.set(move.id, { path: move.originalPath, ownerId: move.ownerId });
          return Promise.resolve();
        });
        assets.getFolderAlbums = vi.fn((folder: string) =>
          Promise.resolve(albums.filter(({ albumName }) => albumName === folder || albumName.startsWith(`${folder}/`))),
        );
        assets.deleteEmptyAlbums = vi.fn().mockResolvedValue([]);
        assets.renameAlbum = vi.fn((id: string, name: string) => {
          albums.find((album) => album.id === id).albumName = name;
          return Promise.resolve();
        });
        vi.spyOn(sut as any, 'getTagValues').mockResolvedValue([]);
      });

      it('moves the folder with its subfolders, other files and albums', async () => {
        await expect(sut.moveFolder(admin, { source: 'Familia/Cumple', folder: 'Familia/Eventos' })).resolves.toEqual({
          folder: 'Familia/Eventos/Cumple',
          moved: 2,
          files: 1,
          albumId: 'album-cumple',
        });

        const target = join(nas, 'Familia', 'Eventos', 'Cumple');
        const moved = await readdir(target);
        expect(moved.toSorted()).toEqual(['Tarta', 'a.jpg', 'a.jpg.xmp', 'notas.txt']);
        expect(await readdir(join(target, 'Tarta'))).toEqual(['b.jpg']);
        expect(existsSync(join(nas, 'Familia', 'Cumple'))).toBe(false);
        expect(albums.map(({ albumName }) => albumName)).toEqual([
          'Familia/Eventos/Cumple',
          'Familia/Eventos/Cumple/Tarta',
        ]);
        expect(appendChange).toHaveBeenCalledWith(
          expect.objectContaining({
            method: 'MOVE',
            body: expect.objectContaining({
              source: 'Familia/Cumple',
              folder: 'Familia/Eventos/Cumple',
              files: ['notas.txt'],
              albums: [
                { id: 'album-cumple', from: 'Familia/Cumple', to: 'Familia/Eventos/Cumple' },
                { id: 'album-tarta', from: 'Familia/Cumple/Tarta', to: 'Familia/Eventos/Cumple/Tarta' },
              ],
            }),
          }),
        );
      });

      it('hands the photos to the account of another folder and removes the empty albums', async () => {
        mocks.user.getList.mockResolvedValue([
          { id: 'admin', email: 'victor@x.com' },
          { id: familiaId, email: getUnitEmail({ path: 'Familia' }) },
          { id: viajesId, email: getUnitEmail({ path: 'Viajes' }) },
        ] as any);

        await sut.moveFolder(admin, { source: 'Familia/Cumple', folder: 'Viajes', name: 'Cumple 2027' });

        expect(existsSync(join(nas, 'Viajes', 'Cumple 2027', 'Tarta', 'b.jpg'))).toBe(true);
        expect(paths.get(photoA)!.ownerId).toBe(viajesId);
        expect(assets.renameAlbum).not.toHaveBeenCalled();
        expect(assets.deleteEmptyAlbums).toHaveBeenCalledWith([familiaId, viajesId]);
      });

      it('refuses folders that cannot be moved there', async () => {
        await expect(sut.moveFolder(admin, { source: 'Familia', folder: 'Viajes' })).rejects.toThrow(
          'Familia has its own permissions',
        );
        await expect(
          sut.moveFolder(admin, { source: 'Familia/Cumple', folder: 'Familia/Cumple/Tarta' }),
        ).rejects.toThrow('A folder cannot be moved inside itself');
        await mkdir(join(nas, 'Familia', 'Tarta'));
        await expect(sut.moveFolder(admin, { source: 'Familia/Cumple/Tarta', folder: 'Familia' })).rejects.toThrow(
          'Familia/Tarta already exists',
        );
        await expect(sut.moveFolder(admin, { source: 'Familia/Nada', folder: 'Viajes' })).rejects.toThrow(
          'Familia/Nada is not a folder of the archive',
        );
        await expect(sut.moveFolder(admin, { source: 'Familia/Cumple', folder: '../etc' })).rejects.toThrow(
          'Choose a folder inside the archive',
        );
        expect(existsSync(join(nas, 'Familia', 'Cumple', 'a.jpg'))).toBe(true);
      });

      it('undoes and redoes a folder move', async () => {
        await sut.moveFolder(admin, { source: 'Familia/Cumple', folder: 'Familia/Eventos' });
        const change = { ...appendChange.mock.calls[0][0], at: '2026-12-11T19:00:00.000Z' };
        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change]);

        await expect(sut.undoChange(admin, change.at)).resolves.toEqual({ restored: 2 });

        const restored = await readdir(join(nas, 'Familia', 'Cumple'));
        expect(restored.toSorted()).toEqual(['Tarta', 'a.jpg', 'a.jpg.xmp', 'notas.txt']);
        expect(existsSync(join(nas, 'Familia', 'Eventos'))).toBe(true);
        expect(existsSync(join(nas, 'Familia', 'Eventos', 'Cumple'))).toBe(false);
        expect(albums.map(({ albumName }) => albumName)).toEqual(['Familia/Cumple', 'Familia/Cumple/Tarta']);

        const undo = { ...appendChange.mock.calls.at(-1)[0], at: '2026-12-11T19:01:00.000Z' };
        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change, undo]);
        await expect(sut.redoChange(admin, change.at)).resolves.toEqual({ restored: 2 });

        expect(existsSync(join(nas, 'Familia', 'Eventos', 'Cumple', 'notas.txt'))).toBe(true);
        expect(existsSync(join(nas, 'Familia', 'Cumple'))).toBe(false);
        expect(albums.map(({ albumName }) => albumName)).toEqual([
          'Familia/Eventos/Cumple',
          'Familia/Eventos/Cumple/Tarta',
        ]);
      });
    });

    describe('photos from the phone', () => {
      const phone = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
      const motion = '6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c';
      let upload: string;
      let exif: any;

      beforeEach(async () => {
        upload = join(root, 'library', 'Victor', '2026', '2026-12-24');
        await mkdir(upload, { recursive: true });
        await writeFile(join(upload, 'IMG_1234.HEIC'), 'heic');
        await writeFile(join(upload, 'IMG_1234.MOV'), 'mov');
        await utimes(join(upload, 'IMG_1234.HEIC'), new Date('2026-12-24T20:00:00Z'), new Date('2026-12-24T20:00:00Z'));
        assets.getPhoneAssets.mockResolvedValue([
          {
            id: phone,
            originalPath: join(upload, 'IMG_1234.HEIC'),
            originalFileName: 'IMG_1234.HEIC',
            livePhotoVideoId: null,
          },
        ]);
        sut.metadataFileRepository = {
          getAssetsByIds: vi.fn().mockResolvedValue([
            {
              id: phone,
              ownerId: 'admin',
              originalPath: join(upload, 'IMG_1234.HEIC'),
              sidecarPath: null,
              description: 'Cena de Nochebuena',
              dateTimeOriginal: null,
              timeZone: null,
              lockedProperties: null,
              latitude: null,
              longitude: null,
              rating: null,
              orientation: null,
              width: 4000,
              height: 3000,
            },
          ]),
          getTags: vi.fn().mockResolvedValue([
            { assetId: phone, tagId: 't1', value: 'Navidad' },
            { assetId: phone, tagId: 't2', value: 'Ana Pérez' },
          ]),
          getFaces: vi
            .fn()
            .mockResolvedValue([
              { assetId: phone, name: 'Ana Pérez', x1: 1, y1: 1, x2: 2, y2: 2, imageWidth: 4000, imageHeight: 3000 },
            ]),
        } as any;
        exif = { write: vi.fn() };
        mocks.metadata.readTags.mockResolvedValue({ SourceFile: 'photo' } as any);
        sut.exifFileRepository = exif;
        mocks.asset.updateAll.mockResolvedValue();
        assets.getKept = vi.fn().mockResolvedValue([phone]);
        mocks.trash.restoreAll.mockResolvedValue(1);
      });

      it('copies the photo into the folder with its data and archives the one from the phone', async () => {
        await expect(
          sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia', newFolder: 'Navidades 2026' }),
        ).resolves.toEqual({ moved: 1, movedIds: [], alreadyThere: 0, skipped: 0 });

        const copy = join(nas, 'Familia', 'Navidades 2026', 'IMG_1234.HEIC');
        expect(existsSync(copy)).toBe(true);
        expect(existsSync(join(upload, 'IMG_1234.HEIC'))).toBe(true);
        const { mtime } = await stat(copy);
        expect(mtime.toISOString()).toBe('2026-12-24T20:00:00.000Z');
        expect(assets.move).not.toHaveBeenCalled();
        expect(exif.write).toHaveBeenCalledWith(
          copy,
          expect.objectContaining({
            'XMP-dc:Description': 'Cena de Nochebuena',
            'XMP-dc:Subject': ['Navidad', 'Ana Pérez'],
            'XMP-mwg-rs:RegionInfo': expect.anything(),
          }),
        );
        expect(mocks.job.queue).toHaveBeenCalledWith({
          name: JobName.LibrarySyncFiles,
          data: { libraryId: 'familia-library', paths: [copy] },
        });
        expect(mocks.asset.updateAll).toHaveBeenCalledWith([phone], {
          deletedAt: expect.any(Date),
          status: AssetStatus.Trashed,
        });
        expect(mocks.event.emit).toHaveBeenCalledWith('AssetTrashAll', { assetIds: [phone], userId: 'admin' });
        expect(appendChange).toHaveBeenCalledWith(
          expect.objectContaining({
            method: 'PHONE_COPY',
            ownerId: familiaId,
            body: {
              folder: 'Familia/Navidades 2026',
              copies: [{ id: phone, files: ['Familia/Navidades 2026/IMG_1234.HEIC'] }],
            },
          }),
        );
      });

      it('keeps RAW photos of the phone where they are', async () => {
        assets.getPhoneAssets.mockResolvedValue([
          { id: phone, originalPath: join(upload, 'x.DNG'), originalFileName: 'IMG_1.DNG', livePhotoVideoId: null },
        ]);
        assets.getForMove.mockResolvedValue([]);

        await expect(sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' })).resolves.toEqual({
          moved: 0,
          movedIds: [],
          alreadyThere: 0,
          skipped: 1,
        });
        expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      });

      it('copies the video of a live photo with it', async () => {
        assets.getPhoneAssets.mockResolvedValue([
          {
            id: phone,
            originalPath: join(upload, 'IMG_1234.HEIC'),
            originalFileName: 'IMG_1234.HEIC',
            livePhotoVideoId: motion,
          },
        ]);
        assets.getMotionParts.mockResolvedValue([{ id: motion, originalPath: join(upload, 'IMG_1234.MOV') }]);

        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' });

        expect(assets.getMotionParts).toHaveBeenCalledWith('admin', [motion]);
        const files = await readdir(join(nas, 'Familia'));
        expect(files.toSorted()).toEqual(['IMG_1234.HEIC', 'IMG_1234.MOV', 'boda.jpg', 'boda.jpg.xmp']);
      });

      it('does not overwrite a file in the folder', async () => {
        await writeFile(join(nas, 'Familia', 'IMG_1234.HEIC'), 'other');

        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' });

        expect(existsSync(join(nas, 'Familia', 'IMG_1234 (2).HEIC'))).toBe(true);
        const content = await readFile(join(nas, 'Familia', 'IMG_1234.HEIC'), 'utf8');
        expect(content).toBe('other');
      });

      it('keeps the photo from the phone when it could not be copied', async () => {
        await rm(join(upload, 'IMG_1234.HEIC'));

        await expect(sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' })).resolves.toEqual({
          moved: 0,
          movedIds: [],
          alreadyThere: 0,
          skipped: 1,
        });

        expect(mocks.asset.updateAll).not.toHaveBeenCalled();
        expect(appendChange).not.toHaveBeenCalled();
      });

      it('only takes photos of the person who asks', async () => {
        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' });

        expect(assets.getPhoneAssets).toHaveBeenCalledWith('admin', [phone]);
      });

      it('undoes and redoes a copy from the phone', async () => {
        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia', newFolder: 'Navidades 2026' });
        const change = { ...appendChange.mock.calls[0][0], at: '2026-12-24T21:00:00.000Z' };
        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change]);
        const copy = join(nas, 'Familia', 'Navidades 2026', 'IMG_1234.HEIC');
        mocks.asset.getByLibraryIdAndOriginalPath.mockResolvedValue({ id: 'copy-asset' } as any);
        (sut as any).trashFolder = join(root, 'trash');

        await expect(sut.undoChange(admin, change.at)).resolves.toEqual({ restored: 1 });

        expect(existsSync(copy)).toBe(false);
        expect(existsSync(join(upload, 'IMG_1234.HEIC'))).toBe(true);
        expect(mocks.asset.getByLibraryIdAndOriginalPath).toHaveBeenCalledWith('familia-library', copy);
        expect(mocks.job.queue).toHaveBeenCalledWith({
          name: JobName.AssetDelete,
          data: { id: 'copy-asset', deleteOnDisk: false },
        });
        expect(assets.getKept).toHaveBeenCalledWith([phone]);
        expect(mocks.trash.restoreAll).toHaveBeenCalledWith([phone]);
        const undo = { ...appendChange.mock.calls.at(-1)[0], at: '2026-12-24T21:01:00.000Z' };
        expect(undo).toEqual(expect.objectContaining({ method: 'UNDO', undoOf: change.at }));

        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change, undo]);
        await expect(sut.redoChange(admin, change.at)).resolves.toEqual({ restored: 1 });

        expect(existsSync(copy)).toBe(true);
        expect(mocks.job.queue).toHaveBeenLastCalledWith({
          name: JobName.LibrarySyncFiles,
          data: { libraryId: 'familia-library', paths: [copy] },
        });
        expect(mocks.asset.updateAll).toHaveBeenLastCalledWith([phone], {
          deletedAt: expect.any(Date),
          status: AssetStatus.Trashed,
        });
        expect(appendChange).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'REDO', redoOf: change.at }));
      });

      it('gives the copy the faces of the photo, joined to the same people', async () => {
        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' });
        const copy = join(nas, 'Familia', 'IMG_1234.HEIC');
        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([appendChange.mock.calls[0][0]]);
        mocks.asset.getByIds.mockResolvedValue([{ id: phone, ownerId: 'admin' }] as any);
        mocks.asset.getByLibraryIdAndOriginalPath.mockResolvedValue({ id: 'copy-asset', ownerId: familiaId } as any);
        assets.copyFaces = vi.fn().mockResolvedValue([{ id: 'copied-face', personGroupId: ana }]);
        mocks.person.getByGroupId.mockImplementation(({ ownerId }) =>
          Promise.resolve(ownerId === 'admin' ? ({ name: 'Ana Pérez', birthDate: null } as any) : undefined),
        );
        mocks.person.create.mockResolvedValue({} as any);

        await (sut as any).copyPhoneFaces(nas, { libraryId: 'familia-library', paths: [copy] });

        expect(assets.copyFaces).toHaveBeenCalledExactlyOnceWith(phone, 'copy-asset');
        expect(mocks.person.create).toHaveBeenCalledExactlyOnceWith({
          ownerId: familiaId,
          personGroupId: ana,
          faceAssetId: 'copied-face',
          name: 'Ana Pérez',
          birthDate: null,
        });
        expect(mocks.job.queue).toHaveBeenLastCalledWith({
          name: JobName.PersonGenerateThumbnail,
          data: { ownerId: familiaId, personGroupId: ana },
        });
      });

      it('logs the copy before importing it, so its faces can be found', async () => {
        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' });

        expect(appendChange.mock.invocationCallOrder[0]).toBeLessThan(mocks.job.queue.mock.invocationCallOrder[0]);
      });

      it('does not undo a copy once the photo from the phone has left the trash', async () => {
        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' });
        const change = { ...appendChange.mock.calls[0][0], at: '2026-12-24T21:00:00.000Z' };
        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change]);
        assets.getKept.mockResolvedValue([]);

        await expect(sut.undoChange(admin, change.at)).rejects.toThrow('no longer in the trash');

        expect(existsSync(join(nas, 'Familia', 'IMG_1234.HEIC'))).toBe(true);
        expect(mocks.trash.restoreAll).not.toHaveBeenCalled();
      });

      it('does not redo a copy over a file that took its place', async () => {
        await sut.moveAssets(admin, { assetIds: [phone], folder: 'Familia' });
        const change = { ...appendChange.mock.calls[0][0], at: '2026-12-24T21:00:00.000Z' };
        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change]);
        (sut as any).trashFolder = join(root, 'trash');
        await sut.undoChange(admin, change.at);
        const undo = { ...appendChange.mock.calls.at(-1)[0], at: '2026-12-24T21:01:00.000Z' };
        await writeFile(join(nas, 'Familia', 'IMG_1234.HEIC'), 'new');
        vi.spyOn(sut as any, 'readChanges').mockResolvedValue([change, undo]);

        await expect(sut.redoChange(admin, change.at)).rejects.toThrow('could not be put back');
        const content = await readFile(join(nas, 'Familia', 'IMG_1234.HEIC'), 'utf8');
        expect(content).toBe('new');
      });

      it('refuses to copy into a folder without its own library', async () => {
        await expect(sut.moveAssets(admin, { assetIds: [phone], folder: 'Otra' })).rejects.toThrow(
          'No library imports',
        );
        expect(existsSync(join(nas, 'Otra'))).toBe(false);
      });
    });
  });
});
