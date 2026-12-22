import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AssetFileType, AssetVisibility } from 'src/enum.js';
import { FileFace, FileMetadataAsset } from 'src/folder-permissions/file-metadata.js';
import { DB } from 'src/schema/index.js';

export type MetadataAssetRow = Omit<FileMetadataAsset, 'tags' | 'faces'> & { ownerId: string };

type AssetRow = Awaited<ReturnType<ReturnType<FolderMetadataRepository['selectAssets']>['execute']>>[number];

const toMetadataRow = (row: AssetRow): MetadataAssetRow => ({
  ...row,
  sidecarPath: row.sidecarPath ?? null,
  description: row.description ?? null,
  dateTimeOriginal: row.dateTimeOriginal ?? null,
  timeZone: row.timeZone ?? null,
  lockedProperties: row.lockedProperties ?? null,
  latitude: row.latitude ?? null,
  longitude: row.longitude ?? null,
  rating: row.rating ?? null,
  orientation: row.orientation ?? null,
  width: row.width ?? null,
  height: row.height ?? null,
});

@Injectable()
export class FolderMetadataRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async getAssets(afterId: string | null, limit: number): Promise<MetadataAssetRow[]> {
    const rows = await this.selectAssets()
      .where('asset.libraryId', 'is not', null)
      .where('asset.deletedAt', 'is', null)
      .where('asset.isOffline', '=', false)
      .where('asset.visibility', '!=', AssetVisibility.Hidden)
      .$if(afterId !== null, (qb) => qb.where('asset.id', '>', afterId!))
      .orderBy('asset.id')
      .limit(limit)
      .execute();
    return rows.map((row) => toMetadataRow(row));
  }

  async getAssetsByIds(ids: string[]): Promise<MetadataAssetRow[]> {
    if (ids.length === 0) {
      return [];
    }
    const rows = await this.selectAssets().where('asset.id', 'in', ids).execute();
    return rows.map((row) => toMetadataRow(row));
  }

  private selectAssets() {
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .leftJoin('asset_file', (join) =>
        join
          .onRef('asset_file.assetId', '=', 'asset.id')
          .on('asset_file.type', '=', AssetFileType.Sidecar)
          .on('asset_file.isEdited', '=', false),
      )
      .select([
        'asset.id',
        'asset.ownerId',
        'asset.originalPath',
        'asset_file.path as sidecarPath',
        'asset_exif.description',
        'asset_exif.dateTimeOriginal',
        'asset_exif.timeZone',
        'asset_exif.lockedProperties',
        'asset_exif.latitude',
        'asset_exif.longitude',
        'asset_exif.rating',
        'asset_exif.orientation',
        'asset_exif.exifImageWidth as width',
        'asset_exif.exifImageHeight as height',
      ]);
  }

  async getTags(assetIds: string[]): Promise<{ assetId: string; tagId: string; value: string }[]> {
    if (assetIds.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('tag_asset')
      .innerJoin('tag', 'tag.id', 'tag_asset.tagId')
      .select(['tag_asset.assetId', 'tag_asset.tagId', 'tag.value'])
      .where('tag_asset.assetId', 'in', assetIds)
      .execute();
  }

  async getFaces(assetIds: string[]): Promise<(FileFace & { assetId: string })[]> {
    if (assetIds.length === 0) {
      return [];
    }
    const faces = await this.db
      .selectFrom('asset_face')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .leftJoin('person', (join) =>
        join
          .onRef('person.personGroupId', '=', 'asset_face.personGroupId')
          .onRef('person.ownerId', '=', 'asset.ownerId'),
      )
      .select((eb) => [
        'asset_face.assetId',
        'asset_face.boundingBoxX1 as x1',
        'asset_face.boundingBoxY1 as y1',
        'asset_face.boundingBoxX2 as x2',
        'asset_face.boundingBoxY2 as y2',
        'asset_face.imageWidth',
        'asset_face.imageHeight',
        sql<string>`coalesce(nullif(${eb.ref('person.name')}, ''), ${eb
          .selectFrom('person as named')
          .select('named.name')
          .whereRef('named.personGroupId', '=', 'asset_face.personGroupId')
          .where('named.name', '!=', '')
          .orderBy('named.createdAt')
          .limit(1)}, '')`.as('name'),
      ])
      .where('asset_face.assetId', 'in', assetIds)
      .where('asset_face.personGroupId', 'is not', null)
      .where('asset_face.deletedAt', 'is', null)
      .where('asset_face.isVisible', '=', true)
      .where((eb) => eb.or([eb('person.isHidden', 'is', null), eb('person.isHidden', '=', false)]))
      .execute();
    return faces.filter((face) => face.name);
  }

  async removeTags(assetId: string, tagIds: string[]) {
    if (tagIds.length === 0) {
      return;
    }
    await this.db.deleteFrom('tag_asset').where('assetId', '=', assetId).where('tagId', 'in', tagIds).execute();
  }
}
