import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { FolderReplacementService } from 'src/folder-permissions/replacement.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions (admin)')
@Controller('admin/folder-permissions/replacement')
export class FolderReplacementAdminController {
  constructor(private service: FolderReplacementService) {}

  @Post('preview')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Check old photos before replacing them',
    description: 'Show what each old photo would keep when a better file takes its place, without changing anything.',
    history: new HistoryBuilder().added('v4'),
  })
  previewReplacements(@Body() body: Record<string, unknown>) {
    return this.service.preview(body);
  }

  @Post()
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Replace old photos with better files',
    description:
      'Give each old photo the file of a better one, keeping its data. It can be undone from the change log.',
    history: new HistoryBuilder().added('v4'),
  })
  replaceFolderAssets(@Auth() auth: AuthDto, @Body() body: Record<string, unknown>) {
    return this.service.replace(auth, body);
  }
}
