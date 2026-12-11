import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AlbumUserRole, AssetFileType } from 'src/enum.js';
import { DB } from 'src/schema/index.js';

export type MovableAsset = {
  id: string;
  ownerId: string;
  libraryId: string | null;
  originalPath: string;
  sidecarPath: string | null;
};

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
      .select(['asset.id', 'asset.ownerId', 'asset.libraryId', 'asset.originalPath', 'asset_file.path as sidecarPath'])
      .where('asset.id', 'in', ids)
      .where('asset.deletedAt', 'is', null)
      .execute();
  }

  async getPersonIds(assetId: string): Promise<string[]> {
    const faces = await this.db
      .selectFrom('asset_face')
      .select('asset_face.personGroupId')
      .where('asset_face.assetId', '=', assetId)
      .where('asset_face.personGroupId', 'is not', null)
      .where('asset_face.deletedAt', 'is', null)
      .execute();
    return [...new Set(faces.map(({ personGroupId }) => personGroupId!))];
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
