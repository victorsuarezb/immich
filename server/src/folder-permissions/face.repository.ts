import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { FaceSnapshot } from 'src/folder-permissions/change-log.js';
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

  async dropUnseenPictures(unitEmailDomain: string): Promise<string[]> {
    const unseen = this.db
      .selectFrom('person as unseen')
      .innerJoin('user as viewer', 'viewer.id', 'unseen.ownerId')
      .innerJoin('asset_face', 'asset_face.id', 'unseen.faceAssetId')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .innerJoin('user as unit', 'unit.id', 'asset.ownerId')
      .select(['unseen.ownerId', 'unseen.personGroupId', 'unseen.thumbnailPath'])
      .where('unit.email', 'like', `%@${unitEmailDomain}`)
      .where('viewer.email', 'not like', `%@${unitEmailDomain}`)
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
}
