import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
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

  @Get('tags')
  @Authenticated()
  @Endpoint({
    summary: 'Get searchable tags',
    description: 'List the tags of the current user and of the shared folders they can see, one per name.',
    history: new HistoryBuilder().added('v4'),
  })
  getSearchableTags(@Auth() auth: AuthDto) {
    return this.service.getSearchableTags(auth);
  }

  @Post('tags/assets/search')
  @Authenticated()
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Get the tags of assets',
    description: 'List the tag names of the given assets, including assets in shared folders.',
    history: new HistoryBuilder().added('v4'),
  })
  getTagsForAssets(@Auth() auth: AuthDto, @Body() body: unknown) {
    return this.service.getTagsForAssets(auth, body);
  }

  @Put('tags/assets')
  @Authenticated()
  @Endpoint({
    summary: 'Add and remove tags by name',
    description: 'Add and remove tags on assets the current user can edit, including assets in shared folders.',
    history: new HistoryBuilder().added('v4'),
  })
  updateTagsForAssets(@Auth() auth: AuthDto, @Body() body: unknown) {
    return this.service.updateTagsForAssets(auth, body);
  }
}

@ApiTags('Folder permissions (admin)')
@Controller('admin/folder-permissions')
export class FolderPermissionsAdminController {
  constructor(private service: FolderPermissionsService) {}

  @Get('panel')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Get the permission table',
    description: 'Get the permission table, the users and the folders that can be shared.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsPanel() {
    return this.service.getPanel();
  }

  @Put('table')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Save the permission table',
    description: 'Validate and save the permission table, then apply it.',
    history: new HistoryBuilder().added('v4'),
  })
  saveFolderPermissionsTable(@Body() body: unknown) {
    return this.service.saveTable(body);
  }

  @Get('changes')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Get the change log',
    description: 'List the latest changes made by editors of shared folders.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsChanges() {
    return this.service.getChanges();
  }

  @Get('people/duplicates')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Find possible duplicate people',
    description: 'List people who have the same name when accents, case and spaces are ignored.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsDuplicatePeople(@Auth() auth: AuthDto) {
    return this.service.getDuplicatePeople(auth);
  }

  @Post('changes/undo')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Undo a change',
    description: 'Restore the values that photos had before a change made by an editor.',
    history: new HistoryBuilder().added('v4'),
  })
  undoFolderPermissionsChange(@Auth() auth: AuthDto, @Body() body: { at: string }) {
    return this.service.undoChange(auth, body?.at ?? '');
  }

  @Post('changes/redo')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Redo an undone change',
    description: 'Apply again a change that the administrator undid.',
    history: new HistoryBuilder().added('v4'),
  })
  redoFolderPermissionsChange(@Auth() auth: AuthDto, @Body() body: { at: string }) {
    return this.service.redoChange(auth, body?.at ?? '');
  }
}
