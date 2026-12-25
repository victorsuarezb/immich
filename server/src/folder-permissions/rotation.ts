import { open, type FileHandle } from 'node:fs/promises';
import { ExifOrientation } from 'src/enum.js';

export const ROTATE_METHOD = 'ROTATE';

export type RotationAngle = 90 | 180 | 270;

/** Either turned clockwise or mirrored from left to right */
export type RotationBody = { angle?: RotationAngle; mirror?: true; assetIds: string[] };

export type RotationSkipReason = 'format' | 'edited' | 'own' | 'missing' | 'failed';

export class UnsupportedRotationError extends Error {}

export type Box = { x1: number; y1: number; x2: number; y2: number; imageWidth: number; imageHeight: number };

type ImageTags = Record<string, unknown>;

type Matrix = [a: number, b: number, c: number, d: number, x: number, y: number];

/** Every way of showing a photo: mirrored first, when it is, and then turned clockwise this many quarters */
const TURNS: Record<number, { mirrored: boolean; quarters: number }> = {
  [ExifOrientation.Horizontal]: { mirrored: false, quarters: 0 },
  [ExifOrientation.Rotate90CW]: { mirrored: false, quarters: 1 },
  [ExifOrientation.Rotate180]: { mirrored: false, quarters: 2 },
  [ExifOrientation.Rotate270CW]: { mirrored: false, quarters: 3 },
  [ExifOrientation.MirrorHorizontal]: { mirrored: true, quarters: 0 },
  [ExifOrientation.MirrorHorizontalRotate90CW]: { mirrored: true, quarters: 1 },
  [ExifOrientation.MirrorVertical]: { mirrored: true, quarters: 2 },
  [ExifOrientation.MirrorHorizontalRotate270CW]: { mirrored: true, quarters: 3 },
};

/** HEIF counts quarter turns anticlockwise */
const HEIF_ORIENTATIONS = [
  ExifOrientation.Horizontal,
  ExifOrientation.Rotate270CW,
  ExifOrientation.Rotate180,
  ExifOrientation.Rotate90CW,
];

const VISUAL_HANDLERS = new Set(['vide', 'auxv']);
const MAX_MOVIE_BOX = 512 * 1024 * 1024;

export const isRotationAngle = (value: unknown): value is RotationAngle => [90, 180, 270].includes(value as number);

const getTurn = (turn: unknown) => TURNS[Number(turn)] ?? TURNS[ExifOrientation.Horizontal];

const toOrientation = (mirrored: boolean, quarters: number): ExifOrientation => {
  const turned = ((quarters % 4) + 4) % 4;
  const found = Object.entries(TURNS).find(([, turn]) => turn.mirrored === mirrored && turn.quarters === turned);
  return Number(found![0]);
};

/** What one change does to the photo as it is shown, with the numbers of the EXIF orientation */
export const toTurn = ({ angle, mirror }: Pick<RotationBody, 'angle' | 'mirror'>): ExifOrientation =>
  mirror ? ExifOrientation.MirrorHorizontal : toOrientation(false, (angle ?? 0) / 90);

/** Quarters clockwise, after mirroring it if it has to */
export const getQuarters = (turn: ExifOrientation) => getTurn(turn).quarters;

export const isMirrored = (turn: ExifOrientation) => getTurn(turn).mirrored;

/** The orientation of a photo after turning it as it is shown */
export const rotateOrientation = (orientation: unknown, turn: ExifOrientation): ExifOrientation => {
  const [first, second] = [getTurn(orientation), getTurn(turn)];
  const quarters = second.mirrored ? second.quarters - first.quarters : second.quarters + first.quarters;
  return toOrientation(first.mirrored !== second.mirrored, quarters);
};

export const getOppositeTurn = (turn: ExifOrientation): ExifOrientation => {
  const { mirrored, quarters } = getTurn(turn);
  return toOrientation(mirrored, mirrored ? quarters : -quarters);
};

/**
What to do now to a photo so that it looks as if an earlier change had not been made, or had, and the later ones stay.
The order matters: a photo turned right and then mirrored has to turn right again to undo the first.
*/
export const getTurnBelow = (turn: ExifOrientation, later: ExifOrientation[]): ExifOrientation => {
  let above = ExifOrientation.Horizontal;
  for (const next of later) {
    above = rotateOrientation(above, next);
  }
  return rotateOrientation(rotateOrientation(getOppositeTurn(above), turn), above);
};

/** The tags to read before rotating a photo */
export const ROTATION_TAGS = [
  'File:FileType',
  'IFD0:Orientation',
  'IFD1:Orientation',
  'XMP-tiff:Orientation',
  'XMP-GPano:ProjectionType',
  'QuickTime:Rotation',
  'QuickTime:Mirroring',
];

