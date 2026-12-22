import { DateTime } from 'luxon';
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { ExifOrientation } from 'src/enum.js';
import { mimeTypes } from 'src/utils/mime-types.js';

export enum MetadataTarget {
  Full = 'full',
  Heif = 'heif',
  Xmp = 'xmp',
  Video = 'video',
  Sidecar = 'sidecar',
}

export const METADATA_FIELDS = ['description', 'date', 'gps', 'rating', 'keywords', 'faces'] as const;
export type MetadataField = (typeof METADATA_FIELDS)[number];
export type FieldHashes = Partial<Record<MetadataField, string>>;

export type FileFace = {
  name: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  imageWidth: number;
  imageHeight: number;
};

export type FileMetadataAsset = {
  id: string;
  originalPath: string;
  sidecarPath: string | null;
  description: string | null;
  dateTimeOriginal: Date | string | null;
  timeZone: string | null;
  lockedProperties: string[] | null;
  latitude: number | null;
  longitude: number | null;
  rating: number | null;
  orientation: string | null;
  width: number | null;
  height: number | null;
  tags: string[];
  faces: FileFace[];
};

export type FileDate = { local: string; offset: string | null };
export type FileRegion = { name: string; x: number; y: number; w: number; h: number; type?: string };
export type ForeignData = { words: string[]; regions: FileRegion[]; width: number; height: number };
export type FileBaseline = { hashes: FieldHashes; foreign?: ForeignData };

export type FieldValues = {
  description: string | null;
  date: FileDate | null;
  gps: { latitude: number; longitude: number } | null;
  rating: number | null;
  keywords: { tags: string[]; people: string[] } | null;
  faces: { width: number; height: number; regions: FileRegion[] } | null;
};

export type FilePlan = {
  fields: MetadataField[];
  tags: Record<string, unknown>;
  hashes: FieldHashes;
};

const FULL_EXTENSIONS = new Set(['.jpg', '.jpeg', '.jpe', '.tif', '.tiff']);
const HEIF_EXTENSIONS = new Set(['.heic', '.heif', '.hif']);
const XMP_EXTENSIONS = new Set(['.png']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov']);
const NONE = 'none';
const PEOPLE_TAG_PARENTS = new Set(['people', 'personas']);

export const getMetadataTarget = (path: string): MetadataTarget | null => {
  const extension = extname(path).toLowerCase();
  if (FULL_EXTENSIONS.has(extension)) {
    return MetadataTarget.Full;
  }
  if (HEIF_EXTENSIONS.has(extension)) {
    return MetadataTarget.Heif;
  }
  if (XMP_EXTENSIONS.has(extension)) {
    return MetadataTarget.Xmp;
  }
  if (VIDEO_EXTENSIONS.has(extension)) {
    return MetadataTarget.Video;
  }
  if (mimeTypes.isRaw(path) || mimeTypes.isVideo(path)) {
    return MetadataTarget.Sidecar;
  }
  return null;
};

export const isEmbedded = (target: MetadataTarget) => target !== MetadataTarget.Sidecar;

export const getImmichSidecar = (asset: Pick<FileMetadataAsset, 'originalPath' | 'sidecarPath'>) =>
  asset.sidecarPath === `${asset.originalPath}.xmp` ? asset.sidecarPath : null;

export const getWritePath = (asset: Pick<FileMetadataAsset, 'originalPath' | 'sidecarPath'>, target: MetadataTarget) =>
  target === MetadataTarget.Sidecar ? (asset.sidecarPath ?? `${asset.originalPath}.xmp`) : asset.originalPath;

const round = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 1_000_000) / 1_000_000;

const unique = (values: string[]) => [...new Set(values.map((value) => value.trim()).filter(Boolean))];

const toDate = (asset: FileMetadataAsset): FileDate | null => {
  if (!asset.dateTimeOriginal) {
    return null;
  }
  const utc =
    asset.dateTimeOriginal instanceof Date
      ? DateTime.fromJSDate(asset.dateTimeOriginal, { zone: 'UTC' })
      : DateTime.fromISO(asset.dateTimeOriginal, { zone: 'UTC' });
  if (!utc.isValid) {
    return null;
  }
  const zoned = asset.timeZone ? utc.setZone(asset.timeZone) : null;
  if (zoned?.isValid) {
    return { local: zoned.toFormat('yyyy:MM:dd HH:mm:ss'), offset: zoned.toFormat('ZZ') };
  }
  return { local: utc.toFormat('yyyy:MM:dd HH:mm:ss'), offset: null };
};

