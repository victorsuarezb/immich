import { Injectable } from '@nestjs/common';
import { ExifTool, WriteTags } from 'exiftool-vendored';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExistingData } from 'src/folder-permissions/file-metadata.js';

const hasValues = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== '');

export const WINDOWS_VIDEO_CONFIG = String.raw`%Image::ExifTool::UserDefined = (
    'Image::ExifTool::Microsoft::Xtra' => {
        '{F29F85E0-4FF9-1068-AB91-08002B27B3D9} 5' => { Name => 'WindowsKeywords', Writable => 'vt_lpwstr_vector', List => 1 },
        '{F29F85E0-4FF9-1068-AB91-08002B27B3D9} 6' => { Name => 'WindowsComments', Writable => 'vt_lpwstr' },
    },
);
require Image::ExifTool::Microsoft;
{
    no warnings 'redefine';
    my $original = \&Image::ExifTool::Microsoft::WriteXtraValue;
    my $string = sub {
        my ($et, $val) = @_;
        my $chars = $et->Encode($val, 'UTF16', 'II') . "\0\0";
        my $data = pack('V', length($chars) / 2) . $chars;
        return $data . ("\0" x ((4 - length($data) % 4) % 4));
    };
    *Image::ExifTool::Microsoft::WriteXtraValue = sub {
        my ($et, $tagInfo, $vals) = @_;
        my $format = $$tagInfo{Writable};
        return &$original(@_) unless $format eq 'vt_lpwstr' or $format eq 'vt_lpwstr_vector';
        return '' unless @$vals;
        my $data = $format eq 'vt_lpwstr'
            ? pack('V', 0x1f) . &$string($et, $$vals[0])
            : pack('VV', 0x101f, scalar @$vals) . join('', map { &$string($et, $_) } @$vals);
        return pack('N', 1) . pack('N', length($data) + 6) . pack('n', 65) . $data;
    };
}
1;
`;

@Injectable()
export class FolderExifRepository {
  private exiftool?: ExifTool;

  private get tool() {
    if (!this.exiftool) {
      const config = join(tmpdir(), 'immich-folder-permissions-exiftool.config');
      writeFileSync(config, WINDOWS_VIDEO_CONFIG);
      this.exiftool = new ExifTool({
        maxProcs: 1,
        useMWG: false,
        ignoreMinorErrors: true,
        taskTimeoutMillis: 30 * 60 * 1000,
        exiftoolArgs: ['-config', config, '-stay_open', 'True', '-@', '-'],
        readArgs: ['-api', 'IgnoreGroups=JSON', '-api', 'largefilesupport=1'],
        writeArgs: ['-api', 'largefilesupport=1', '-overwrite_original_in_place', '-P', '-charset', 'iptc=UTF8'],
      });
    }
    return this.exiftool;
  }

  async getExisting(path: string): Promise<ExistingData> {
    const tags = (await this.tool.read(path)) as Record<string, unknown>;
    return {
      keywords: ['Subject', 'Keywords', 'TagsList', 'HierarchicalSubject', 'Category'].some((key) =>
        hasValues(tags[key]),
      ),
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
