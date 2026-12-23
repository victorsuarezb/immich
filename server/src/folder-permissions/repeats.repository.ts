import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AlbumUserRole, AssetFileType, AssetStatus, AssetVisibility, VectorIndex } from 'src/enum.js';
import { RepeatFace, RepeatFile } from 'src/folder-permissions/repeats.js';
import { probes } from 'src/repositories/database.repository.js';
import { DB } from 'src/schema/index.js';

export type RepeatRow = Awaited<ReturnType<RepeatsRepository['getCopies']>>[number];

export type TrashedRow = {
  id: string;
  ownerId: string;
  libraryId: string | null;
  originalPath: string;
  status: AssetStatus;
};

@Injectable()
export class RepeatsRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  private selectArchive() {
    return this.db
      .selectFrom('asset')
      .where('asset.libraryId', 'is not', null)
      .where('asset.deletedAt', 'is', null)
      .where('asset.isOffline', '=', false)
      .where('asset.visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive]);
  }

  async getFiles(root: string): Promise<RepeatFile[]> {
    const rows = await this.selectArchive()
      .select([
        'asset.id',
        'asset.type',
        'asset.originalPath as path',
        'asset.width',
        'asset.height',
        'asset.duration',
        'asset.thumbhash',
      ])
      .where(sql<boolean>`starts_with(asset."originalPath", ${`${root}/`})`)
      .orderBy('asset.originalPath')
      .execute();
    return rows.map((row) => ({ ...row, thumbhash: row.thumbhash?.toString('hex') ?? null }));
  }

