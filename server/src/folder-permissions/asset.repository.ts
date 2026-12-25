import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AlbumUserRole, AssetFileType, AssetStatus, AssetVisibility } from 'src/enum.js';
import type { CoverChange } from 'src/folder-permissions/deletion.js';
import type { DownloadFile } from 'src/folder-permissions/download.js';
import type { PhoneAsset } from 'src/folder-permissions/phone-copy.js';
import { DB } from 'src/schema/index.js';

export type MovableAsset = {
  id: string;
  ownerId: string;
  libraryId: string | null;
  originalPath: string;
  sidecarPath: string | null;
  livePhotoVideoId: string | null;
};

export type FolderAlbum = { id: string; albumName: string; ownerId: string };

export type AssetMove = {
  id: string;
  originalPath: string;
  checksum: Buffer;
  libraryId: string;
  ownerId: string;
  sidecarPath: string | null;
  leaveAlbum: string | null;
};

@Injectable()
export class FolderPermissionsAssetRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async getForMove(ids: string[]): Promise<MovableAsset[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_file', (join) =>
        join
          .onRef('asset_file.assetId', '=', 'asset.id')
          .on('asset_file.type', '=', AssetFileType.Sidecar)
          .on('asset_file.isEdited', '=', false),
      )
      .select([
        'asset.id',
        'asset.ownerId',
        'asset.libraryId',
        'asset.originalPath',
        'asset_file.path as sidecarPath',
        'asset.livePhotoVideoId',
      ])
      .where('asset.id', 'in', ids)
      .where('asset.deletedAt', 'is', null)
      .execute();
  }

  async getPhoneAssets(ownerId: string, ids: string[]): Promise<PhoneAsset[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('asset')
      .select(['id', 'originalPath', 'originalFileName', 'livePhotoVideoId'])
      .where('id', 'in', ids)
      .where('ownerId', '=', ownerId)
      .where('libraryId', 'is', null)
      .where('deletedAt', 'is', null)
      .where('isOffline', '=', false)
      .where('visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive])
      .execute();
  }

  async getMotionParts(ownerId: string, ids: string[]): Promise<{ id: string; originalPath: string }[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('asset')
      .select(['id', 'originalPath'])
      .where('id', 'in', ids)
      .where('ownerId', '=', ownerId)
      .where('deletedAt', 'is', null)
      .execute();
  }

  async getKept(ids: string[]): Promise<string[]> {
    if (ids.length === 0) {
      return [];
    }
    const rows = await this.db
      .selectFrom('asset')
      .select('id')
      .where('id', 'in', ids)
      .where('status', 'in', [AssetStatus.Active, AssetStatus.Trashed])
      .execute();
    return rows.map(({ id }) => id);
  }

  async getForDownload(ownerIds: string[], folder: string, ids?: string[]): Promise<DownloadFile[]> {
    if (ownerIds.length === 0 || ids?.length === 0) {
      return [];
    }
    const rows = await this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .leftJoin('asset_file', (join) =>
        join
          .onRef('asset_file.assetId', '=', 'asset.id')
          .on('asset_file.type', '=', AssetFileType.Sidecar)
          .on('asset_file.isEdited', '=', false),
      )
      .select(['asset.id', 'asset.originalPath', 'asset_file.path as sidecarPath', 'asset_exif.fileSizeInByte as size'])
      .where('asset.ownerId', 'in', ownerIds)
      .where(sql<boolean>`starts_with(asset."originalPath", ${`${folder}/`})`)
      .where('asset.libraryId', 'is not', null)
      .where('asset.deletedAt', 'is', null)
      .where('asset.isOffline', '=', false)
      .where('asset.visibility', '!=', AssetVisibility.Locked)
      .$if(ids !== undefined, (qb) => qb.where('asset.id', 'in', ids!))
      .orderBy('asset.originalPath')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      originalPath: row.originalPath,
      sidecarPath: row.sidecarPath ?? null,
      size: row.size ?? null,
    }));
  }

  async getIdsUnder(folder: string): Promise<string[]> {
    const assets = await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where(sql<boolean>`starts_with(asset."originalPath", ${`${folder}/`})`)
      .where('asset.libraryId', 'is not', null)
      .where('asset.deletedAt', 'is', null)
      .execute();
    return assets.map(({ id }) => id);
  }

  async getForAdoption(
    ownerId: string,
    fromOwnerIds: string[],
    folder: string,
    excluded: string[],
  ): Promise<MovableAsset[]> {
    if (fromOwnerIds.length === 0) {
      return [];
    }
    const rows = await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.ownerId', 'in', fromOwnerIds)
      .where('asset.libraryId', 'is not', null)
      .where('asset.deletedAt', 'is', null)
      .where(sql<boolean>`starts_with(asset."originalPath", ${`${folder}/`})`)
      .where((eb) => eb.and(excluded.map((path) => sql<boolean>`not starts_with(asset."originalPath", ${`${path}/`})`)))
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('asset as present')
              .select('present.id')
              .where('present.ownerId', '=', ownerId)
              .where('present.libraryId', 'is not', null)
              .whereRef('present.originalPath', '=', 'asset.originalPath'),
          ),
        ),
      )
      .execute();
    const assets: MovableAsset[] = [];
    for (let index = 0; index < rows.length; index += 1000) {
      assets.push(...(await this.getForMove(rows.slice(index, index + 1000).map(({ id }) => id))));
    }
    return assets;
  }

  async getFolderAlbums(folder: string): Promise<FolderAlbum[]> {
    return this.db
      .selectFrom('album')
      .innerJoin('album_user', (join) =>
        join.onRef('album_user.albumId', '=', 'album.id').on('album_user.role', '=', AlbumUserRole.Owner),
      )
      .select(['album.id', 'album.albumName', 'album_user.userId as ownerId'])
      .where((eb) =>
        eb.or([eb('album.albumName', '=', folder), sql<boolean>`starts_with(album."albumName", ${`${folder}/`})`]),
      )
      .where('album.deletedAt', 'is', null)
      .execute();
  }

  /** Deletes the albums of these accounts that have no photos, not even in the trash, and tells who could see them */
  async deleteEmptyAlbums(ownerIds: string[]): Promise<{ id: string; albumName: string; userIds: string[] }[]> {
    if (ownerIds.length === 0) {
      return [];
    }
    return this.db.transaction().execute(async (tx) => {
      const albums = await tx
        .selectFrom('album')
        .innerJoin('album_user', (join) =>
          join.onRef('album_user.albumId', '=', 'album.id').on('album_user.role', '=', AlbumUserRole.Owner),
        )
        .select(['album.id', 'album.albumName'])
        .where('album_user.userId', 'in', ownerIds)
        .where('album.deletedAt', 'is', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('album_asset').select('album_asset.assetId').whereRef('album_asset.albumId', '=', 'album.id'),
            ),
          ),
        )
        .forUpdate('album')
        .execute();
      if (albums.length === 0) {
        return [];
      }
      const ids = albums.map(({ id }) => id);
      const members = await tx
        .selectFrom('album_user')
        .select(['albumId', 'userId'])
        .where('albumId', 'in', ids)
        .execute();
      // Photos may have arrived while the albums were being locked
      const deleted = await tx
        .deleteFrom('album')
        .where('id', 'in', ids)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('album_asset').select('album_asset.assetId').whereRef('album_asset.albumId', '=', 'album.id'),
            ),
          ),
        )
        .returning(['id', 'albumName'])
        .execute();
      return deleted.map((album) => ({
        ...album,
        userIds: members.filter(({ albumId }) => albumId === album.id).map(({ userId }) => userId),
      }));
    });
  }

  async getCoverIds(ownerIds: string[]): Promise<Set<string>> {
    if (ownerIds.length === 0) {
      return new Set();
    }
    const albums = await this.db
      .selectFrom('album')
      .innerJoin('album_user', (join) =>
        join.onRef('album_user.albumId', '=', 'album.id').on('album_user.role', '=', AlbumUserRole.Owner),
      )
      .select('album.albumThumbnailAssetId as assetId')
      .where('album_user.userId', 'in', ownerIds)
      .where('album.albumThumbnailAssetId', 'is not', null)
      .where('album.deletedAt', 'is', null)
      .execute();
    return new Set(albums.map(({ assetId }) => assetId!));
  }

  async getCoveredAlbums(assetId: string): Promise<string[]> {
    const albums = await this.db
      .selectFrom('album')
      .select('id')
      .where('albumThumbnailAssetId', '=', assetId)
      .where('deletedAt', 'is', null)
      .execute();
    return albums.map(({ id }) => id);
  }

  async getCovers(albumIds: string[]): Promise<Map<string, string | null>> {
    if (albumIds.length === 0) {
      return new Map();
    }
    const albums = await this.db
      .selectFrom('album')
      .select(['id', 'albumThumbnailAssetId as assetId'])
      .where('id', 'in', albumIds)
      .execute();
    return new Map(albums.map(({ id, assetId }) => [id, assetId]));
  }

  /** Gives an album its cover back, unless someone chose another or the photo is no longer in it */
  async restoreCover({ albumId, from, to }: CoverChange) {
    await this.db
      .updateTable('album')
      .set({ albumThumbnailAssetId: from })
      .where('id', '=', albumId)
      .where((eb) =>
        eb.or([eb('albumThumbnailAssetId', 'is', null), ...(to ? [eb('albumThumbnailAssetId', '=', to)] : [])]),
      )
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('album_asset')
            .select('album_asset.assetId')
            .where('album_asset.albumId', '=', albumId)
            .where('album_asset.assetId', '=', from),
        ),
      )
      .execute();
  }

  async renameAlbum(id: string, albumName: string) {
    await this.db.updateTable('album').set({ albumName }).where('id', '=', id).execute();
  }

  async getFaces(assetId: string): Promise<{ id: string; personGroupId: string }[]> {
    const faces = await this.db
      .selectFrom('asset_face')
      .select(['asset_face.id', 'asset_face.personGroupId'])
      .where('asset_face.assetId', '=', assetId)
      .where('asset_face.personGroupId', 'is not', null)
      .where('asset_face.deletedAt', 'is', null)
      .execute();
    return faces.map(({ id, personGroupId }) => ({ id, personGroupId: personGroupId! }));
  }

  async copyFaces(fromAssetId: string, toAssetId: string): Promise<{ id: string; personGroupId: string }[]> {
    return this.db.transaction().execute(async (tx) => {
      const present = await tx
        .selectFrom('asset_face')
        .select('id')
        .where('assetId', '=', toAssetId)
        .limit(1)
        .executeTakeFirst();
      if (present) {
        return [];
      }
      const faces = await tx
        .selectFrom('asset_face')
        .leftJoin('face_search', 'face_search.faceId', 'asset_face.id')
        .select([
          'asset_face.personGroupId',
          'asset_face.imageWidth',
          'asset_face.imageHeight',
          'asset_face.boundingBoxX1',
          'asset_face.boundingBoxY1',
          'asset_face.boundingBoxX2',
          'asset_face.boundingBoxY2',
          'asset_face.sourceType',
          'asset_face.isVisible',
          'face_search.embedding',
        ])
        .where('asset_face.assetId', '=', fromAssetId)
        .where('asset_face.deletedAt', 'is', null)
        .execute();
      const copied: { id: string; personGroupId: string }[] = [];
      for (const { embedding, ...face } of faces) {
        const { id } = await tx
          .insertInto('asset_face')
          .values({ ...face, assetId: toAssetId })
          .returning('id')
          .executeTakeFirstOrThrow();
        if (embedding) {
          await tx.insertInto('face_search').values({ faceId: id, embedding }).execute();
        }
        if (face.personGroupId) {
          copied.push({ id, personGroupId: face.personGroupId });
        }
      }
      return copied;
    });
  }

  async move(asset: MovableAsset, move: AssetMove) {
    await this.db.transaction().execute(async (tx) => {
      const ownerChanged = asset.ownerId !== move.ownerId;
      await tx
        .updateTable('asset')
        .set({
          originalPath: move.originalPath,
          checksum: move.checksum,
          libraryId: move.libraryId,
          ownerId: move.ownerId,
          ...(ownerChanged && { stackId: null }),
        })
        .where('id', '=', move.id)
        .execute();
      if (move.sidecarPath) {
        await tx
          .updateTable('asset_file')
          .set({ path: move.sidecarPath })
          .where('assetId', '=', move.id)
          .where('type', '=', AssetFileType.Sidecar)
          .where('isEdited', '=', false)
          .execute();
      }
      if (ownerChanged) {
        await tx.deleteFrom('tag_asset').where('assetId', '=', move.id).execute();
      }
      if (move.leaveAlbum) {
        await tx
          .deleteFrom('album_asset')
          .where('assetId', '=', move.id)
          .where('albumId', 'in', (qb) =>
            qb
              .selectFrom('album')
              .innerJoin('album_user', 'album_user.albumId', 'album.id')
              .select('album.id')
              .where('album_user.userId', '=', asset.ownerId)
              .where('album_user.role', '=', AlbumUserRole.Owner)
              .where('album.albumName', '=', move.leaveAlbum!),
          )
          .execute();
      }
    });
  }
}
