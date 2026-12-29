import { Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { FolderMetadataService } from 'src/folder-permissions/file-metadata.service.js';
import { Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions (admin)')
@ApiExcludeController()
@Controller('admin/folder-permissions/metadata')
export class FolderMetadataAdminController {
  constructor(private service: FolderMetadataService) {}

  @Get('status')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Get the metadata writing status',
    description: 'Show the result of the last run that wrote metadata into the photo files.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderMetadataStatus() {
    return this.service.getStatus();
  }

  @Get('preview')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Preview the metadata writing',
    description: 'List the photo files whose metadata would be written, without changing anything.',
    history: new HistoryBuilder().added('v4'),
  })
  previewFolderMetadata() {
    return this.service.preview();
  }

  @Post('run')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.ACCEPTED)
  @Endpoint({
    summary: 'Write metadata now',
    description: 'Start writing descriptions, dates, places, ratings, tags and people into the photo files.',
    history: new HistoryBuilder().added('v4'),
  })
  runFolderMetadata() {
    return this.service.start();
  }
}
