import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { diskStorage } from 'multer';
import { mkdir } from 'node:fs/promises';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { Permission } from 'src/enum.js';
import {
  FOLDER_PERMISSIONS_INCOMING,
  FolderPermissionsService,
} from 'src/folder-permissions/folder-permissions.service.js';
import { Auth, Authenticated, FileResponse } from 'src/middleware/auth.guard.js';
import { asStreamableFile } from 'src/utils/file.js';

const incoming = diskStorage({
  destination: (_request, _file, callback) => {
    mkdir(FOLDER_PERMISSIONS_INCOMING, { recursive: true })
      .then(() => callback(null, FOLDER_PERMISSIONS_INCOMING))
      .catch((error: Error) => callback(error, FOLDER_PERMISSIONS_INCOMING));
  },
});

@ApiTags('Folder permissions')
@ApiExcludeController()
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

  @Get('view/paths')
  @Authenticated({ permission: Permission.FolderRead })
  @Endpoint({
    summary: 'Get folder paths',
    description: 'List the folders with photos of the current user and of the shared folders they can see.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsFolderPaths(@Auth() auth: AuthDto) {
    return this.service.getFolderPaths(auth);
  }

  @Get('view/assets')
  @Authenticated({ permission: Permission.FolderRead })
  @Endpoint({
    summary: 'Get the photos of a folder',
    description: 'List the photos directly inside a folder, including shared folders the current user can see.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsFolderAssets(@Auth() auth: AuthDto, @Query('path') path?: string) {
    return this.service.getFolderAssets(auth, path);
  }

  @Post('download/info')
  @Authenticated({ permission: Permission.AssetDownload })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Plan a folder download',
    description:
      'List, in groups of up to 4 GB, the photos of a folder and its subfolders that the current user can see.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderDownloadInfo(@Auth() auth: AuthDto, @Body() body: unknown) {
    return this.service.getDownloadInfo(auth, body);
  }

  @Get('download/archive/:key')
  @Authenticated({ permission: Permission.AssetDownload })
  @FileResponse()
  @Endpoint({
    summary: 'Download a folder archive',
    description: 'Download one ZIP of a planned folder download, keeping the folders of the archive.',
    history: new HistoryBuilder().added('v4'),
  })
  downloadFolderArchive(
    @Auth() auth: AuthDto,
    @Param('key') key: string,
    @Query('name') name?: string,
  ): Promise<StreamableFile> {
    return this.service.downloadArchive(auth, key, name).then(asStreamableFile);
  }

  @Get('contributions')
  @Authenticated()
  @Endpoint({
    summary: 'Get contribution folders',
    description: 'List the shared folders where the current user can add photos.',
    history: new HistoryBuilder().added('v4'),
  })
  getContributionFolders(@Auth() auth: AuthDto) {
    return this.service.getContributionFolders(auth);
  }

  @Post('contributions/files')
  @Authenticated()
  @UseInterceptors(FileInterceptor('file', { storage: incoming }))
  @Endpoint({
    summary: 'Add a photo to a shared folder',
    description: 'Save one photo or video in the contributions folder of a shared folder the current user can edit.',
    history: new HistoryBuilder().added('v4'),
  })
  contributeFile(
    @Auth() auth: AuthDto,
    @Query('ownerId') ownerId: string,
    @Query('album') album?: string,
    @Query('newFolder') newFolder?: string,
    @Query('inbox') inbox?: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('No file was sent');
    }
    return this.service.contribute(auth, ownerId ?? '', file, {
      album: album || undefined,
      newFolder,
      inbox: inbox === 'true',
    });
  }

  @Post('contributions/finish')
  @Authenticated()
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Finish a contribution',
    description: 'Record in the change log the photos that the current user just added to a shared folder.',
    history: new HistoryBuilder().added('v4'),
  })
  finishContribution(@Auth() auth: AuthDto, @Body() body: unknown) {
    return this.service.finishContribution(auth, body);
  }
}

@ApiTags('Folder permissions (admin)')
@ApiExcludeController()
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
    description:
      'Validate and save the permission table, then apply it. Large changes continue in the background after the response.',
    history: new HistoryBuilder().added('v4'),
  })
  saveFolderPermissionsTable(@Body() body: unknown) {
    return this.service.saveTable(body);
  }

  @Get('table/status')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Get the state of the last save',
    description: 'Tell whether the permission table is still being applied, and the result once it has finished.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsTableStatus() {
    return this.service.getSaveStatus();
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

  @Get('people')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'List the people of shared folders',
    description: 'List the names given to people in the photos of the shared folders.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsPeople(@Auth() auth: AuthDto) {
    return this.service.getPeopleNames(auth);
  }

  @Post('people/folders')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Find the folders where people appear',
    description: 'Count, in every folder with photos, how many there are and in how many the given people appear.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsPeopleFolders(@Body() body: unknown) {
    return this.service.getPeopleFolders(body);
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

  @Get('folders')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'List archive folders',
    description: 'List the folders of the archive where photos can be moved.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsFolders() {
    return this.service.getMoveFolders();
  }

  @Post('move')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Move photos to a folder',
    description: 'Move photos of the archive to another folder on disk, keeping everything Immich knows about them.',
    history: new HistoryBuilder().added('v4'),
  })
  moveFolderPermissionsAssets(@Auth() auth: AuthDto, @Body() body: unknown) {
    return this.service.moveAssets(auth, body);
  }

  @Post('move-folder')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Move a folder',
    description: 'Move a folder of the archive with its subfolders, photos and albums to another folder.',
    history: new HistoryBuilder().added('v4'),
  })
  moveFolderPermissionsFolder(@Auth() auth: AuthDto, @Body() body: unknown) {
    return this.service.moveFolder(auth, body);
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
