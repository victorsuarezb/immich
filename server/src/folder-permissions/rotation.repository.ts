import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AssetFileType, AssetType, ExifOrientation } from 'src/enum.js';
import { Box, getQuarters, isMirrored } from 'src/folder-permissions/rotation.js';
import { DB } from 'src/schema/index.js';

export type RotationAsset = {
  id: string;
  ownerId: string;
  libraryId: string | null;
  type: AssetType;
  originalPath: string;
  sidecarPath: string | null;
  encodedVideoPath: string | null;
  livePhotoVideoId: string | null;
  orientation: string | null;
  isEdited: boolean;
};

export type RotatedFile = { orientation: number; size: number; modifiedAt: Date };

@Injectable()
export class FolderRotationRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async getAssets(ids: string[]): Promise<RotationAsset[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select([
        'asset.id',
        'asset.ownerId',
        'asset.libraryId',
        'asset.type',
        'asset.originalPath',
        'asset.livePhotoVideoId',
        'asset.isEdited',
        'asset_exif.orientation',
      ])
      .select((eb) => {
        const path = (type: AssetFileType) =>
          eb
            .selectFrom('asset_file')
            .select('asset_file.path')
            .whereRef('asset_file.assetId', '=', 'asset.id')
            .where('asset_file.type', '=', type)
            .where('asset_file.isEdited', '=', false)
            .limit(1);
        return [path(AssetFileType.Sidecar).as('sidecarPath'), path(AssetFileType.EncodedVideo).as('encodedVideoPath')];
      })
      .where('asset.id', 'in', ids)
      .where('asset.deletedAt', 'is', null)
      .where('asset.isOffline', '=', false)
      .execute();
  }

  /** Turns everything that is relative to the photo as it is shown, together with what was read from the file */
  async saveRotation(assetId: string, turn: ExifOrientation, { orientation, size, modifiedAt }: RotatedFile) {
    const swapsSides = getQuarters(turn) % 2 === 1;
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('asset')
        .set((eb) => ({
          fileModifiedAt: modifiedAt,
          ...(swapsSides && { width: eb.ref('asset.height'), height: eb.ref('asset.width') }),
        }))
        .where('id', '=', assetId)
        .execute();
      await tx
        .updateTable('asset_exif')
        .set({ orientation: String(orientation), fileSizeInByte: size, modifyDate: modifiedAt })
        .where('assetId', '=', assetId)
        .execute();
      const [left, top, right, bottom, width, height] = [
        sql<number>`"boundingBoxX1"`,
        sql<number>`"boundingBoxY1"`,
        sql<number>`"boundingBoxX2"`,
        sql<number>`"boundingBoxY2"`,
        sql<number>`"imageWidth"`,
        sql<number>`"imageHeight"`,
      ];
      const minus = (size: typeof left, value: typeof left) => sql<number>`${size} - (${value})`;
      const [x1, x2] = isMirrored(turn) ? [minus(width, right), minus(width, left)] : [left, right];
      const [y1, y2] = [top, bottom];
      const turned = [
        [x1, y1, x2, y2],
        [minus(height, y2), x1, minus(height, y1), x2],
        [minus(width, x2), minus(height, y2), minus(width, x1), minus(height, y1)],
        [y1, minus(width, x2), y2, minus(width, x1)],
      ][getQuarters(turn)];
      await tx
        .updateTable('asset_face')
        .set({
          boundingBoxX1: turned[0],
          boundingBoxY1: turned[1],
          boundingBoxX2: turned[2],
          boundingBoxY2: turned[3],
          ...(swapsSides && { imageWidth: height, imageHeight: width }),
        })
        .where('assetId', '=', assetId)
        .execute();
    });
  }

  /** Every face, also those that someone removed */
  async getFaceBoxes(assetId: string): Promise<Box[]> {
    return this.db
      .selectFrom('asset_face')
      .select([
        'boundingBoxX1 as x1',
        'boundingBoxY1 as y1',
        'boundingBoxX2 as x2',
        'boundingBoxY2 as y2',
        'imageWidth',
        'imageHeight',
      ])
      .where('assetId', '=', assetId)
      .execute();
  }

  /** The people whose picture comes from this photo */
  async getPicturedPeople(assetId: string): Promise<{ ownerId: string; personGroupId: string }[]> {
    return this.db
      .selectFrom('person')
      .innerJoin('asset_face', 'asset_face.id', 'person.faceAssetId')
      .select(['person.ownerId', 'person.personGroupId'])
      .where('asset_face.assetId', '=', assetId)
      .execute();
  }
}
