import { describe, expect, it } from 'vitest';
import {
  FileMetadataAsset,
  MetadataTarget,
  getFieldValues,
  getFileBaseline,
  getImmichSidecar,
  getMetadataTarget,
  getPersonTags,
  getWritePath,
  isUntouched,
  planFileMetadata,
  toStoredRegion,
} from 'src/folder-permissions/file-metadata.js';

const asset = (overrides: Partial<FileMetadataAsset> = {}): FileMetadataAsset => ({
  id: 'a1',
  originalPath: '/mnt/nas/Familia/Boda/IMG_1.jpg',
  sidecarPath: null,
  description: null,
  dateTimeOriginal: null,
  timeZone: null,
  lockedProperties: null,
  latitude: null,
  longitude: null,
  rating: null,
  orientation: null,
  width: 400,
  height: 300,
  tags: [],
  faces: [],
  ...overrides,
});

const face = { name: 'Ana García López', x1: 160, y1: 75, x2: 240, y2: 165, imageWidth: 400, imageHeight: 300 };

describe('getMetadataTarget', () => {
  it('writes inside JPG and TIFF with every block', () => {
    expect(getMetadataTarget('/a/IMG.JPG')).toBe(MetadataTarget.Full);
    expect(getMetadataTarget('/a/scan.tiff')).toBe(MetadataTarget.Full);
  });

  it('writes inside HEIC without IPTC and inside PNG with XMP only', () => {
    expect(getMetadataTarget('/a/IMG.heic')).toBe(MetadataTarget.Heif);
    expect(getMetadataTarget('/a/screen.png')).toBe(MetadataTarget.Xmp);
  });

  it('writes inside MP4 and MOV videos', () => {
    expect(getMetadataTarget('/a/clip.mp4')).toBe(MetadataTarget.Video);
    expect(getMetadataTarget('/a/IMG_1.MOV')).toBe(MetadataTarget.Video);
    expect(getMetadataTarget('/a/clip.m4v')).toBe(MetadataTarget.Video);
  });

  it('keeps RAW and other video files untouched and uses the sidecar', () => {
    expect(getMetadataTarget('/a/IMG.CR2')).toBe(MetadataTarget.Sidecar);
    expect(getMetadataTarget('/a/clip.avi')).toBe(MetadataTarget.Sidecar);
    expect(getMetadataTarget('/a/00001.MTS')).toBe(MetadataTarget.Sidecar);
  });

  it('skips other files', () => {
    expect(getMetadataTarget('/a/anim.gif')).toBeNull();
    expect(getMetadataTarget('/a/notes.txt')).toBeNull();
  });
});

describe('paths', () => {
  it('writes RAW metadata into the sidecar Immich uses', () => {
    expect(getWritePath(asset({ originalPath: '/a/IMG.CR2' }), MetadataTarget.Sidecar)).toBe('/a/IMG.CR2.xmp');
    expect(getWritePath(asset({ originalPath: '/a/IMG.CR2', sidecarPath: '/a/IMG.xmp' }), MetadataTarget.Sidecar)).toBe(
      '/a/IMG.xmp',
    );
  });

  it('only treats sidecars named after the whole file as Immich sidecars', () => {
    expect(getImmichSidecar({ originalPath: '/a/IMG.jpg', sidecarPath: '/a/IMG.jpg.xmp' })).toBe('/a/IMG.jpg.xmp');
    expect(getImmichSidecar({ originalPath: '/a/IMG.jpg', sidecarPath: '/a/IMG.xmp' })).toBeNull();
    expect(getImmichSidecar({ originalPath: '/a/IMG.jpg', sidecarPath: null })).toBeNull();
  });
});

