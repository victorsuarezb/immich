import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions')
@Controller('folder-permissions')
export class FolderPermissionsController {
  constructor(private service: FolderPermissionsService) {}

  @Get('me')
  @Authenticated()
  @Endpoint({
    summary: 'Get my folder permissions',
    description: 'List the folder accounts whose photos the current user can edit.',
    history: new HistoryBuilder().added('v4'),
  })
  getMyFolderPermissions(@Auth() auth: AuthDto): Promise<{ editableOwnerIds: string[] }> {
    return this.service.getMine(auth);
  }
}
