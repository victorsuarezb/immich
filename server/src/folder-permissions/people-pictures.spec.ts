import { describe, expect, it } from 'vitest';
import { parsePictureChoices, planPictures } from 'src/folder-permissions/people-pictures.js';

const target = (ownerId: string, isSeen: boolean) => ({
  ownerId,
  personGroupId: 'ana',
  faceAssetId: 'face',
  source: '/thumbs/admin/ana.webp',
  thumbnailPath: '',
  isSeen,
});

describe('planPictures', () => {
  it('shares a picture with those who see its photo, and with everyone if it was chosen by hand', () => {
    const targets = [target('padre', true), target('amiga', false)];
    expect(planPictures(targets, [])).toEqual([targets[0]]);
    const choice = { userId: 'admin', personId: 'ana', faceId: 'face', isAdmin: true };
    expect(planPictures(targets, [choice])).toEqual(targets);
    expect(planPictures(targets, [{ ...choice, faceId: 'before' }])).toEqual([targets[0]]);
  });

  it('respects the choices of others', () => {
    const choice = { userId: 'padre', personId: 'ana', faceId: 'other', isAdmin: false };
    expect(planPictures([target('padre', true), target('madre', true)], [choice])).toEqual([target('madre', true)]);
  });
});

describe('parsePictureChoices', () => {
  it('skips lines that are not complete', () => {
    const choice = { userId: 'admin', personId: 'ana', faceId: 'face', isAdmin: true };
    expect(parsePictureChoices(`${JSON.stringify(choice)}\n{"userId":"x"}\nnull\n{"user`)).toEqual([choice]);
  });
});
