import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { FolderRenameService } from 'src/folder-permissions/folder-rename.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions (admin)')
@ApiExcludeController()
@Controller('admin/folder-permissions/rename-folder')
export class FolderRenameAdminController {
  constructor(private service: FolderRenameService) {}

  @Post()
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Rename a folder',
    description:
      'Give a folder of the archive another name on disk, with its albums and its permissions. It can be undone from the change log.',
    history: new HistoryBuilder().added('v4'),
  })
  renameFolderPermissionsFolder(@Auth() auth: AuthDto, @Body() body: Record<string, unknown>) {
    return this.service.rename(auth, body);
  }
}
