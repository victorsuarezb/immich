import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Colorspace, ImageEffort, ImageFormat } from 'src/enum.js';
import { isSamePicture } from 'src/folder-permissions/repeats.js';
import { RepeatsService } from 'src/folder-permissions/repeats.service.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { automock, newTestService } from 'test/utils.js';

const buildScene = (width: number, height: number, sunAt: number) => {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const isSun = Math.hypot(x / width - sunAt, y / height - 0.3) < 0.1;
      pixels.set(isSun ? [255, 240, 120] : [(x * 160) / width, (y * 200) / height, 90], (y * width + x) * 3);
    }
  }
  return Buffer.concat([Buffer.from(`P6 ${width} ${height} 255\n`), pixels]);
};

describe('pictures of repeated photos', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'repeats-'));
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('compares the thumbnails Immich makes of the same photo in two sizes', async () => {
    // eslint-disable-next-line no-sparse-arrays
    const media = new MediaRepository(automock(LoggingRepository, { args: [, { getEnv: () => ({}) }], strict: false }));
    const { sut } = newTestService(RepeatsService, { media });
    const readThumbnail = async (name: string, image: Buffer) => {
      const path = join(folder, `${name}.webp`);
      using decoded = await media.decodeImage(image, { profile: Colorspace.P3, strict: true });
      await media.generateThumbnail(
        decoded,
        {
          format: ImageFormat.Webp,
          quality: 80,
          progressive: false,
          effort: ImageEffort.Medium,
          size: 250,
          edits: [],
          decodingTier: 0,
        },
        path,
      );
      return sut['readPicture'](path);
    };

    const original = await readThumbnail('original', buildScene(1600, 1200, 0.3));
    const resent = await readThumbnail('resent', buildScene(800, 600, 0.3));
    const next = await readThumbnail('next', buildScene(1600, 1200, 0.4));

    expect(original).toHaveLength(64 * 64);
    expect(isSamePicture(original, resent)).toBe(true);
    expect(isSamePicture(original, next)).toBe(false);
  });
});
