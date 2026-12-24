/** A featured photo that someone chose by hand. Immich does not tell them apart from those it sets on its own */
export type PictureChoice = { userId: string; personId: string; faceId: string; isShared: boolean };

export type PictureBody = { personId: string; name: string; from: string | null; to: string };

export const PICTURE_METHOD = 'PICTURE';

export type PictureTarget = {
  ownerId: string;
  personGroupId: string;
  faceAssetId: string;
  source: string;
  thumbnailPath: string;
  isSeen: boolean;
};

type PictureLine = Partial<PictureChoice & { isAdmin: boolean }> | null;

export const parsePictureChoices = (text: string): PictureChoice[] => {
  const choices: PictureChoice[] = [];
  for (const line of text.split('\n')) {
    try {
      const { userId, personId, faceId, isAdmin, isShared } = (JSON.parse(line) as PictureLine) ?? {};
      if (userId && personId && faceId) {
        choices.push({ userId, personId, faceId, isShared: isShared ?? !!isAdmin });
      }
    } catch {
      continue;
    }
  }
  return choices;
};

/** Faces chosen by those who can edit their photo, which everyone who has the person may see */
export const getSharedFaceIds = (choices: PictureChoice[]) =>
  new Set(choices.filter(({ isShared }) => isShared).map(({ faceId }) => faceId));

/** Who gets the shared picture: all but those who chose another for themselves afterwards */
export const planPictures = (targets: PictureTarget[], choices: PictureChoice[]) => {
  const shared = getSharedFaceIds(choices);
  const lastOwn = new Map<string, number>();
  const lastShared = new Map<string, number>();
  for (const [index, { userId, personId, isShared }] of choices.entries()) {
    if (isShared) {
      lastShared.set(personId, index);
    } else {
      lastOwn.set(`${userId}/${personId}`, index);
    }
  }
  return targets.filter(
    ({ ownerId, personGroupId, faceAssetId, isSeen }) =>
      (isSeen || shared.has(faceAssetId)) &&
      (lastOwn.get(`${ownerId}/${personGroupId}`) ?? -1) <= (lastShared.get(personGroupId) ?? -1),
  );
};