describe('getFieldValues', () => {
  it('only manages the date when it was set in Immich', () => {
    const date = { dateTimeOriginal: '1987-06-14T16:30:00.000Z', timeZone: 'Europe/Madrid' };
    expect(getFieldValues(asset(date)).date).toBeNull();
    expect(getFieldValues(asset({ ...date, lockedProperties: ['dateTimeOriginal'] })).date).toEqual({
      local: '1987:06:14 18:30:00',
      offset: '+02:00',
    });
    expect(getFieldValues(asset(date), { manageDate: true }).date).toEqual({
      local: '1987:06:14 18:30:00',
      offset: '+02:00',
    });
  });

  it('writes the local time without an offset when the time zone is unknown', () => {
    const values = getFieldValues(asset({ dateTimeOriginal: new Date('1990-01-02T03:04:05Z') }), { manageDate: true });
    expect(values.date).toEqual({ local: '1990:01:02 03:04:05', offset: null });
  });

  it('ignores an empty place and invalid ratings', () => {
    const values = getFieldValues(asset({ latitude: 0, longitude: 0, rating: 0, description: ' '.repeat(3) }));
    expect(values.gps).toBeNull();
    expect(values.rating).toBeNull();
    expect(values.description).toBeNull();
  });

  it('collects tags and named people once each', () => {
    const values = getFieldValues(
      asset({ tags: ['Viajes/Italia', 'Boda'], faces: [face, { ...face, x1: 10, x2: 50 }, { ...face, name: ' ' }] }),
    );
    expect(values.keywords).toEqual({ tags: ['Boda', 'Viajes/Italia'], people: ['Ana García López'] });
    expect(values.faces?.regions).toHaveLength(2);
  });

  it('turns face boxes into centered regions of the stored image', () => {
    const values = getFieldValues(asset({ faces: [face] }));
    expect(values.faces).toEqual({
      width: 400,
      height: 300,
      regions: [{ name: 'Ana García López', x: 0.5, y: 0.4, w: 0.2, h: 0.3 }],
    });
  });
});

const toDisplayed = (region: { x: number; y: number }, orientation: number) => {
  const { x, y } = region;
  switch (orientation) {
    case 6: {
      return { x: 1 - y, y: x };
    }
    case 8: {
      return { x: y, y: 1 - x };
    }
    case 5: {
      return { x: y, y: x };
    }
    default: {
      return { x: 1 - y, y: 1 - x };
    }
  }
};

describe('toStoredRegion', () => {
  const center = { x: 0.2, y: 0.3, w: 0.1, h: 0.4 };

  it('undoes the rotation Immich applies when it reads regions', () => {
    expect(toStoredRegion(center, 1)).toEqual(center);
    expect(toStoredRegion(center, 3)).toEqual({ x: 0.8, y: 0.7, w: 0.1, h: 0.4 });
    expect(toStoredRegion(center, 6)).toEqual({ x: 0.3, y: 0.8, w: 0.4, h: 0.1 });
    expect(toStoredRegion(center, 8)).toEqual({ x: 0.7, y: 0.2, w: 0.4, h: 0.1 });
  });

  it('round-trips with the transform used by Immich face import', () => {
    for (const orientation of [5, 6, 7, 8]) {
      const stored = toStoredRegion(center, orientation);
      const back = toDisplayed(stored, orientation);
      expect(back.x).toBeCloseTo(center.x);
      expect(back.y).toBeCloseTo(center.y);
    }
  });
});

