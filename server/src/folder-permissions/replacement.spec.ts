import { describe, expect, it } from 'vitest';
import {
  FrameMatrix,
  createPathFinder,
  getBetterName,
  getDestination,
  getLikeness,
  getNewName,
  getUnnamed,
  hasSameFormat,
  invertMatrix,
  moveBox,
  parseReplacements,
} from 'src/folder-permissions/replacement.js';

const same: FrameMatrix = [
  [1, 0, 0],
  [0, 1, 0],
];
const mirrored: FrameMatrix = [
  [-1, 0, 1],
  [0, 1, 0],
];
/** The old photo was lying on its side: its left is the top of the new one */
const turned: FrameMatrix = [
  [0, -1, 1],
  [1, 0, 0],
];
const left = (shift: number): FrameMatrix => [
  [1, 0, -shift],
  [0, 1, 0],
];
const box = { x1: 100, y1: 200, x2: 300, y2: 400, imageWidth: 1000, imageHeight: 800 };
const frame = { width: 6000, height: 4000 };

describe('moveBox', () => {
  it('follows a new size', () => {
    expect(moveBox(box, same, frame)).toEqual({
      x1: 600,
      y1: 1000,
      x2: 1800,
      y2: 2000,
      imageWidth: 6000,
      imageHeight: 4000,
    });
  });

  it('follows a mirrored photo', () => {
    expect(moveBox(box, mirrored, frame)).toMatchObject({ x1: 4200, y1: 1000, x2: 5400, y2: 2000 });
  });

  it('follows a photo on its side', () => {
    expect(moveBox(box, turned, { width: 4000, height: 6000 })).toMatchObject({
      x1: 2000,
      y1: 600,
      x2: 3000,
      y2: 1800,
    });
  });

  it('cuts a face at the edge and leaves out one that is no longer in the photo', () => {
    expect(moveBox(box, left(0.15), frame)).toMatchObject({ x1: 0, x2: 900 });
    expect(moveBox(box, left(0.25), frame)).toBeNull();
    expect(moveBox(box, left(0.5), frame)).toBeNull();
  });

  it('comes back with the inverse', () => {
    const matrix: FrameMatrix = [
      [-0.02, -1.01, 1.02],
      [0.98, 0.03, 0.01],
    ];
    const there = moveBox(box, matrix, { width: 100_000, height: 100_000 })!;
    const back = moveBox(there, invertMatrix(matrix), { width: 1000, height: 800 })!;
    for (const side of ['x1', 'y1', 'x2', 'y2'] as const) {
      expect(Math.abs(back[side] - box[side])).toBeLessThan(15);
    }
  });
});

describe('getDestination', () => {
  const root = '/mnt/nas/Familia';
  it.each([
    ['Suárez/b.jpg', 'Suárez', 'Ballesteros/a.JPG', true, 'Suárez'],
    ['Suárez/b.jpg', 'Suárez/viajes', 'Suárez/viajes/a.JPG', true, 'Suárez/viajes'],
    ['Camera Scan/b.jpg', 'Suárez', 'Suárez/a.JPG', false, 'Suárez'],
    ['Camera Scan/b.jpg', undefined, 'Suárez/a.JPG', false, 'Suárez'],
  ])('takes %s for %s', (newPath, folder, oldPath, stays, expected) => {
    // A Mac may write accents as two characters
    const request = { newPath: newPath.normalize('NFD'), folder: folder?.normalize('NFD'), old: [] };
    const destination = getDestination(request, `${root}/${newPath}`, `${root}/${oldPath}`);
    expect(destination).toEqual({ stays, folder: `${root}/${expected}` });
  });
});

describe('createPathFinder', () => {
  const files = [
    '/mnt/nas/Familia/Viajes/Scan_1.JPG',
    '/mnt/nas/Familia/Más Viajes/Scan_1.JPG',
    '/mnt/nas/Personal/Viajes/Scan_1.JPG',
  ].map((path) => ({ path }));

  it('finds a photo by the end of its path, whatever the accents are made of', () => {
    const find = createPathFinder(files);
    expect(find('Más Viajes/Scan_1.JPG'.normalize('NFD'))).toEqual([files[1]]);
    expect(find('Familia/Viajes/Scan_1.JPG')).toEqual([files[0]]);
    expect(find('ajes/Scan_1.JPG')).toEqual([]);
  });

  it('returns every photo that it could be', () => {
    expect(createPathFinder(files)('Viajes/Scan_1.JPG')).toEqual([files[0], files[2]]);
  });
});

const picture = (x: number, y: number) => 100 + 80 * Math.sin(x / 5) * Math.cos(y / 7) + x;

