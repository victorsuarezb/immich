import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AssetVisibility } from 'src/enum.js';
import { FaceSnapshot } from 'src/folder-permissions/change-log.js';
import { PictureTarget } from 'src/folder-permissions/people-pictures.js';
import { DB } from 'src/schema/index.js';

@Injectable()
export class FolderPermissionsFaceRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async getFaces(assetIds: string[]): Promise<(FaceSnapshot & { assetId: string })[]> {
    if (assetIds.length === 0) {
      return [];
    }
    const faces = await this.db
      .selectFrom('asset_face')
      .select(['asset_face.id', 'asset_face.assetId', 'asset_face.personGroupId'])
      .where('asset_face.assetId', 'in', assetIds)
      .where('asset_face.deletedAt', 'is', null)
      .orderBy('asset_face.id')
      .execute();
    return faces.map(({ id, assetId, personGroupId }) => ({ id, assetId, personId: personGroupId }));
  }

  async getAssetIds(faceIds: string[]): Promise<{ id: string; assetId: string }[]> {
    if (faceIds.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('asset_face')
      .select(['asset_face.id', 'asset_face.assetId'])
      .where('asset_face.id', 'in', faceIds)
      .execute();
  }

  async assign(faceId: string, personId: string | null) {
    await this.db.updateTable('asset_face').set({ personGroupId: personId }).where('id', '=', faceId).execute();
  }

  async restore(faceId: string, personId: string | null) {
    await this.db
      .updateTable('asset_face')
      .set({ deletedAt: null, personGroupId: personId })
      .where('id', '=', faceId)
      .execute();
  }

  /** Accounts of other people whose picture of someone is not the one that this user has */
  async getPictureTargets(userId: string, unitEmailDomain: string, personGroupId?: string): Promise<PictureTarget[]> {
    const rows = await this.db
      .selectFrom('person as reference')
      .innerJoin('asset_face', (join) =>
        join
          .onRef('asset_face.id', '=', 'reference.faceAssetId')
          .onRef('asset_face.personGroupId', '=', 'reference.personGroupId')
          .on('asset_face.deletedAt', 'is', null),
      )
      .innerJoin('asset', (join) =>
        join
          .onRef('asset.id', '=', 'asset_face.assetId')
          .on('asset.deletedAt', 'is', null)
          .on('asset.visibility', '!=', AssetVisibility.Locked),
      )
      .innerJoin('person', (join) =>
        join
          .onRef('person.personGroupId', '=', 'reference.personGroupId')
          .onRef('person.ownerId', '!=', 'reference.ownerId'),
      )
      .innerJoin('user as viewer', (join) =>
        join.onRef('viewer.id', '=', 'person.ownerId').on('viewer.deletedAt', 'is', null),
      )
      .select([
        'person.ownerId',
        'person.personGroupId',
        'person.thumbnailPath',
        'asset_face.id as faceAssetId',
        'reference.thumbnailPath as source',
      ])
      .select((eb) =>
        eb
          .or([
            eb('asset.ownerId', '=', eb.ref('person.ownerId')),
            eb.exists(
              eb
                .selectFrom('person_user')
                .whereRef('person_user.personGroupId', '=', 'person.personGroupId')
                .whereRef('person_user.sharedById', '=', 'asset.ownerId')
                .whereRef('person_user.sharedWithId', '=', 'person.ownerId'),
            ),
          ])
          .as('isSeen'),
      )
      .where('reference.ownerId', '=', userId)
      .where('viewer.email', 'not like', `%@${unitEmailDomain}`)
      .where((eb) => eb('person.faceAssetId', 'is distinct from', eb.ref('asset_face.id')))
      .$if(personGroupId !== undefined, (qb) => qb.where('reference.personGroupId', '=', personGroupId!))
      .execute();
    return rows.map((row) => ({ ...row, isSeen: !!row.isSeen }));
  }

  /** Folder accounts lend their pictures to those who see the folder, so they must come from the folder itself */
  async getBorrowedPictures(unitEmailDomain: string) {
    return this.db
      .selectFrom('person')
      .innerJoin('user as unit', 'unit.id', 'person.ownerId')
      .innerJoin('asset_face', 'asset_face.id', 'person.faceAssetId')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .select(['person.ownerId', 'person.personGroupId', 'person.thumbnailPath'])
      .select((eb) =>
        eb
          .selectFrom('asset_face as own')
          .innerJoin('asset as photo', 'photo.id', 'own.assetId')
          .select('own.id')
          .whereRef('own.personGroupId', '=', 'person.personGroupId')
          .whereRef('photo.ownerId', '=', 'person.ownerId')
          .where('own.deletedAt', 'is', null)
          .where('own.isVisible', 'is', true)
          .where('photo.deletedAt', 'is', null)
          .limit(1)
          .as('ownFaceId'),
      )
      .where('unit.email', 'like', `%@${unitEmailDomain}`)
      .whereRef('asset.ownerId', '!=', 'person.ownerId')
      .execute();
  }

  async dropUnseenPictures(unitEmailDomain: string, sharedFaceIds: Set<string> = new Set()): Promise<string[]> {
    const unseen = this.db
      .selectFrom('person as unseen')
      .innerJoin('user as viewer', 'viewer.id', 'unseen.ownerId')
      .innerJoin('asset_face', 'asset_face.id', 'unseen.faceAssetId')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .innerJoin('user as unit', 'unit.id', 'asset.ownerId')
      .select(['unseen.ownerId', 'unseen.personGroupId', 'unseen.thumbnailPath'])
      .where('unit.email', 'like', `%@${unitEmailDomain}`)
      .where('viewer.email', 'not like', `%@${unitEmailDomain}`)
      .$if(sharedFaceIds.size > 0, (qb) => qb.where('unseen.faceAssetId', 'not in', [...sharedFaceIds]))
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('person_user')
              .whereRef('person_user.personGroupId', '=', 'unseen.personGroupId')
              .whereRef('person_user.sharedById', '=', 'unit.id')
              .whereRef('person_user.sharedWithId', '=', 'viewer.id'),
          ),
        ),
      )
      .as('unseen');
    const dropped = await this.db
      .updateTable('person')
      .from(unseen)
      .set({ faceAssetId: null, thumbnailPath: '' })
      .whereRef('person.ownerId', '=', 'unseen.ownerId')
      .whereRef('person.personGroupId', '=', 'unseen.personGroupId')
      .returning('unseen.thumbnailPath')
      .execute();
    return dropped.map(({ thumbnailPath }) => thumbnailPath).filter(Boolean);
  }

  async remove(faceId: string) {
    await this.db.updateTable('asset_face').set({ deletedAt: new Date() }).where('id', '=', faceId).execute();
  }

  async getNamedPeople(ownerIds: string[]) {
    if (ownerIds.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('person')
      .select(['person.ownerId', 'person.personGroupId as personId', 'person.name'])
      .where('person.ownerId', 'in', ownerIds)
      .where('person.name', '!=', '')
      .orderBy('person.personGroupId')
      .orderBy('person.ownerId')
      .execute();
  }

  /** Every folder with photos of these accounts, and in how many of its photos any of these people appears */
  async getFoldersOfPeople(ownerIds: string[], personIds: string[]) {
    if (ownerIds.length === 0 || personIds.length === 0) {
      return [];
    }
    const rows = await this.db
      .selectFrom('asset')
      .select(sql<string>`regexp_replace(asset."originalPath", '/[^/]*$', '')`.as('folder'))
      .select((eb) => eb.fn.countAll<string>().as('total'))
      .select((eb) =>
        eb.fn
          .countAll<string>()
          .filterWhere((eb) =>
            eb.exists(
              eb
                .selectFrom('asset_face')
                .select('asset_face.id')
                .whereRef('asset_face.assetId', '=', 'asset.id')
                .where('asset_face.personGroupId', 'in', personIds)
                .where('asset_face.deletedAt', 'is', null)
                .where('asset_face.isVisible', 'is', true),
            ),
          )
          .as('photos'),
      )
      .where('asset.ownerId', 'in', ownerIds)
      .where('asset.libraryId', 'is not', null)
      .where('asset.deletedAt', 'is', null)
      .where('asset.isOffline', '=', false)
      .where('asset.visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive])
      .groupBy('folder')
      .orderBy('folder')
      .execute();
    return rows.map(({ folder, total, photos }) => ({ folder, total: Number(total), photos: Number(photos) }));
  }
}
