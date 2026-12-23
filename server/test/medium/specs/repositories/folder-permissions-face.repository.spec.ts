import { Kysely } from 'kysely';
import { PersonUserRole } from 'src/dtos/person.dto.js';
import { UNIT_EMAIL_DOMAIN } from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { MediumTestContext, newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let database: Kysely<DB>;

const setup = async () => {
  const { ctx } = newMediumService(BaseService, { database, real: [], mock: [LoggingRepository] });
  const { user: viewer } = await ctx.newUser();
  const { user: seen } = await ctx.newUser({ email: `seen-${viewer.id}@${UNIT_EMAIL_DOMAIN}` });
  const { user: unseen } = await ctx.newUser({ email: `unseen-${viewer.id}@${UNIT_EMAIL_DOMAIN}` });
  const { result: person } = await ctx.newPerson({ ownerId: seen.id, name: 'Ana', thumbnailPath: '/seen.webp' });
  const { personGroupId } = person;
  await ctx.newPerson({ ownerId: unseen.id, personGroupId, name: 'Ana', thumbnailPath: '/unseen.webp' });
  await ctx.newPersonUser({
    personGroupId,
    sharedById: seen.id,
    sharedWithId: viewer.id,
    role: PersonUserRole.Read,
  });
  return {
    ctx,
    sut: new FolderPermissionsFaceRepository(database),
    people: ctx.get(PersonRepository),
    viewer,
    seen,
    unseen,
    personGroupId,
  };
};

const newFace = async (ctx: MediumTestContext, ownerId: string, personGroupId: string) => {
  const { asset } = await ctx.newAsset({ ownerId });
  const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId });
  return assetFace.id;
};

const getMissing = async (people: PersonRepository, ownerId: string) => {
  const missing = [];
  for await (const person of people.getAll({ thumbnailPath: '' })) {
    if (person.ownerId === ownerId) {
      missing.push(person.personGroupId);
    }
  }
  return missing;
};

beforeAll(async () => {
  database = await getKyselyDB();
});

describe(FolderPermissionsFaceRepository.name, () => {
  it('drops the face picture of a viewer when it comes from a folder they cannot see', async () => {
    const { ctx, sut, people, viewer, unseen, personGroupId } = await setup();
    const faceAssetId = await newFace(ctx, unseen.id, personGroupId);
    await people.update({ ownerId: viewer.id, personGroupId, faceAssetId, thumbnailPath: '/borrowed.webp' });

    await expect(sut.dropUnseenPictures(UNIT_EMAIL_DOMAIN)).resolves.toEqual(['/borrowed.webp']);

    await expect(people.getForThumbnail({ ownerId: viewer.id, personGroupId })).resolves.toEqual({
      thumbnailPath: '',
      sharedThumbnailPath: '/seen.webp',
    });
    await expect(sut.dropUnseenPictures(UNIT_EMAIL_DOMAIN)).resolves.toEqual([]);
  });

  it('keeps the pictures of the folders and those a viewer took from a folder they can see', async () => {
    const { ctx, sut, people, viewer, seen, unseen, personGroupId } = await setup();
    const faceAssetId = await newFace(ctx, seen.id, personGroupId);
    await people.update({ ownerId: viewer.id, personGroupId, faceAssetId, thumbnailPath: '/chosen.webp' });
    await people.update({ ownerId: unseen.id, personGroupId, faceAssetId });

    await expect(sut.dropUnseenPictures(UNIT_EMAIL_DOMAIN)).resolves.toEqual([]);
  });

  it('does not ask for a picture of its own for a person that only comes from a folder', async () => {
    const { ctx, people, viewer, seen, personGroupId } = await setup();
    await newFace(ctx, seen.id, personGroupId);

    await expect(getMissing(people, viewer.id)).resolves.toEqual([]);

    await newFace(ctx, viewer.id, personGroupId);

    await expect(getMissing(people, viewer.id)).resolves.toEqual([personGroupId]);
  });
});