const toArray = (value: unknown): unknown[] =>
  value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];

/** Which tags of a photo change, and how it is shown afterwards. The image itself is never compressed again */
export const planImageRotation = (tags: ImageTags, turn: ExifOrientation) => {
  if (tags['XMP-GPano:ProjectionType']) {
    throw new UnsupportedRotationError('Panoramas cannot be rotated');
  }
  switch (tags['File:FileType']) {
    case 'JPEG':
    case 'TIFF':
    case 'PNG': {
      const before = tags['IFD0:Orientation'] ?? tags['XMP-tiff:Orientation'];
      const orientation = rotateOrientation(before, turn);
      return {
        orientation,
        tags: {
          'IFD0:Orientation#': orientation,
          ...(tags['IFD1:Orientation'] !== undefined && { 'IFD1:Orientation#': orientation }),
          ...(tags['XMP-tiff:Orientation'] !== undefined && { 'XMP-tiff:Orientation#': orientation }),
        },
      };
    }
    case 'HEIC':
    case 'HEIF': {
      const turns = [...new Set(toArray(tags['QuickTime:Rotation']).map(Number))];
      const before = HEIF_ORIENTATIONS[turns[0]];
      if (turns.length !== 1 || !before || tags['QuickTime:Mirroring'] !== undefined) {
        throw new UnsupportedRotationError('This HEIC file does not say how it is rotated');
      }
      if (isMirrored(turn)) {
        throw new UnsupportedRotationError('HEIC files cannot be mirrored without loss');
      }
      const orientation = rotateOrientation(before, turn);
      return {
        orientation,
        tags: {
          'QuickTime:Rotation#': HEIF_ORIENTATIONS.indexOf(orientation),
          // Programs that follow the standard ignore it here, so it only changes when it said the same
          ...(Number(tags['IFD0:Orientation']) === before && { 'IFD0:Orientation#': orientation }),
          ...(Number(tags['XMP-tiff:Orientation']) === before && { 'XMP-tiff:Orientation#': orientation }),
        },
      };
    }
    default: {
      throw new UnsupportedRotationError(`${String(tags['File:FileType'])} files cannot be rotated without loss`);
    }
  }
};

/** Boxes are relative to the photo as it is shown, so they turn with it */
export const rotateBox = (box: Box, turn: ExifOrientation): Box => {
  const { mirrored, quarters } = getTurn(turn);
  let result = mirrored ? { ...box, x1: box.imageWidth - box.x2, x2: box.imageWidth - box.x1 } : box;
  for (let turned = 0; turned < quarters; turned++) {
    const { x1, y1, x2, y2, imageWidth, imageHeight } = result;
    result = {
      x1: imageHeight - y2,
      y1: x1,
      x2: imageHeight - y1,
      y2: x2,
      imageWidth: imageHeight,
      imageHeight: imageWidth,
    };
  }
  return result;
};

export const getOverlap = (a: Box, b: Box) => {
  const scale = ({ x1, y1, x2, y2, imageWidth, imageHeight }: Box) => ({
    x1: x1 / imageWidth,
    y1: y1 / imageHeight,
    x2: x2 / imageWidth,
    y2: y2 / imageHeight,
  });
  const [first, second] = [scale(a), scale(b)];
  const width = Math.max(0, Math.min(first.x2, second.x2) - Math.max(first.x1, second.x1));
  const height = Math.max(0, Math.min(first.y2, second.y2) - Math.max(first.y1, second.y1));
  const shared = width * height;
  const area = ({ x1, y1, x2, y2 }: typeof first) => (x2 - x1) * (y2 - y1);
  return shared === 0 ? 0 : shared / (area(first) + area(second) - shared);
};

type MovieBox = { type: string; start: number; content: number; end: number };

const listBoxes = (data: Buffer, start: number, end: number): MovieBox[] => {
  const boxes: MovieBox[] = [];
  let position = start;
  while (position + 8 <= end) {
    let size = data.readUInt32BE(position);
    let header = 8;
    if (size === 1 && position + 16 <= end) {
      size = Number(data.readBigUInt64BE(position + 8));
      header = 16;
    } else if (size === 0) {
      size = end - position;
    }
    if (size < header || position + size > end) {
      break;
    }
    boxes.push({
      type: data.toString('latin1', position + 4, position + 8),
      start: position,
      content: position + header,
      end: position + size,
    });
    position += size;
  }
  return boxes;
};