describe('planFileMetadata', () => {
  it('writes the description, place and rating in every block of a JPG', () => {
    const values = getFieldValues(asset({ description: 'Cumpleaños', latitude: 39.47, longitude: -0.37, rating: 4 }));
    const plan = planFileMetadata(values, MetadataTarget.Full, undefined);
    expect(plan.fields).toEqual(['description', 'gps', 'rating']);
    expect(plan.tags).toMatchObject({
      'EXIF:ImageDescription': 'Cumpleaños',
      'IPTC:Caption-Abstract': 'Cumpleaños',
      'XMP-dc:Description': 'Cumpleaños',
      'IPTC:CodedCharacterSet': 'utf8',
      GPSLatitude: 39.47,
      GPSLongitude: -0.37,
      'XMP-xmp:Rating': 4,
      'EXIF:Rating': 4,
      'EXIF:RatingPercent': 75,
      'XMP-microsoft:RatingPercent': 75,
    });
  });

  it('keeps people out of every field Immich reads as tags', () => {
    const values = getFieldValues(asset({ tags: ['Viajes/Italia'], faces: [face] }));
    const plan = planFileMetadata(values, MetadataTarget.Full, undefined);
    expect(plan.tags).toMatchObject({
      'XMP-dc:Subject': ['Viajes', 'Italia', 'Ana García López'],
      'IPTC:Keywords': ['Viajes', 'Italia'],
      'XMP-digiKam:TagsList': ['Viajes/Italia'],
      'XMP-lr:HierarchicalSubject': ['Viajes|Italia'],
    });
  });

  it('writes people as keywords and as face regions for every reader', () => {
    const values = getFieldValues(asset({ faces: [face] }));
    const plan = planFileMetadata(values, MetadataTarget.Full, undefined);
    expect(plan.tags).toMatchObject({
      'XMP-dc:Subject': ['Ana García López'],
      'IPTC:Keywords': null,
      'XMP-digiKam:TagsList': null,
      'XMP-mwg-rs:RegionInfo': {
        AppliedToDimensions: { W: 400, H: 300, Unit: 'pixel' },
        RegionList: [
          { Area: { X: 0.5, Y: 0.4, W: 0.2, H: 0.3, Unit: 'normalized' }, Name: 'Ana García López', Type: 'Face' },
        ],
      },
      'XMP-MP:RegionInfoMP': {
        Regions: [{ PersonDisplayName: 'Ana García López', Rectangle: '0.400000, 0.250000, 0.200000, 0.300000' }],
      },
    });
  });

  it('writes videos where Apple, Windows and Immich read them, without face regions', () => {
    const values = getFieldValues(
      asset({
        originalPath: '/a/clip.mp4',
        description: 'Boda',
        rating: 4,
        latitude: 39.47,
        longitude: -0.37,
        tags: ['Viajes/Italia'],
        faces: [face],
        dateTimeOriginal: '1987-06-14T16:30:00.000Z',
        timeZone: 'Europe/Madrid',
        lockedProperties: ['dateTimeOriginal'],
      }),
    );
    const plan = planFileMetadata(values, MetadataTarget.Video, undefined);
    expect(plan.fields).toEqual(['description', 'date', 'gps', 'rating', 'keywords']);
    expect(plan.hashes.faces).toBe('none');
    expect(plan.tags).toEqual({
      'Keys:Description': 'Boda',
      'ItemList:Description': 'Boda',
      'ItemList:Comment': 'Boda',
      'Microsoft:WindowsComments': 'Boda',
      'XMP-dc:Description': 'Boda',
      'Keys:CreationDate': '1987:06:14 18:30:00+02:00',
      'XMP-exif:DateTimeOriginal': '1987:06:14 18:30:00+02:00',
      'XMP-photoshop:DateCreated': '1987:06:14 18:30:00+02:00',
      GPSLatitude: 39.47,
      GPSLongitude: -0.37,
      'Keys:GPSCoordinates': '39.47, -0.37',
      'XMP-xmp:Rating': 4,
      'Microsoft:SharedUserRating': 75,
      'XMP-dc:Subject': ['Viajes', 'Italia', 'Ana García López'],
      'XMP-digiKam:TagsList': ['Viajes/Italia'],
      'XMP-lr:HierarchicalSubject': ['Viajes|Italia'],
      'Keys:Keywords': 'Viajes, Italia, Ana García López',
      'Microsoft:Category': ['Viajes', 'Italia', 'Ana García López'],
      'Microsoft:WindowsKeywords': ['Viajes', 'Italia', 'Ana García López'],
    });
  });

  it('writes no IPTC into HEIC, PNG, videos or sidecars', () => {
    const values = getFieldValues(asset({ description: 'x', tags: ['Boda'] }));
    for (const target of [MetadataTarget.Heif, MetadataTarget.Xmp, MetadataTarget.Video, MetadataTarget.Sidecar]) {
      const keys = Object.keys(planFileMetadata(values, target, undefined).tags);
      expect(keys.some((key) => key.startsWith('IPTC:'))).toBe(false);
    }
  });

  it('writes dates where Immich reads them back in XMP files', () => {
    const values = getFieldValues(
      asset({ dateTimeOriginal: '2001-02-03T10:00:00.000Z', timeZone: 'UTC+1', lockedProperties: ['timeZone'] }),
    );
    expect(planFileMetadata(values, MetadataTarget.Sidecar, undefined).tags).toEqual({
      'XMP-exif:DateTimeOriginal': '2001:02:03 11:00:00+01:00',
      'XMP-photoshop:DateCreated': '2001:02:03 11:00:00+01:00',
    });
    expect(planFileMetadata(values, MetadataTarget.Full, undefined).tags).toMatchObject({
      'EXIF:DateTimeOriginal': '2001:02:03 11:00:00',
      'EXIF:OffsetTimeOriginal': '+01:00',
      'IPTC:DateCreated': '2001:02:03',
      'IPTC:TimeCreated': '11:00:00+01:00',
    });
  });

  it('writes nothing again when nothing changed', () => {
    const values = getFieldValues(asset({ description: 'x', faces: [face] }));
    const first = planFileMetadata(values, MetadataTarget.Full, undefined);
    const second = planFileMetadata(values, MetadataTarget.Full, first.hashes);
    expect(second.fields).toEqual([]);
    expect(second.hashes).toEqual(first.hashes);
  });

  it('only rewrites the fields that changed', () => {
    const before = planFileMetadata(
      getFieldValues(asset({ description: 'x', rating: 2 })),
      MetadataTarget.Full,
      undefined,
    );
    const after = planFileMetadata(
      getFieldValues(asset({ description: 'y', rating: 2 })),
      MetadataTarget.Full,
      before.hashes,
    );
    expect(after.fields).toEqual(['description']);
  });

  it('clears a description it wrote before but leaves the original one alone', () => {
    const written = planFileMetadata(getFieldValues(asset({ description: 'x' })), MetadataTarget.Full, undefined);
    const cleared = planFileMetadata(getFieldValues(asset()), MetadataTarget.Full, written.hashes);
    expect(cleared.fields).toContain('description');
    expect(cleared.tags['EXIF:ImageDescription']).toBeNull();

    const untouched = planFileMetadata(getFieldValues(asset()), MetadataTarget.Full, undefined);
    expect(untouched.fields).toEqual([]);
  });

  it('never removes a date', () => {
    const values = getFieldValues(asset({ dateTimeOriginal: '2001-02-03T10:00:00.000Z' }), { manageDate: true });
    const first = planFileMetadata(values, MetadataTarget.Full, undefined);
    const later = planFileMetadata(getFieldValues(asset()), MetadataTarget.Full, first.hashes);
    expect(later.fields).not.toContain('date');
  });
});

