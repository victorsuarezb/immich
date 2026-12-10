import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumUserRole, JobName } from 'src/enum.js';
import { getUnitEmail } from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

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
  });

  it('applies nothing when the table is invalid', async () => {
    mocks.storage.readFile.mockResolvedValue(Buffer.from('units:\n  ../x:\n'));

    const result = await sut.apply();

    expect(result.applied).toBe(false);
    expect(result.errors).toEqual(['units: "../x" is not a valid folder path']);
    expect(mocks.user.getList).not.toHaveBeenCalled();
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
});
