import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashImageContent } from 'src/folder-permissions/image-content.js';
import {
  RepeatCopy,
  RepeatFace,
  RepeatFile,
  canBeSamePhoto,
  findContentCandidates,
  getConflicts,
  getNameDate,
  getRepeatKind,
  groupRepeats,
  isDismissed,
  isExpiredTrash,
  isForwardedName,
  isSamePicture,
  isTemporaryFolder,
  parseBatch,
  parseChoices,
  planFaces,
  planFields,
  planNameDate,
  suggestCopy,
  toPicture,
  toTrashName,
} from 'src/folder-permissions/repeats.js';

const file = (id: string, dto: Partial<RepeatFile> = {}): RepeatFile => ({
  id,
  type: 'IMAGE',
  path: `/mnt/nas/${id}.jpg`,
  width: 4000,
  height: 3000,
  duration: null,
  thumbhash: null,
  ...dto,
});

const copy = (id: string, dto: Partial<RepeatCopy> = {}): RepeatCopy => ({
  id,
  ownerId: 'owner',
  path: `/mnt/nas/${id}.jpg`,
  type: 'IMAGE',
  width: 4000,
  height: 3000,
  size: 1000,
  hasFileDate: true,
  dateTimeOriginal: '2016-12-29T20:00:00.000Z',
  timeZone: null,
  latitude: null,
  longitude: null,
  place: null,
  description: '',
  rating: null,
  camera: null,
  tags: [],
  people: [],
  hasRaw: false,
  hasMotion: false,
  isForwarded: false,
  viewers: 1,
  ...dto,
});

const face = (id: string, name: string, box: [number, number, number, number], scale = 1): RepeatFace => ({
  id,
  assetId: 'asset',
  personGroupId: name ? `group-${name}` : null,
  name,
  x1: box[0] * scale,
  y1: box[1] * scale,
  x2: box[2] * scale,
  y2: box[3] * scale,
  imageWidth: 100 * scale,
  imageHeight: 100 * scale,
});

const segment = (marker: number, data: string) => {
  const body = Buffer.from(data);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, body]);
};

const paint = (width: number, height: number, personX: number, noise = 0) => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const person = Math.exp(-(((x / width - personX) / 0.06) ** 2) - ((y / height - 0.5) / 0.15) ** 2);
      const value = 60 + (60 * x) / width + 110 * person + (((x * 7 + y * 13) % 5) - 2) * noise;
      data.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  return toPicture({ data, width, height });
};

const jpg = (metadata: Buffer[], pixels: string) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...metadata,
    segment(0xdb, 'tables'),
    segment(0xda, 'scan'),
    Buffer.from(pixels),
    Buffer.from([0xff, 0xd9]),
  ]);