const region = (name: string, x: number) => ({
  Name: name,
  Type: 'Face',
  Area: { X: x, Y: 0.5, W: 0.1, H: 0.1, Unit: 'normalized' },
});

describe('getFileBaseline', () => {
  const file = {
    SourceFile: '/mnt/nas/IMG_1.jpg',
    ImageDescription: 'OLYMPUS DIGITAL CAMERA         ',
    Rating: 4,
    GPSLatitude: 39.47,
    GPSLongitude: -0.37,
    HierarchicalSubject: ['Lugares|Playa'],
    Keywords: ['Playa', 'Verano'],
    Subject: ['Playa', 'Verano'],
    RegionInfo: { AppliedToDimensions: { W: 800, H: 600 }, RegionList: [region('Carmen', 0.9)] },
  };
  const read = {
    description: 'OLYMPUS DIGITAL CAMERA',
    rating: 4,
    latitude: 39.47,
    longitude: -0.37,
    tags: ['Lugares/Playa'],
  };

  it('writes nothing that Immich only read from the file', () => {
    const values = getFieldValues(asset(read));
    const { hashes, foreign } = getFileBaseline(file, values);
    expect(planFileMetadata(values, MetadataTarget.Full, hashes, foreign).fields).toEqual([]);
  });

  it('only writes what was edited in Immich', () => {
    const values = getFieldValues(asset({ ...read, rating: null, description: 'La abuela en Londres' }));
    const { hashes, foreign } = getFileBaseline(file, values);
    const plan = planFileMetadata(values, MetadataTarget.Full, hashes, foreign);
    expect(plan.fields).toEqual(['description', 'rating']);
    expect(plan.tags).toMatchObject({ 'EXIF:ImageDescription': 'La abuela en Londres', 'XMP-xmp:Rating': null });
  });

  it('keeps the people and keywords of the file that Immich does not know', () => {
    const values = getFieldValues(asset({ ...read, tags: ['Boda'], faces: [face] }));
    const { hashes, foreign } = getFileBaseline(file, values);
    const plan = planFileMetadata(values, MetadataTarget.Full, hashes, foreign);
    expect(plan.fields).toEqual(['keywords', 'faces']);
    expect(plan.tags['XMP-dc:Subject']).toEqual(['Boda', face.name, 'Verano']);
    expect(plan.tags['IPTC:Keywords']).toEqual(['Boda', 'Verano']);
    expect(plan.tags['XMP-mwg-rs:RegionInfo']).toMatchObject({ RegionList: [{ Name: face.name }, { Name: 'Carmen' }] });
    expect(plan.tags['XMP-MP:RegionInfoMP']).toMatchObject({
      Regions: [{ PersonDisplayName: face.name }, { PersonDisplayName: 'Carmen' }],
    });

    const removed = planFileMetadata(getFieldValues(asset(read)), MetadataTarget.Full, plan.hashes, foreign);
    expect(removed.tags['XMP-mwg-rs:RegionInfo']).toMatchObject({ RegionList: [{ Name: 'Carmen' }] });
  });

  it('replaces a face of the file when Immich names the same person or the same spot', () => {
    const values = getFieldValues(asset({ faces: [face] }));
    const [{ x, y }] = values.faces!.regions;
    const spot = { ...region('Anita', x), Area: { X: x, Y: y, W: 0.1, H: 0.1, Unit: 'normalized' } };
    const tags = { ...file, RegionInfo: { RegionList: [spot, region(face.name.toUpperCase(), 0.95)] } };
    expect(getFileBaseline(tags, values).foreign?.regions).toEqual([]);
  });

  it('reads the faces of Windows and the ones measured in pixels', () => {
    const tags = {
      SourceFile: 'a',
      RegionInfo: {
        AppliedToDimensions: { W: 800, H: 600 },
        RegionList: [{ Name: 'Luis', Area: { X: 400, Y: 300, W: 80, H: 60, Unit: 'pixel' } }],
      },
      RegionInfoMP: { Regions: [{ PersonDisplayName: 'Carmen', Rectangle: '0.25, 0.25, 0.5, 0.5' }] },
    };
    expect(getFileBaseline(tags, getFieldValues(asset())).foreign?.regions).toEqual([
      { name: 'Luis', x: 0.5, y: 0.5, w: 0.1, h: 0.1 },
      { name: 'Carmen', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ]);
  });

  it('refuses to guess when the file could not be read', () => {
    expect(() => getFileBaseline({}, getFieldValues(asset()))).toThrow('Could not read');
  });
});

describe('isUntouched', () => {
  it('is a photo nobody edited or named anyone in, and never written before', () => {
    expect(isUntouched(asset({ description: 'x' }), undefined)).toBe(true);
    expect(isUntouched(asset({ faces: [{ ...face, name: '' }] }), undefined)).toBe(true);
    expect(isUntouched(asset({ faces: [face] }), undefined)).toBe(false);
    expect(isUntouched(asset({ sidecarPath: '/a.jpg.xmp' }), undefined)).toBe(false);
    expect(isUntouched(asset({ lockedProperties: ['rating'] }), undefined)).toBe(false);
    expect(isUntouched(asset(), { description: 'none' })).toBe(false);
  });
});

describe('getPersonTags', () => {
  it('finds tags that only repeat the name of someone in the photo', () => {
    expect(
      getPersonTags(
        [
          'Ana García López',
          'People/Ana García López',
          'Personas/ana garcía lópez',
          'Boda',
          'Familia/Ana García López',
        ],
        ['Ana García López'],
      ),
    ).toEqual(['Ana García López', 'People/Ana García López', 'Personas/ana garcía lópez']);
  });

  it('keeps every tag when nobody is named', () => {
    expect(getPersonTags(['Ana García López'], [])).toEqual([]);
  });
});