const isSideways = (orientation: number) => orientation >= ExifOrientation.MirrorHorizontalRotate270CW;

export const toStoredRegion = (center: { x: number; y: number; w: number; h: number }, orientation: number) => {
  const { x, y } = center;
  const sideways = isSideways(orientation);
  const size = sideways ? { w: center.h, h: center.w } : { w: center.w, h: center.h };
  switch (orientation) {
    case ExifOrientation.MirrorHorizontal: {
      return { x: 1 - x, y, ...size };
    }
    case ExifOrientation.Rotate180: {
      return { x: 1 - x, y: 1 - y, ...size };
    }
    case ExifOrientation.MirrorVertical: {
      return { x, y: 1 - y, ...size };
    }
    case ExifOrientation.MirrorHorizontalRotate270CW: {
      return { x: y, y: x, ...size };
    }
    case ExifOrientation.Rotate90CW: {
      return { x: y, y: 1 - x, ...size };
    }
    case ExifOrientation.MirrorHorizontalRotate90CW: {
      return { x: 1 - y, y: 1 - x, ...size };
    }
    case ExifOrientation.Rotate270CW: {
      return { x: 1 - y, y: x, ...size };
    }
    default: {
      return { x, y, ...size };
    }
  }
};

const toFaces = (asset: FileMetadataAsset): FieldValues['faces'] => {
  const faces = asset.faces.filter((face) => face.name.trim() && face.imageWidth > 0 && face.imageHeight > 0);
  if (faces.length === 0) {
    return null;
  }
  const orientation = Number(asset.orientation) || ExifOrientation.Horizontal;
  const sideways = isSideways(orientation);
  const [first] = faces;
  const width = asset.width ?? (sideways ? first.imageHeight : first.imageWidth);
  const height = asset.height ?? (sideways ? first.imageWidth : first.imageHeight);
  const regions = faces
    .map((face) => {
      const stored = toStoredRegion(
        {
          x: (face.x1 + face.x2) / 2 / face.imageWidth,
          y: (face.y1 + face.y2) / 2 / face.imageHeight,
          w: (face.x2 - face.x1) / face.imageWidth,
          h: (face.y2 - face.y1) / face.imageHeight,
        },
        orientation,
      );
      return { name: face.name.trim(), x: round(stored.x), y: round(stored.y), w: round(stored.w), h: round(stored.h) };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.x - b.x || a.y - b.y);
  return { width, height, regions };
};

export const getFieldValues = (asset: FileMetadataAsset, options: { manageDate?: boolean } = {}): FieldValues => {
  const locked = new Set(asset.lockedProperties);
  const manageDate = options.manageDate || locked.has('dateTimeOriginal') || locked.has('timeZone');
  const description = asset.description?.trim() ? asset.description : null;
  const hasGps =
    asset.latitude !== null &&
    asset.longitude !== null &&
    Number.isFinite(asset.latitude) &&
    Number.isFinite(asset.longitude) &&
    !(asset.latitude === 0 && asset.longitude === 0);
  const rating = asset.rating !== null && asset.rating >= 1 && asset.rating <= 5 ? Math.round(asset.rating) : null;
  const tags = unique(asset.tags).toSorted();
  const people = unique(asset.faces.map((face) => face.name)).toSorted();
  return {
    description,
    date: manageDate ? toDate(asset) : null,
    gps: hasGps ? { latitude: asset.latitude!, longitude: asset.longitude! } : null,
    rating,
    keywords: tags.length > 0 || people.length > 0 ? { tags, people } : null,
    faces: toFaces(asset),
  };
};

const hash = (value: unknown) =>
  value === null ? NONE : createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 12);

export const getFieldHashes = (values: FieldValues): Required<FieldHashes> => ({
  description: hash(values.description),
  date: hash(values.date),
  gps: hash(values.gps),
  rating: hash(values.rating),
  keywords: hash(values.keywords),
  faces: hash(values.faces),
});

const wasWritten = (previous: FieldHashes | undefined, field: MetadataField) =>
  previous?.[field] !== undefined && previous[field] !== NONE;