const findMovie = async (file: FileHandle) => {
  const { size: fileSize } = await file.stat();
  const header = Buffer.alloc(16);
  let position = 0;
  let isFirst = true;
  while (position + 8 <= fileSize) {
    const { bytesRead } = await file.read(header, 0, 16, position);
    const type = header.toString('latin1', 4, 8);
    if (bytesRead < 8 || (isFirst && !['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(type))) {
      return;
    }
    isFirst = false;
    let size = header.readUInt32BE(0);
    let length = 8;
    if (size === 1) {
      size = Number(header.readBigUInt64BE(8));
      length = 16;
    } else if (size === 0) {
      size = fileSize - position;
    }
    if (size < length || position + size > fileSize) {
      return;
    }
    if (type === 'moov') {
      if (size > MAX_MOVIE_BOX) {
        return;
      }
      const data = Buffer.alloc(size - length);
      await file.read(data, 0, data.length, position + length);
      return { data, offset: position + length };
    }
    position += size;
  }
};

type TrackMatrix = { position: number; matrix: Matrix; width: number; height: number };

const findTrackMatrices = (movie: Buffer): TrackMatrix[] => {
  const matrices: TrackMatrix[] = [];
  for (const track of listBoxes(movie, 0, movie.length)) {
    if (track.type !== 'trak') {
      continue;
    }
    const boxes = listBoxes(movie, track.content, track.end);
    const header = boxes.find(({ type }) => type === 'tkhd');
    const media = boxes.find(({ type }) => type === 'mdia');
    const handler = media && listBoxes(movie, media.content, media.end).find(({ type }) => type === 'hdlr');
    if (!header || !handler || handler.content + 12 > handler.end) {
      continue;
    }
    if (!VISUAL_HANDLERS.has(movie.toString('latin1', handler.content + 8, handler.content + 12))) {
      continue;
    }
    const position = header.content + (movie[header.content] === 1 ? 52 : 40);
    if (position + 44 > header.end) {
      continue;
    }
    const fixed = (index: number) => movie.readInt32BE(position + index * 4) / 0x1_00_00;
    const [width, height] = [fixed(9), fixed(10)];
    if (width <= 0 || height <= 0) {
      continue;
    }
    matrices.push({ position, width, height, matrix: [fixed(0), fixed(1), fixed(3), fixed(4), fixed(6), fixed(7)] });
  }
  return matrices;
};

const rotateMatrix = ({ matrix, width, height }: TrackMatrix, turn: ExifOrientation): Matrix => {
  let [a, b, c, d] = matrix;
  for (let turned = 0; turned < getTurn(turn).quarters; turned++) {
    [a, b, c, d] = [-b, a, -d, c];
  }
  // The picture has to start at the corner again
  const x = -Math.min(0, a * width, c * height, a * width + c * height);
  const y = -Math.min(0, b * width, d * height, b * width + d * height);
  return [a, b, c, d, x, y];
};

const getMatrixOrientation = ([a, b, c, d]: Matrix) => {
  if (a * d <= b * c) {
    return;
  }
  const quarter = ((Math.round(Math.atan2(b, a) / (Math.PI / 2)) % 4) + 4) % 4;
  return [
    ExifOrientation.Horizontal,
    ExifOrientation.Rotate90CW,
    ExifOrientation.Rotate180,
    ExifOrientation.Rotate270CW,
  ][quarter];
};

/**
MP4, MOV and similar videos say how to show each track in 36 bytes that always take the same room, so they change in
place: the rest of the file stays as it was, whatever its size.
*/
export const rotateVideoFile = async (path: string, turn: ExifOrientation, options: { dryRun?: boolean } = {}) => {
  if (isMirrored(turn)) {
    throw new UnsupportedRotationError('Not every program shows a mirrored video as such');
  }
  const file = await open(path, options.dryRun ? 'r' : 'r+');
  try {
    const movie = await findMovie(file);
    const tracks = movie ? findTrackMatrices(movie.data) : [];
    if (!movie || tracks.length === 0) {
      throw new UnsupportedRotationError('This kind of video cannot be rotated without compressing it again');
    }
    const rotated = tracks.map((track) => ({ track, matrix: rotateMatrix(track, turn) }));
    if (!options.dryRun) {
      for (const { track, matrix } of rotated) {
        const data = Buffer.from(movie.data.subarray(track.position, track.position + 36));
        for (const [index, value] of matrix.entries()) {
          data.writeInt32BE(Math.round(value * 0x1_00_00), [0, 4, 12, 16, 24, 28][index]);
        }
        await file.write(data, 0, data.length, movie.offset + track.position);
      }
      await file.sync();
    }
    return { orientation: getMatrixOrientation(rotated[0].matrix) };
  } finally {
    await file.close();
  }
};
