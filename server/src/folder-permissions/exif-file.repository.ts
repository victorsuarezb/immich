import { Injectable } from '@nestjs/common';
import { ExifTool, WriteTags } from 'exiftool-vendored';
import { ExistingData } from 'src/folder-permissions/file-metadata.js';

const hasValues = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== '');

@Injectable()
export class FolderExifRepository {
  private exiftool?: ExifTool;

  private get tool() {
    this.exiftool ??= new ExifTool({
      maxProcs: 1,
      useMWG: false,
      ignoreMinorErrors: true,
      taskTimeoutMillis: 2 * 60 * 1000,
      writeArgs: ['-api', 'largefilesupport=1', '-overwrite_original_in_place', '-P', '-charset', 'iptc=UTF8'],
    });
    return this.exiftool;
  }

  async getExisting(path: string): Promise<ExistingData> {
    const tags = (await this.tool.read(path)) as Record<string, unknown>;
    return {
      keywords: ['Subject', 'Keywords', 'TagsList', 'HierarchicalSubject'].some((key) => hasValues(tags[key])),
      faces: hasValues(tags.RegionInfo) || hasValues(tags.RegionInfoMP),
    };
  }

  async write(path: string, tags: Record<string, unknown>) {
    await this.tool.write(path, tags as WriteTags);
  }

  async end() {
    await this.exiftool?.end();
    this.exiftool = undefined;
  }
}
