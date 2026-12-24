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
    const choice = { userId: 'admin', personId: 'ana', faceId: 'face', isShared: true };
    expect(planPictures(targets, [choice])).toEqual(targets);
    expect(planPictures(targets, [{ ...choice, faceId: 'before' }])).toEqual([targets[0]]);
  });

  it('respects what someone chose for themselves until another one is shared', () => {
    const own = { userId: 'padre', personId: 'ana', faceId: 'other', isShared: false };
    const shared = { userId: 'tia', personId: 'ana', faceId: 'face', isShared: true };
    const targets = [target('padre', true), target('madre', true)];
    expect(planPictures(targets, [own])).toEqual([targets[1]]);
    expect(planPictures(targets, [shared, own])).toEqual([targets[1]]);
    expect(planPictures(targets, [own, shared])).toEqual(targets);
    expect(planPictures(targets, [own, { ...shared, personId: 'luis' }])).toEqual([targets[1]]);
  });
});

describe('parsePictureChoices', () => {
  it('skips lines that are not complete', () => {
    const choice = { userId: 'admin', personId: 'ana', faceId: 'face', isShared: true };
    expect(parsePictureChoices(`${JSON.stringify(choice)}\n{"userId":"x"}\nnull\n{"user`)).toEqual([choice]);
  });

  it('reads the choices written before editors could share theirs', () => {
    const choice = { userId: 'admin', personId: 'ana', faceId: 'face' };
    const lines = [
      { ...choice, isAdmin: true },
      { ...choice, isAdmin: false },
    ].map((line) => JSON.stringify(line));
    expect(parsePictureChoices(lines.join('\n'))).toEqual([
      { ...choice, isShared: true },
      { ...choice, isShared: false },
    ]);
  });
});