export const isUntouched = (
  asset: Pick<FileMetadataAsset, 'sidecarPath' | 'lockedProperties' | 'faces'>,
  previous: FieldHashes | undefined,
) =>
  !previous &&
  asset.sidecarPath === null &&
  !asset.lockedProperties?.length &&
  asset.faces.every(({ name }) => !name.trim());

const toList = (value: unknown): string[] =>
  value === undefined || value === null ? [] : (Array.isArray(value) ? value : [value]).map(String);

const getFileTags = (tags: Record<string, unknown>) => {
  if (tags.TagsList) {
    return toList(tags.TagsList);
  }
  if (tags.HierarchicalSubject) {
    return toList(tags.HierarchicalSubject).map((tag) =>
      tag
        .split('|')
        .map((part) => part.replaceAll('/', '|'))
        .join('/'),
    );
  }
  return toList(tags.Keywords);
};

type RawArea = { X?: unknown; Y?: unknown; W?: unknown; H?: unknown; Unit?: string };
type RawRegions = {
  AppliedToDimensions?: { W?: unknown; H?: unknown };
  RegionList?: { Area?: RawArea; Name?: unknown; Type?: string }[];
};
type RawMicrosoftRegions = { Regions?: { PersonDisplayName?: unknown; Rectangle?: string }[] };

const getFileRegions = (tags: Record<string, unknown>) => {
  const info = (tags.RegionInfo ?? {}) as RawRegions;
  const width = Number(info.AppliedToDimensions?.W) || 0;
  const height = Number(info.AppliedToDimensions?.H) || 0;
  const regions: FileRegion[] = toArray(info.RegionList).map(({ Area, Name, Type }) => {
    const isPixel = Area?.Unit === 'pixel' && width > 0 && height > 0;
    const [scaleX, scaleY] = isPixel ? [width, height] : [1, 1];
    return {
      name: String(Name ?? '').trim(),
      x: Number(Area?.X) / scaleX,
      y: Number(Area?.Y) / scaleY,
      w: Number(Area?.W ?? 0) / scaleX,
      h: Number(Area?.H ?? 0) / scaleY,
      ...(Type && Type !== 'Face' && { type: Type }),
    };
  });
  for (const region of toArray((tags.RegionInfoMP as RawMicrosoftRegions | undefined)?.Regions)) {
    const name = String(region.PersonDisplayName ?? '').trim();
    const [left, top, w, h] = (region.Rectangle ?? '').split(',').map(Number);
    if (name && regions.every((item) => !isSameName(item.name, name))) {
      regions.push({ name, x: left + w / 2, y: top + h / 2, w, h });
    }
  }
  return {
    width,
    height,
    regions: regions.filter(({ x, y, w, h }) => [x, y, w, h].every((value) => Number.isFinite(value))),
  };
};

