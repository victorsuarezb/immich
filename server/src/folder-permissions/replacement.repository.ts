import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AssetFileType } from 'src/enum.js';
import { FaceState, FeaturedFace, PhotoState } from 'src/folder-permissions/replacement.js';
import { Box } from 'src/folder-permissions/rotation.js';
import { DB } from 'src/schema/index.js';

export type ReplaceableAsset = PhotoState & {
  id: string;
  ownerId: string;
  originalPath: string;
  originalFileName: string;
  isEdited: boolean;
  lockedProperties: string[] | null;
};

@Injectable()
export class FolderReplacementRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async getAsset(id: string): Promise<ReplaceableAsset | undefined> {
    return this.db
      .selectFrom('asset')
      .innerJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select([
        'asset.id',
        'asset.ownerId',
        'asset.originalPath',
        'asset.originalFileName',
        'asset.isEdited',
        'asset.width',
        'asset.height',
        'asset_exif.exifImageWidth',
        'asset_exif.exifImageHeight',
        'asset_exif.orientation',
        'asset_exif.lockedProperties',
      ])
      .where('asset.id', '=', id)
      .where('asset.deletedAt', 'is', null)
      .where('asset.isOffline', '=', false)
      .executeTakeFirst();
  }

  /** Every face, also those that someone removed, because removing can be undone */
  async getFaces(assetId: string): Promise<FaceState[]> {
    const rows = await this.db
      .selectFrom('asset_face')
      .select([
        'id',
        'deletedAt',
        'boundingBoxX1 as x1',
        'boundingBoxY1 as y1',
        'boundingBoxX2 as x2',
        'boundingBoxY2 as y2',
        'imageWidth',
        'imageHeight',
      ])
      .where('assetId', '=', assetId)
      .orderBy('id')
      .execute();
    return rows.map((row) => ({ ...row, deletedAt: row.deletedAt ? new Date(row.deletedAt).toISOString() : null }));
  }

  /** The record of a photo follows its new file. The scan of Immich finds nothing to do afterwards */
  async savePhoto(
    assetId: string,
    { width, height, ...exif }: PhotoState,
    { size, modifiedAt }: { size: number; modifiedAt: Date },
    faces: FaceState[],
  ) {
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('asset')
        .set({ width, height, fileModifiedAt: modifiedAt, duplicateId: null })
        .where('id', '=', assetId)
        .execute();
      await tx
        .updateTable('asset_exif')
        .set({ ...exif, fileSizeInByte: size, modifyDate: modifiedAt })
        .where('assetId', '=', assetId)
        .execute();
      for (const { id, deletedAt, ...box } of faces) {
        await tx
          .updateTable('asset_face')
          .set({ ...toColumns(box), deletedAt })
          .where('id', '=', id)
          .execute();
      }
    });
  }

  async rename(
    assetId: string,
    {
      sidecarPath,
      ...file
    }: { originalPath: string; originalFileName: string; checksum: Buffer; sidecarPath?: string },
  ) {
    await this.db.transaction().execute(async (tx) => {
      await tx.updateTable('asset').set(file).where('id', '=', assetId).execute();
      if (sidecarPath) {
        await tx
          .updateTable('asset_file')
          .set({ path: sidecarPath })
          .where('assetId', '=', assetId)
          .where('type', '=', AssetFileType.Sidecar)
          .where('isEdited', '=', false)
          .execute();
      }
    });
  }

  async setBox(faceId: string, box: Box) {
    await this.db.updateTable('asset_face').set(toColumns(box)).where('id', '=', faceId).execute();
  }

  async setSidecar(assetId: string, path: string | null) {
    await this.db.transaction().execute(async (tx) => {
      await tx
        .deleteFrom('asset_file')
        .where('assetId', '=', assetId)
        .where('type', '=', AssetFileType.Sidecar)
        .where('isEdited', '=', false)
        .execute();
      if (path) {
        await tx.insertInto('asset_file').values({ assetId, type: AssetFileType.Sidecar, path }).execute();
      }
    });
  }

  /** Accounts whose picture of someone is one of these faces */
  async getFeatured(faceIds: string[]): Promise<{ ownerId: string; personGroupId: string; faceId: string }[]> {
    if (faceIds.length === 0) {
      return [];
    }
    const rows = await this.db
      .selectFrom('person')
      .select(['ownerId', 'personGroupId', 'faceAssetId as faceId'])
      .where('faceAssetId', 'in', faceIds)
      .execute();
    return rows.map((row) => ({ ...row, faceId: row.faceId! }));
  }

  /** Nothing changes when someone chose another picture in the meantime */
  async moveFeatured({ ownerId, personGroupId, from, to }: FeaturedFace) {
    await this.db
      .updateTable('person')
      .set({ faceAssetId: to })
      .where('ownerId', '=', ownerId)
      .where('personGroupId', '=', personGroupId)
      .where('faceAssetId', '=', from)
      .execute();
  }

  async setCover(albumId: string, from: string, to: string) {
    await this.db
      .updateTable('album')
      .set({ albumThumbnailAssetId: to })
      .where('id', '=', albumId)
      .where('albumThumbnailAssetId', '=', from)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('album_asset')
            .select('album_asset.assetId')
            .where('album_asset.albumId', '=', albumId)
            .where('album_asset.assetId', '=', to),
        ),
      )
      .execute();
  }
}

const toColumns = ({ x1, y1, x2, y2, imageWidth, imageHeight }: Box) => ({
  boundingBoxX1: x1,
  boundingBoxY1: y1,
  boundingBoxX2: x2,
  boundingBoxY2: y2,
  imageWidth,
  imageHeight,
});
