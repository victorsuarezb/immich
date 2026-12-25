import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AlbumUserRole } from 'src/enum.js';
import { UNIT_EMAIL_DOMAIN, getUnitEmail, getUnitName } from 'src/folder-permissions/applier-plan.js';
import { DB } from 'src/schema/index.js';

export type RenamedLibrary = { id: string; name: string; importPaths: string[]; exclusionPatterns: string[] };

export type RenamePlan = {
  /** Absolute, as in the paths of the photos */
  from: string;
  to: string;
  /** Relative to the root, as in the names of the albums */
  albumFrom: string;
  albumTo: string;
  units: { from: string; to: string }[];
  libraries: RenamedLibrary[];
  hash: (path: string) => Buffer;
};

@Injectable()
export class FolderRenameRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  private getFolderAlbums(db: Kysely<DB>, folder: string) {
    return db
      .selectFrom('album')
      .innerJoin('album_user', (join) =>
        join.onRef('album_user.albumId', '=', 'album.id').on('album_user.role', '=', AlbumUserRole.Owner),
      )
      .innerJoin('user', 'user.id', 'album_user.userId')
      .select((eb) => [
        'album.id',
        eb
          .exists(
            eb.selectFrom('album_asset').select('album_asset.assetId').whereRef('album_asset.albumId', '=', 'album.id'),
          )
          .as('hasPhotos'),
      ])
      .where('user.email', 'like', `%@${UNIT_EMAIL_DOMAIN}`)
      .where('album.deletedAt', 'is', null)
      .where((eb) =>
        eb.or([eb('album.albumName', '=', folder), sql<boolean>`starts_with(album."albumName", ${`${folder}/`})`]),
      );
  }

  /** Photos and albums of an earlier folder that had the wanted name, such as those in the trash of Immich */
  async hasLeftovers(folder: string, album: string): Promise<boolean> {
    const photo = await this.db
      .selectFrom('asset')
      .select('id')
      .where('libraryId', 'is not', null)
      .where(sql<boolean>`starts_with(asset."originalPath", ${`${folder}/`})`)
      .limit(1)
      .executeTakeFirst();
    if (photo) {
      return true;
    }
    const albums = await this.getFolderAlbums(this.db, album).execute();
    return albums.some(({ hasPhotos }) => hasPhotos);
  }

  /** Everything that Immich knows by the path of the folder, all of it or nothing */
  async rename({ from, to, albumFrom, albumTo, units, libraries, hash }: RenamePlan): Promise<number> {
    return this.db.transaction().execute(async (tx) => {
      const rows = await tx
        .selectFrom('asset')
        .select(['id', 'originalPath'])
        .where('libraryId', 'is not', null)
        .where(sql<boolean>`starts_with(asset."originalPath", ${`${from}/`})`)
        .execute();
      for (let index = 0; index < rows.length; index += 1000) {
        const changes = rows.slice(index, index + 1000).map(({ id, originalPath }) => {
          const path = to + originalPath.slice(from.length);
          return { id, path, checksum: hash(path).toString('hex') };
        });
        await sql`
          update asset
          set "originalPath" = change.path, checksum = decode(change.checksum, 'hex')
          from jsonb_to_recordset(${JSON.stringify(changes)}::text::jsonb) as change(id uuid, path text, checksum text)
          where asset.id = change.id
        `.execute(tx);
      }
      await tx
        .updateTable('asset_file')
        .set({ path: sql<string>`${to}::text || substr(path, char_length(${from}::text) + 1)` })
        .where(sql<boolean>`starts_with(path, ${`${from}/`})`)
        .execute();

      const albums = await this.getFolderAlbums(tx, albumFrom).execute();
      const ids = albums.map(({ id }) => id);
      const stale = await this.getFolderAlbums(tx, albumTo).execute();
      const staleIds = stale.filter(({ id, hasPhotos }) => !hasPhotos && !ids.includes(id)).map(({ id }) => id);
      if (staleIds.length > 0) {
        await tx.deleteFrom('album').where('id', 'in', staleIds).execute();
      }
      if (ids.length > 0) {
        await tx
          .updateTable('album')
          .set({ albumName: sql<string>`${albumTo}::text || substr("albumName", char_length(${albumFrom}::text) + 1)` })
          .where('id', 'in', ids)
          .execute();
      }

      for (const unit of units) {
        await this.renameAccount(tx, unit.from, unit.to);
      }
      for (const { id, name, importPaths, exclusionPatterns } of libraries) {
        await tx.updateTable('library').set({ name, importPaths, exclusionPatterns }).where('id', '=', id).execute();
      }
      return rows.length;
    });
  }

  /** The account of a folder is found by an email made from its path */
  private async renameAccount(tx: Kysely<DB>, from: string, to: string) {
    const [email, newEmail] = [getUnitEmail({ path: from }), getUnitEmail({ path: to })];
    const account = await tx.selectFrom('user').select(['id', 'name']).where('email', '=', email).executeTakeFirst();
    if (!account) {
      return;
    }
    if (email !== newEmail) {
      // The account of an earlier folder with that name takes the email that is now free
      const temporary = `renaming-${account.id}@${UNIT_EMAIL_DOMAIN}`;
      await tx.updateTable('user').set({ email: temporary }).where('id', '=', account.id).execute();
      await tx.updateTable('user').set({ email }).where('email', '=', newEmail).execute();
    }
    const name = account.name === getUnitName({ path: from }) ? getUnitName({ path: to }) : account.name;
    await tx.updateTable('user').set({ email: newEmail, name }).where('id', '=', account.id).execute();
  }
}