describe('repeated photos', () => {
  it.each([
    ['20161229-WA0002.jpg', true],
    ['IMG-20161229-WA0002.jpg', true],
    ['WhatsApp Image 2020-01-01 at 10.00.00.jpeg', true],
    ['PHOTO-2020-01-01-10-00-00.jpg', true],
    ['IMG_0002.jpg', false],
    ['SWA0002.jpg', false],
  ])('knows whether %s was forwarded', (name, expected) => {
    expect(isForwardedName(`/mnt/nas/Familia/${name}`)).toBe(expected);
  });

  it('only reads the files that can have the same content', () => {
    const files = [
      file('a', { thumbhash: 'x' }),
      file('b', { thumbhash: 'x' }),
      file('c', { thumbhash: 'x', width: 100 }),
      file('d', { path: '/mnt/nas/1/IMG.jpg' }),
      file('e', { path: '/mnt/nas/2/img.JPG' }),
      file('f'),
    ];
    expect(findContentCandidates(files).map(({ id }) => id)).toEqual(['a', 'b', 'd', 'e']);
  });

  it('does not take a cut photo or another video for the same one', () => {
    expect(canBeSamePhoto(file('a'), file('b', { width: 1600, height: 1200 }))).toBe(true);
    expect(canBeSamePhoto(file('a'), file('b', { width: 1600, height: 900 }))).toBe(false);
    expect(canBeSamePhoto(file('a'), file('b', { width: null }))).toBe(false);
    const video = file('a', { type: 'VIDEO', duration: 10_000 });
    expect(canBeSamePhoto(video, { ...video, id: 'b', duration: 10_400 })).toBe(true);
    expect(canBeSamePhoto(video, { ...video, id: 'b', duration: 14_000 })).toBe(false);
  });

  describe('isSamePicture', () => {
    it('recognises a smaller and compressed copy', () => {
      expect(isSamePicture(paint(256, 192, 0.5), paint(160, 120, 0.5, 3))).toBe(true);
    });

    it('tells the photos of a burst apart', () => {
      expect(isSamePicture(paint(256, 192, 0.5), paint(256, 192, 0.55))).toBe(false);
    });
  });

  it('puts together identical, smaller and similar copies', () => {
    const files = [
      file('a'),
      file('b'),
      file('c', { width: 1600, height: 1200 }),
      file('d'),
      file('e'),
      file('f'),
      file('g'),
      file('h'),
    ];
    const hashes = new Map([
      ['a', '1'],
      ['b', '1'],
      ['d', '2'],
      ['e', '2'],
    ]);
    const groups = groupRepeats(files, hashes, [
      ['b', 'c'],
      ['f', 'g'],
    ]);
    expect(groups).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
      ['f', 'g'],
    ]);
    const kinds = groups.map((ids) =>
      getRepeatKind(
        files.filter(({ id }) => ids.includes(id)),
        hashes,
      ),
    );
    expect(kinds).toEqual(['smaller', 'identical', 'similar']);
  });

  it('leaves to review the forwarded photos of the same size, which can be a burst', () => {
    const burst = [
      file('a', { path: '/mnt/nas/IMG-20200101-WA0001.jpg' }),
      file('b', { path: '/mnt/nas/IMG-20200101-WA0002.jpg' }),
    ];
    expect(getRepeatKind(burst, new Map())).toBe('similar');
    expect(getRepeatKind([...burst, file('c', { width: 8000, height: 6000 })], new Map())).toBe('similar');
    expect(getRepeatKind([burst[0], file('c')], new Map())).toBe('smaller');
  });

  it.each([
    ['0 Volcados DVD/DVD 32/25aniversario', true],
    ['0_A_ORGANIZAR/Noa/06.09.10', true],
    ['Familia Suárez Ballesteros/00 Noa/maria1', false],
    ['2004 11 10 25aniversario papás', false],
  ])('knows whether the photos in %s are still to be sorted', (folder, expected) => {
    expect(isTemporaryFolder(`/mnt/nas/Familia/${folder}/IMG_1.jpg`)).toBe(expected);
  });

  it('hides a dismissed group until another copy appears', () => {
    expect(isDismissed(['a', 'b'], [['a', 'b', 'c']])).toBe(true);
    expect(isDismissed(['a', 'b', 'd'], [['a', 'b', 'c']])).toBe(false);
  });

  describe('suggestCopy', () => {
    it('prefers the original to the one resent by WhatsApp, even in a folder fewer people see', () => {
      const original = copy('IMG_1', { size: 5_000_000, viewers: 1 });
      const forwarded = copy('IMG-20161229-WA0002', {
        width: 1600,
        height: 1200,
        size: 200_000,
        hasFileDate: false,
        isForwarded: true,
        viewers: 9,
      });
      expect(suggestCopy([forwarded, original], 'smaller')).toEqual({
        id: 'IMG_1',
        reasons: ['resolution', 'original', 'date', 'size'],
      });
    });

    it('prefers the identical copy with more data', () => {
      expect(suggestCopy([copy('a', { viewers: 5 }), copy('b', { people: ['Ana'] })], 'identical')).toEqual({
        id: 'b',
        reasons: ['data'],
      });
    });

    it('prefers the definitive folder to the unsorted one, even if fewer people see it', () => {
      const unsorted = copy('a', { path: '/mnt/nas/0 Volcados DVD/a.jpg', people: ['Ana'], viewers: 9 });
      const definitive = copy('b', { path: '/mnt/nas/2004 11 10 Boda/a.jpg' });
      expect(suggestCopy([unsorted, definitive], 'identical')).toEqual({ id: 'b', reasons: ['folder'] });
    });

    it('prefers the name with the date when no copy has another one, even if it looks forwarded', () => {
      const undated = { hasFileDate: false };
      const named = copy('a', { ...undated, path: '/mnt/nas/0_A_ORGANIZAR/20120812-WA0004.jpg', isForwarded: true });
      const other = copy('b', { ...undated, path: '/mnt/nas/00 Noa/[468337].jpg' });
      expect(suggestCopy([named, other], 'identical')).toEqual({ id: 'a', reasons: ['name'] });
      const dated = [
        { ...named, hasFileDate: true },
        { ...other, hasFileDate: true },
      ];
      expect(suggestCopy(dated, 'identical')).toEqual({ id: 'b', reasons: ['folder'] });
    });

    it('gives no reason when nothing tells the copies apart', () => {
      expect(suggestCopy([copy('b'), copy('a')], 'identical')).toEqual({ id: 'a', reasons: [] });
    });
  });

  it.each([
    ['20120812-WA0004.jpg', '2012-08-12T12:00:00.000Z'],
    ['IMG-20120812-WA0004.jpg', '2012-08-12T12:00:00.000Z'],
    ['20120812_153000.jpg', '2012-08-12T15:30:00.000Z'],
    ['PXL_20120812_153000123.jpg', '2012-08-12T15:30:00.000Z'],
    ['20120812153000.jpg', '2012-08-12T15:30:00.000Z'],
    ['2012-08-12.jpg', '2012-08-12T12:00:00.000Z'],
    ['2012-08-12 15.30.00.jpg', '2012-08-12T15:30:00.000Z'],
    ['WhatsApp Image 2012-08-12 at 15.30.00.jpeg', '2012-08-12T15:30:00.000Z'],
    ['20120812_993000.jpg', '2012-08-12T12:00:00.000Z'],
    ['[468337].jpg', null],
    ['IMG_0002.jpg', null],
    ['20120231.jpg', null],
    ['20991231.jpg', null],
    ['120120812.jpg', null],
  ])('reads the date in the name %s', (name, expected) => {
    expect(getNameDate(`/mnt/nas/2016 12 29 Navidades/${name}`, new Date('2026-12-23'))).toBe(expected);
  });

  it('keeps the date of a removed name only when no copy has a real one', () => {
    const keep = copy('[468337]', { hasFileDate: false, dateTimeOriginal: '2020-04-05T10:00:00.000Z' });
    const named = { ...keep, path: '/mnt/nas/20120812-WA0004.jpg' };
    expect(planNameDate(keep, [named])).toBe('2012-08-12T12:00:00.000Z');
    expect(planNameDate({ ...keep, hasFileDate: true }, [named])).toBeNull();
    expect(planNameDate(keep, [{ ...named, hasFileDate: true }])).toBeNull();
    expect(planNameDate({ ...keep, path: '/mnt/nas/20120810.jpg' }, [named])).toBeNull();
    expect(planNameDate({ ...keep, dateTimeOriginal: '2012-08-12T18:20:00.000Z' }, [named])).toBeNull();
  });

  describe('data of the copies', () => {
    const noDate = { hasFileDate: false, dateTimeOriginal: '2020-01-01T00:00:00.000Z' };

    it('does not count the date of the file as a different date', () => {
      expect(getConflicts([copy('a'), copy('b', noDate)])).toEqual([]);
      expect(getConflicts([copy('a'), copy('b', { dateTimeOriginal: '2015-01-01T00:00:00.000Z' })])).toEqual([
        'dateTimeOriginal',
      ]);
    });

    it('fills what the kept photo lacks and leaves the rest', () => {
      const keep = copy('a', { ...noDate, description: 'Cena' });
      const removed = [copy('b', { description: 'Otra', rating: 4 }), copy('c', { latitude: 1, longitude: 2 })];
      expect(planFields(keep, removed, {})).toEqual({ dateTimeOriginal: 'b', location: 'c', rating: 'b' });
    });

    it('follows the choice of the administrator', () => {
      const keep = copy('a', { description: 'Cena' });
      const removed = [copy('b', { description: 'Otra' })];
      expect(planFields(keep, removed, { description: 'b' })).toEqual({ description: 'b' });
      expect(planFields(keep, removed, { description: 'a' })).toEqual({});
    });
  });

  describe('planFaces', () => {
    it('names the same face, copies the missing one and respects the names already there', () => {
      const kept = [face('k1', '', [10, 10, 30, 30], 4), face('k2', 'Luis', [60, 10, 80, 30], 4)];
      const removed = [
        face('r1', 'Ana', [11, 10, 31, 30]),
        face('r2', 'Pedro', [60, 10, 80, 30]),
        face('r3', 'Carmen', [40, 60, 50, 70]),
        face('r4', '', [0, 90, 5, 95]),
      ];
      const plan = planFaces(kept, removed);
      expect(plan.assign).toEqual([{ faceId: 'k1', previous: null, personGroupId: 'group-Ana' }]);
      expect(plan.copy.map(({ id }) => id)).toEqual(['r3']);
    });

    it('does not repeat a person who is already in the kept photo', () => {
      const plan = planFaces([face('k', 'Ana', [0, 0, 10, 10])], [face('r', 'Ana', [50, 50, 60, 60])]);
      expect(plan).toEqual({ assign: [], copy: [] });
    });

    it('does not repeat a person who was created twice, but keeps two with the same name', () => {
      const other = { personGroupId: 'other' };
      const kept = [face('k', 'José', [0, 0, 20, 20])];
      const removed = [{ ...face('r', 'José', [8, 8, 28, 28]), ...other }];
      expect(planFaces(kept, removed)).toEqual({ assign: [], copy: [] });
      const father = { ...face('f', 'José', [50, 50, 60, 60]), ...other };
      expect(planFaces(kept, [father]).copy).toEqual([father]);
    });
  });

  it.each([
    [{}],
    [{ choices: [] }],
    [{ choices: [{ keepId: 'a', removeIds: [] }] }],
    [{ choices: [{ keepId: 'a', removeIds: ['a'] }] }],
    [{ choices: [{ keepId: 'a', removeIds: ['b'], folderOf: 'c' }] }],
    [
      {
        choices: [
          { keepId: 'a', removeIds: ['b'] },
          { keepId: 'b', removeIds: ['c'] },
        ],
      },
    ],
  ])('rejects %j', (body) => {
    expect(() => parseChoices(body)).toThrow(TypeError);
  });

  it('reads the name of the batch', () => {
    expect(parseBatch({ batch: 'mj2k-81' })).toBe('mj2k-81');
    expect(parseBatch({})).toBeUndefined();
    expect(() => parseBatch({ batch: '../x' })).toThrow(TypeError);
  });

  it('empties the trash after 30 days and ignores other folders', () => {
    const name = toTrashName('2026-12-23T09:34:00.123Z');
    expect(isExpiredTrash(name, new Date('2027-01-22T09:00:00.000Z'))).toBe(false);
    expect(isExpiredTrash(name, new Date('2027-01-22T10:00:00.000Z'))).toBe(true);
    expect(isExpiredTrash('metadata-sidecars', new Date('2030-01-01T00:00:00.000Z'))).toBe(false);
  });

  describe('hashImageContent', () => {
    let folder: string;
    const hash = async (name: string, data: Buffer) => {
      await writeFile(join(folder, name), data);
      return hashImageContent(join(folder, name));
    };

    beforeEach(async () => {
      folder = await mkdtemp(join(tmpdir(), 'repeats-'));
    });

    afterEach(() => rm(folder, { recursive: true, force: true }));

    it('ignores the data written inside a JPG, but not its picture', async () => {
      const plain = await hash('a.jpg', jpg([], 'pixels'));
      const written = await hash('b.jpg', jpg([segment(0xe1, 'xmp'), segment(0xfe, 'comment')], 'pixels'));
      const other = await hash('c.jpg', jpg([], 'pixelz'));
      expect(written).toBe(plain);
      expect(other).not.toBe(plain);
    });

    it('compares other files whole and refuses a broken JPG', async () => {
      await expect(hash('a.png', Buffer.from('png 1'))).resolves.not.toBe(await hash('b.png', Buffer.from('png 2')));
      await expect(hash('c.jpg', Buffer.from([0xff, 0xd8, 0x00]))).rejects.toThrow('Not a valid JPG');
    });
  });
});