  /** Photos of any folder that look like each of the given ones, whatever their dates */
  async getLookalikes(ids: string[], maxDistance: number): Promise<[string, string][]> {
    if (ids.length === 0) {
      return [];
    }
    return this.db.transaction().execute(async (tx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(tx);
      const embeddings = await tx
        .selectFrom('smart_search')
        .select(['assetId', 'embedding'])
        .where('assetId', 'in', ids)
        .execute();
      const pairs: [string, string][] = [];
      for (const { assetId, embedding } of embeddings) {
        const near = await tx
          .selectFrom('asset')
          .innerJoin('smart_search', 'smart_search.assetId', 'asset.id')
          .select(['asset.id', sql<number>`smart_search.embedding <=> ${embedding}`.as('distance')])
          .where('asset.libraryId', 'is not', null)
          .where('asset.deletedAt', 'is', null)
          .where('asset.visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive])
          .orderBy('distance')
          .limit(20)
          .execute();
        for (const { id, distance } of near) {
          if (id !== assetId && distance <= maxDistance) {
            pairs.push(id < assetId ? [id, assetId] : [assetId, id]);
          }
        }
      }
      return pairs;
    });
  }

  async getPictures(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await this.db
      .selectFrom('asset_file')
      .select(['assetId', 'path'])
      .where('assetId', 'in', ids)
      .where('type', '=', AssetFileType.Thumbnail)
      .where('isEdited', '=', false)
      .execute();
    return new Map(rows.map(({ assetId, path }) => [assetId, path]));
  }

  async getCopies(ids: string[]) {
    if (ids.length === 0) {
      return [];
    }
    return this.selectArchive()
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
        'asset.libraryId',
        'asset.type',
        'asset.originalPath as path',
        'asset.width',
        'asset.height',
        'asset.livePhotoVideoId',
        'asset_file.path as sidecarPath',
        'asset_exif.dateTimeOriginal',
        'asset_exif.timeZone',
        'asset_exif.latitude',
        'asset_exif.longitude',
        'asset_exif.city',
        'asset_exif.country',
        'asset_exif.description',
        'asset_exif.rating',
        'asset_exif.make',
        'asset_exif.model',
        'asset_exif.lockedProperties',
      ])
      .where('asset.id', 'in', ids)
      .execute();
  }

  async getFaces(assetIds: string[]): Promise<RepeatFace[]> {
    if (assetIds.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('asset_face')
      .select((eb) => [
        'asset_face.id',
        'asset_face.assetId',
        'asset_face.personGroupId',
        'asset_face.boundingBoxX1 as x1',
        'asset_face.boundingBoxY1 as y1',
        'asset_face.boundingBoxX2 as x2',
        'asset_face.boundingBoxY2 as y2',
        'asset_face.imageWidth',
        'asset_face.imageHeight',
        sql<string>`coalesce(${eb
          .selectFrom('person')
          .select('person.name')
          .whereRef('person.personGroupId', '=', 'asset_face.personGroupId')
          .where('person.name', '!=', '')
          .orderBy('person.createdAt')
          .limit(1)}, '')`.as('name'),
      ])
      .where('asset_face.assetId', 'in', assetIds)
      .where('asset_face.deletedAt', 'is', null)
      .where('asset_face.isVisible', '=', true)
      .orderBy('asset_face.id')
      .execute();
  }

  /** Copies one face to another photo with the same shape, keeping what is needed to recognise it */
  async copyFace(faceId: string, assetId: string): Promise<string> {
    return this.db.transaction().execute(async (tx) => {
      const { embedding, ...face } = await tx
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
        .where('asset_face.id', '=', faceId)
        .executeTakeFirstOrThrow();
      const { id } = await tx
        .insertInto('asset_face')
        .values({ ...face, assetId })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (embedding) {
        await tx.insertInto('face_search').values({ faceId: id, embedding }).execute();
      }
      return id;
    });
  }

  async getAlbums(assetIds: string[]): Promise<{ assetId: string; id: string; name: string; ownerId: string }[]> {
    if (assetIds.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('album_asset')
      .innerJoin('album', 'album.id', 'album_asset.albumId')
      .innerJoin('album_user', (join) =>
        join.onRef('album_user.albumId', '=', 'album.id').on('album_user.role', '=', AlbumUserRole.Owner),
      )
      .select(['album_asset.assetId', 'album.id', 'album.albumName as name', 'album_user.userId as ownerId'])
      .where('album_asset.assetId', 'in', assetIds)
      .where('album.deletedAt', 'is', null)
      .execute();
  }

  async getMotionPart(id: string): Promise<{ id: string; libraryId: string | null; path: string; uses: number }> {
    return this.db
      .selectFrom('asset')
      .select((eb) => [
        'asset.id',
        'asset.libraryId',
        'asset.originalPath as path',
        eb
          .selectFrom('asset as photo')
          .select(sql<number>`count(*)::int`.as('count'))
          .whereRef('photo.livePhotoVideoId', '=', 'asset.id')
          .$asScalar()
          .$notNull()
          .as('uses'),
      ])
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
  }

  /** Immich leaves offline photos alone: it neither scans nor deletes their files, so the trash is ours to manage */
  async trash(id: string, file: { originalPath: string; checksum: Buffer; sidecarPath: string | null }) {
    await this.setFile(id, file, { status: AssetStatus.Trashed, deletedAt: new Date(), isOffline: true });
  }

  async restore(id: string, file: { originalPath: string; checksum: Buffer; sidecarPath: string | null }) {
    await this.setFile(id, file, { status: AssetStatus.Active, deletedAt: null, isOffline: false });
  }

  private async setFile(
    id: string,
    { sidecarPath, ...file }: { originalPath: string; checksum: Buffer; sidecarPath: string | null },
    state: { status: AssetStatus; deletedAt: Date | null; isOffline: boolean },
  ) {
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('asset')
        .set({ ...file, ...state, duplicateId: null })
        .where('id', '=', id)
        .execute();
      if (sidecarPath) {
        await tx
          .updateTable('asset_file')
          .set({ path: sidecarPath })
          .where('assetId', '=', id)
          .where('type', '=', AssetFileType.Sidecar)
          .where('isEdited', '=', false)
          .execute();
      }
    });
  }

  async getTrashed(ids: string[]): Promise<TrashedRow[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('asset')
      .select(['id', 'ownerId', 'libraryId', 'originalPath', 'status'])
      .where('id', 'in', ids)
      .where('status', '=', AssetStatus.Trashed)
      .execute();
  }

  async hasActiveFiles(folder: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('asset')
      .select('id')
      .where(sql<boolean>`starts_with(asset."originalPath", ${`${folder}/`})`)
      .where('deletedAt', 'is', null)
      .limit(1)
      .executeTakeFirst();
    return !!row;
  }
}
