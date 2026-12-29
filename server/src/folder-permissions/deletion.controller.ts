import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { FolderDeletionService } from 'src/folder-permissions/deletion.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions (admin)')
@ApiExcludeController()
@Controller('admin/folder-permissions/deletion')
export class FolderDeletionAdminController {
  constructor(private service: FolderDeletionService) {}

  @Post('preview')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Check photos before deleting them',
    description: 'Count the photos of the shared folders that would be deleted, without changing anything.',
    history: new HistoryBuilder().added('v4'),
  })
  previewFolderDeletion(@Body() body: Record<string, unknown>) {
    return this.service.preview(body);
  }

  @Post()
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Delete photos of the shared folders',
    description: 'Move photos and videos of the shared folders to the trash. It can be undone from the change log.',
    history: new HistoryBuilder().added('v4'),
  })
  deleteFolderAssets(@Auth() auth: AuthDto, @Body() body: Record<string, unknown>) {
    return this.service.delete(auth, body);
  }
}