const toArray = <T>(value: T[] | T | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

const isSameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const withoutKnown = (foreign: FileRegion[], known: FileRegion[]) =>
  foreign.filter((region) =>
    known.every(
      (face) =>
        !(
          isSameName(face.name, region.name) ||
          (Math.abs(face.x - region.x) <= face.w / 2 && Math.abs(face.y - region.y) <= face.h / 2)
        ),
    ),
  );

export const getFileBaseline = (tags: Record<string, unknown>, values: FieldValues): FileBaseline => {
  if (!tags.SourceFile) {
    throw new Error('Could not read the data already in the file');
  }
  const rating = Number(tags.Rating);
  const fileTags = unique(getFileTags(tags)).toSorted();
  const latitude = Number(tags.GPSLatitude ?? NaN);
  const longitude = Number(tags.GPSLongitude ?? NaN);
  const hasGps = Number.isFinite(latitude) && Number.isFinite(longitude) && !(latitude === 0 && longitude === 0);
  const { date: _, ...hashes } = getFieldHashes({
    description: String(tags.ImageDescription || tags.Description || '').trim() || null,
    date: null,
    gps: hasGps ? { latitude, longitude } : null,
    rating: rating >= 1 && rating <= 5 ? Math.round(rating) : null,
    keywords: fileTags.length > 0 ? { tags: fileTags, people: [] } : null,
    faces: null,
  });
  const known = new Set([...fileTags, ...tagParts(fileTags), ...(values.keywords?.people ?? [])]);
  const words = unique([...toList(tags.Keywords), ...toList(tags.Subject)]).filter((word) => !known.has(word));
  const { regions: all, width, height } = getFileRegions(tags);
  const regions = withoutKnown(all, values.faces?.regions ?? []);
  return words.length > 0 || regions.length > 0 ? { hashes, foreign: { words, regions, width, height } } : { hashes };
};

export const getUnreadBaseline = (values: FieldValues): FileBaseline => {
  const { description, gps, rating } = getFieldHashes(values);
  return { hashes: { description, gps, rating } };
};

const toPercent = (rating: number) => [0, 1, 25, 50, 75, 99][rating];

const orNull = (values: string[]) => (values.length > 0 ? values : null);

const formatDecimal = (value: number) => value.toFixed(6);

const tagParts = (tags: string[]) => unique(tags.flatMap((tag) => tag.split('/')));

const descriptionTags = (target: MetadataTarget, value: string | null) => {
  switch (target) {
    case MetadataTarget.Full: {
      return { 'EXIF:ImageDescription': value, 'IPTC:Caption-Abstract': value, 'XMP-dc:Description': value };
    }
    case MetadataTarget.Heif: {
      return { 'EXIF:ImageDescription': value, 'XMP-dc:Description': value };
    }
    case MetadataTarget.Video: {
      return {
        'Keys:Description': value,
        'ItemList:Description': value,
        'ItemList:Comment': value,
        'Microsoft:WindowsComments': value,
        'XMP-dc:Description': value,
      };
    }
    default: {
      return { 'XMP-dc:Description': value, 'XMP-tiff:ImageDescription': value };
    }
  }
};

const dateTags = (target: MetadataTarget, date: FileDate) => {
  const offset = date.offset ?? '';
  const [day, time] = date.local.split(' ', 2);
  const xmp = { 'XMP-photoshop:DateCreated': `${date.local}${offset}` };
  switch (target) {
    case MetadataTarget.Full: {
      return {
        'EXIF:DateTimeOriginal': date.local,
        'EXIF:OffsetTimeOriginal': date.offset,
        'IPTC:DateCreated': day,
        'IPTC:TimeCreated': `${time}${offset}`,
        ...xmp,
      };
    }
    case MetadataTarget.Heif: {
      return { 'EXIF:DateTimeOriginal': date.local, 'EXIF:OffsetTimeOriginal': date.offset, ...xmp };
    }
    case MetadataTarget.Video: {
      return {
        'Keys:CreationDate': `${date.local}${offset}`,
        'XMP-exif:DateTimeOriginal': `${date.local}${offset}`,
        ...xmp,
      };
    }
    default: {
      return { 'XMP-exif:DateTimeOriginal': `${date.local}${offset}`, ...xmp };
    }
  }
};

const ratingTags = (target: MetadataTarget, rating: number | null) => {
  const percent = rating === null ? null : toPercent(rating);
  const xmp = { 'XMP-xmp:Rating': rating, 'XMP-microsoft:RatingPercent': percent };
  switch (target) {
    case MetadataTarget.Full:
    case MetadataTarget.Heif: {
      return { ...xmp, 'EXIF:Rating': rating, 'EXIF:RatingPercent': percent };
    }
    case MetadataTarget.Video: {
      return { 'XMP-xmp:Rating': rating, 'Microsoft:SharedUserRating': percent };
    }
    default: {
      return xmp;
    }
  }
};

const keywordTags = (target: MetadataTarget, keywords: FieldValues['keywords'], foreign: string[]) => {
  const tags = keywords?.tags ?? [];
  const people = keywords?.people ?? [];
  const words = orNull(unique([...tagParts(tags), ...people, ...foreign]));
  const xmp = {
    'XMP-dc:Subject': words,
    'XMP-digiKam:TagsList': orNull(tags),
    'XMP-lr:HierarchicalSubject': orNull(tags.map((tag) => tag.replaceAll('/', '|'))),
  };
  switch (target) {
    case MetadataTarget.Full: {
      return { ...xmp, 'IPTC:Keywords': orNull(unique([...tagParts(tags), ...foreign])) };
    }
    case MetadataTarget.Video: {
      return {
        ...xmp,
        'Keys:Keywords': words?.join(', ') ?? null,
        'Microsoft:Category': words,
        'Microsoft:WindowsKeywords': words,
      };
    }
    default: {
      return xmp;
    }
  }
};

const faceTags = (faces: FieldValues['faces'], foreign: ForeignData | undefined) => {
  const known = faces?.regions ?? [];
  const regions = [...known, ...withoutKnown(foreign?.regions ?? [], known)];
  if (regions.length === 0) {
    return { 'XMP-mwg-rs:RegionInfo': null, 'XMP-MP:RegionInfoMP': null };
  }
  const people = regions.filter(({ name, type }) => name && !type);
  return {
    'XMP-mwg-rs:RegionInfo': {
      AppliedToDimensions: { W: faces?.width ?? foreign?.width, H: faces?.height ?? foreign?.height, Unit: 'pixel' },
      RegionList: regions.map((region) => ({
        Area: { X: region.x, Y: region.y, W: region.w, H: region.h, Unit: 'normalized' },
        ...(region.name && { Name: region.name }),
        Type: region.type ?? 'Face',
      })),
    },
    'XMP-MP:RegionInfoMP':
      people.length === 0
        ? null
        : {
            Regions: people.map((region) => ({
              PersonDisplayName: region.name,
              Rectangle: [region.x - region.w / 2, region.y - region.h / 2, region.w, region.h]
                .map((value) => formatDecimal(round(value)))
                .join(', '),
            })),
          },
  };
};

const shouldWrite = (
  field: MetadataField,
  values: FieldValues,
  hashes: Required<FieldHashes>,
  previous: FieldHashes | undefined,
) => {
  if (previous?.[field] === hashes[field]) {
    return false;
  }
  if (values[field] !== null) {
    return true;
  }
  return field !== 'date' && wasWritten(previous, field);
};

export const planFileMetadata = (
  fieldValues: FieldValues,
  target: MetadataTarget,
  previous: FieldHashes | undefined,
  foreign?: ForeignData,
): FilePlan => {
  const values = target === MetadataTarget.Video ? { ...fieldValues, faces: null } : fieldValues;
  const hashes = getFieldHashes(values);
  const fields = METADATA_FIELDS.filter(
    (field) => !(field === 'faces' && target === MetadataTarget.Video) && shouldWrite(field, values, hashes, previous),
  );
  const tags: Record<string, unknown> = {};
  for (const field of fields) {
    switch (field) {
      case 'description': {
        Object.assign(tags, descriptionTags(target, values.description));
        break;
      }
      case 'date': {
        Object.assign(tags, dateTags(target, values.date!));
        break;
      }
      case 'gps': {
        Object.assign(tags, { GPSLatitude: values.gps?.latitude ?? null, GPSLongitude: values.gps?.longitude ?? null });
        if (target === MetadataTarget.Video) {
          tags['Keys:GPSCoordinates'] = values.gps ? `${values.gps.latitude}, ${values.gps.longitude}` : null;
        }
        break;
      }
      case 'rating': {
        Object.assign(tags, ratingTags(target, values.rating));
        break;
      }
      case 'keywords': {
        Object.assign(tags, keywordTags(target, values.keywords, foreign?.words ?? []));
        break;
      }
      case 'faces': {
        Object.assign(tags, faceTags(values.faces, foreign));
        break;
      }
    }
  }
  if (target === MetadataTarget.Full && Object.keys(tags).some((key) => key.startsWith('IPTC:'))) {
    tags['IPTC:CodedCharacterSet'] = 'utf8';
  }
  const recorded: FieldHashes = {};
  for (const field of METADATA_FIELDS) {
    if (fields.includes(field)) {
      recorded[field] = hashes[field];
    } else if (previous?.[field] !== undefined) {
      recorded[field] = previous[field];
    } else if (values[field] === null && field !== 'date') {
      recorded[field] = NONE;
    }
  }
  return { fields, tags, hashes: recorded };
};

export const getPersonTags = (tags: string[], people: string[]) => {
  const names = new Set(people.map((name) => name.trim().toLowerCase()).filter(Boolean));
  return tags.filter((tag) => {
    const parts = tag.split('/');
    const name = parts.at(-1)!.trim().toLowerCase();
    if (!names.has(name)) {
      return false;
    }
    return parts.length === 1 || (parts.length === 2 && PEOPLE_TAG_PARENTS.has(parts[0].trim().toLowerCase()));
  });
};
