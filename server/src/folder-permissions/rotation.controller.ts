import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { FolderRotationService } from 'src/folder-permissions/rotation.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions')
@ApiExcludeController()
@Controller('folder-permissions/rotation')
export class FolderRotationController {
  constructor(private service: FolderRotationService) {}

  @Post()
  @Authenticated()
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Rotate or mirror photos and videos',
    description:
      'Rotate or mirror photos and videos of the shared folders that the current user can edit, in their files and without loss.',
    history: new HistoryBuilder().added('v4'),
  })
  rotateFolderAssets(@Auth() auth: AuthDto, @Body() body: unknown) {
    return this.service.rotate(auth, body);
  }
}
