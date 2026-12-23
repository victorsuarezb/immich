import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const CHUNK = 1 << 20;

const isMetadataMarker = (marker: number) => (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;

/**
Hash of what a photo shows. In JPG files the data written inside (dates, people, places…) does not count, so a
copy is still the same after writing metadata on one of them. Other formats use the whole file.
*/
export const hashImageContent = async (path: string): Promise<string> => {
  const file = await open(path, 'r');
  try {
    const hash = createHash('sha1');
    const read = async (length: number, position: number) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
      return buffer.subarray(0, bytesRead);
    };

    let position = 0;
    const start = await read(2, 0);
    if (start.length === 2 && start[0] === 0xff && start[1] === 0xd8) {
      hash.update('jpg');
      position = 2;
      for (;;) {
        const header = await read(4, position);
        if (header.length < 4 || header[0] !== 0xff) {
          throw new Error('Not a valid JPG');
        }
        if (header[1] === 0xff) {
          position++;
          continue;
        }
        const length = header.readUInt16BE(2);
        if (length < 2) {
          throw new Error('Not a valid JPG');
        }
        if (!isMetadataMarker(header[1])) {
          hash.update(await read(length + 2, position));
        }
        position += length + 2;
        if (header[1] === 0xda) {
          break;
        }
      }
    }

    for (;;) {
      const chunk = await read(CHUNK, position);
      if (chunk.length === 0) {
        return hash.digest('hex');
      }
      hash.update(chunk);
      position += chunk.length;
    }
  } finally {
    await file.close();
  }
};
