/** A featured photo that someone chose by hand. Immich does not tell them apart from those it sets on its own */
export type PictureChoice = { userId: string; personId: string; faceId: string; isAdmin: boolean };

export type PictureTarget = {
  ownerId: string;
  personGroupId: string;
  faceAssetId: string;
  source: string;
  thumbnailPath: string;
  isSeen: boolean;
};

export const parsePictureChoices = (text: string): PictureChoice[] =>
  text.split('\n').flatMap((line) => {
    try {
      const choice = JSON.parse(line) as PictureChoice | null;
      return choice?.userId && choice.personId && choice.faceId ? [choice] : [];
    } catch {
      return [];
    }
  });

/** Faces chosen by the administrator, which everyone who has the person may see */
export const getSharedFaceIds = (choices: PictureChoice[]) =>
  new Set(choices.filter(({ isAdmin }) => isAdmin).map(({ faceId }) => faceId));

/** Who gets the picture that the administrator has: nobody who chose their own loses it */
export const planPictures = (targets: PictureTarget[], choices: PictureChoice[]) => {
  const shared = getSharedFaceIds(choices);
  const own = new Set(choices.filter(({ isAdmin }) => !isAdmin).map(({ userId, personId }) => `${userId}/${personId}`));
  return targets.filter(
    ({ ownerId, personGroupId, faceAssetId, isSeen }) =>
      (isSeen || shared.has(faceAssetId)) && !own.has(`${ownerId}/${personGroupId}`),
  );
};
