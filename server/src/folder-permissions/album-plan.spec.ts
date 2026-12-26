import { describe, expect, it } from 'vitest';
import { getAlbumName, planAlbums } from 'src/folder-permissions/album-plan.js';

describe('getAlbumName', () => {
  it('uses the folder path below the root', () => {
    expect(getAlbumName('/mnt/nas', '/mnt/nas/Familia/Navidad 1980')).toBe('Familia/Navidad 1980');
  });

  it('ignores folders outside the root', () => {
    expect(getAlbumName('/mnt/nas', '/data/upload/x')).toBeNull();
    expect(getAlbumName('/mnt/nas', '/mnt/nas')).toBeNull();
  });
});

describe('planAlbums', () => {
  const folders = [
    { directory: '/mnt/nas/Familia', assetIds: ['a1'] },
    { directory: '/mnt/nas/Familia/Navidad 1980', assetIds: ['a2', 'a3'] },
  ];

  it('creates one shared album per folder', () => {
    expect(planAlbums('/mnt/nas', folders, [], ['padre', 'madre'])).toEqual([
      { type: 'create-album', name: 'Familia', assetIds: ['a1'], viewerIds: ['madre', 'padre'] },
      { type: 'create-album', name: 'Familia/Navidad 1980', assetIds: ['a2', 'a3'], viewerIds: ['madre', 'padre'] },
    ]);
  });

  it('adds new photos and viewers to existing albums', () => {
    const albums = [
      { id: 'al1', name: 'Familia', assetIds: new Set(['a1']), viewerIds: new Set(['padre']), hasPhotos: true },
      {
        id: 'al2',
        name: 'Familia/Navidad 1980',
        assetIds: new Set(['a2']),
        viewerIds: new Set(['padre', 'madre']),
        hasPhotos: true,
      },
    ];
    expect(planAlbums('/mnt/nas', folders, albums, ['padre', 'madre'])).toEqual([
      { type: 'add-album-viewer', albumId: 'al1', userId: 'madre' },
      { type: 'add-album-assets', albumId: 'al2', assetIds: ['a3'] },
    ]);
  });

  it('removes viewers who lost access, also from albums of empty folders', () => {
    const albums = [
      {
        id: 'al1',
        name: 'Familia',
        assetIds: new Set(['a1']),
        viewerIds: new Set(['padre', 'amiga']),
        hasPhotos: true,
      },
      {
        id: 'old',
        name: 'Familia/Borrada',
        assetIds: new Set<string>(),
        viewerIds: new Set(['amiga']),
        hasPhotos: true,
      },
    ];
    expect(planAlbums('/mnt/nas', [folders[0]], albums, ['padre'])).toEqual([
      { type: 'remove-album-viewer', albumId: 'al1', userId: 'amiga' },
      { type: 'remove-album-viewer', albumId: 'old', userId: 'amiga' },
    ]);
  });

  it('does nothing when albums match the folders', () => {
    const albums = [
      { id: 'al1', name: 'Familia', assetIds: new Set(['a1']), viewerIds: new Set(['padre']), hasPhotos: true },
      {
        id: 'al2',
        name: 'Familia/Navidad 1980',
        assetIds: new Set(['a2', 'a3']),
        viewerIds: new Set(['padre']),
        hasPhotos: true,
      },
    ];
    expect(planAlbums('/mnt/nas', folders, albums, ['padre'])).toEqual([]);
  });

  it('hides albums whose photos are all in the trash, and shows them again when one comes back', () => {
    const trashed = { id: 'al2', name: 'Familia/Navidad 1980', assetIds: new Set<string>(), hasPhotos: false };
    expect(planAlbums('/mnt/nas', [], [{ ...trashed, viewerIds: new Set(['padre']) }], ['padre'])).toEqual([
      { type: 'remove-album-viewer', albumId: 'al2', userId: 'padre' },
    ]);
    const restored = { ...trashed, assetIds: new Set(['a2', 'a3']), viewerIds: new Set<string>(), hasPhotos: true };
    expect(planAlbums('/mnt/nas', [folders[1]], [restored], ['padre'])).toEqual([
      { type: 'add-album-viewer', albumId: 'al2', userId: 'padre' },
    ]);
  });

  it('uses the covers from before in new and empty albums only', () => {
    const covers = new Set(['a1', 'a3']);
    expect(planAlbums('/mnt/nas', folders, [], [], covers)).toMatchObject([{ coverId: 'a1' }, { coverId: 'a3' }]);

    const album = { id: 'al2', name: 'Familia/Navidad 1980', viewerIds: new Set<string>(), hasPhotos: true };
    const plan = (assetIds: string[]) =>
      planAlbums('/mnt/nas', [folders[1]], [{ ...album, assetIds: new Set(assetIds) }], [], covers);
    expect(plan([])).toEqual([{ type: 'add-album-assets', albumId: 'al2', assetIds: ['a2', 'a3'], coverId: 'a3' }]);
    expect(plan(['a2'])).toEqual([{ type: 'add-album-assets', albumId: 'al2', assetIds: ['a3'] }]);
  });
});