describe('getLikeness', () => {
  const size = 32;
  const draw = (color: (x: number, y: number) => number) =>
    Uint8Array.from({ length: size * size }, (_, index) => color(index % size, Math.floor(index / size)));

  it('recognizes the photo with other colours, mirrored', () => {
    const before = draw(picture);
    const after = draw((x, y) => 20 + picture(size - 1 - x, y) / 2);
    expect(getLikeness(before, after, mirrored)).toBeGreaterThan(0.98);
    expect(getLikeness(before, after, same)).toBeLessThan(0.5);
  });

  it('says nothing about a photo of a single colour', () => {
    expect(
      getLikeness(
        draw(picture),
        draw(() => 7),
        same,
      ),
    ).toBe(0);
  });
});

describe('hasSameFormat', () => {
  it('only takes a file that can have the name of the other', () => {
    expect(hasSameFormat('a.JPG', 'b.jpeg')).toBe(true);
    expect(hasSameFormat('a.JPG', 'b.tif')).toBe(false);
    expect(hasSameFormat('a.arw', 'b.arw')).toBe(false);
  });
});

describe('getNewName', () => {
  it('takes the name of the better file, unless another file has it', () => {
    expect(getNewName('CAM_1.jpg', 'Scan_1.JPG', ['Scan_1.JPG', 'CAM_1.arw'])).toBe('CAM_1.jpg');
    expect(getNewName('CAM_1.jpg', 'Scan_1.JPG', ['Scan_1.JPG', 'cam_1.JPG'])).toBe('CAM_1 (2).jpg');
    expect(getNewName('CAM_1.jpg', 'Scan_1.JPG', ['Scan_1.JPG', 'CAM_1.jpg.xmp'])).toBe('CAM_1 (2).jpg');
  });

  it('does not count its own name', () => {
    expect(getNewName('scan_1.jpg', 'Scan_1.JPG', ['Scan_1.JPG', 'Scan_1.JPG.xmp'])).toBe('scan_1.jpg');
    expect(getNewName('Scan_1.JPG', 'Scan_1.JPG', ['Scan_1.JPG'])).toBe('Scan_1.JPG');
  });
});

const toCopy = (path: string) => ({ id: path, libraryId: 'l', path, sidecarPath: null, files: [] });
const replaced = (items: object[], undone = false) => ({ method: 'REPLACE', body: { items }, undone });
const renamed = (undone = false) => ({ method: 'RENAME', body: { renames: [{ id: 'a' }] }, undone });
const toReplaced = (id: string, extra = {}) => ({
  id,
  path: '/nas/Navidades/Scan_1.JPG',
  removed: ['/nas/Cena/Scan_9.JPG', '/nas/Camera Scan/CAM_1.jpg', '/nas/Camera Scan/CAM_1.mov'].map((path) =>
    toCopy(path),
  ),
  ...extra,
});

describe('getUnnamed', () => {
  it('knows the better file from the other copies', () => {
    expect(getBetterName(toReplaced('a'))).toBe('CAM_1.jpg');
  });

  it('finds the photos that kept the old name', () => {
    const changes = [
      replaced([toReplaced('a'), toReplaced('b')]),
      replaced([toReplaced('c', { fileName: 'Scan_1.JPG' })]),
    ];
    expect([...getUnnamed(changes)]).toEqual([
      ['a', 'CAM_1.jpg'],
      ['b', 'CAM_1.jpg'],
    ]);
    expect(
      getUnnamed([...changes, renamed()])
        .keys()
        .toArray(),
    ).toEqual(['b']);
    expect(
      getUnnamed([...changes, renamed(true)])
        .keys()
        .toArray(),
    ).toEqual(['a', 'b']);
    expect(getUnnamed([replaced([toReplaced('a')], true)]).size).toBe(0);
  });
});

describe('parseReplacements', () => {
  const item = { newPath: 'Camera Scan/a.jpg', old: [{ path: 'Viajes/b.jpg', matrix: same }] };

  it('takes a list of photos', () => {
    expect(parseReplacements({ items: [item] })).toEqual([item]);
  });

  it.each([
    [{}],
    [{ items: [] }],
    [{ items: [{ ...item, newPath: '../a.jpg' }] }],
    [{ items: [{ ...item, old: [] }] }],
    [{ items: [{ ...item, old: [{ path: 'b.jpg', matrix: [[1, 0, 0]] }] }] }],
    [
      {
        items: [
          {
            ...item,
            old: [
              {
                path: 'b.jpg',
                matrix: [
                  [0, 0, 0],
                  [0, 0, 0],
                ],
              },
            ],
          },
        ],
      },
    ],
    [{ items: [item, { ...item, newPath: 'c.jpg' }] }],
  ])('refuses %j', (body) => {
    expect(() => parseReplacements(body)).toThrow(TypeError);
  });
});
