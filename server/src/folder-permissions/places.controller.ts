import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { FolderPlacesService } from 'src/folder-permissions/places.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions')
@ApiExcludeController()
@Controller('folder-permissions/places')
export class FolderPlacesController {
  constructor(private service: FolderPlacesService) {}

  @Get()
  @Authenticated()
  @Endpoint({
    summary: 'Get the saved places',
    description: 'List the places that the current user saved and those shared with a folder that they can edit.',
    history: new HistoryBuilder().added('v4'),
  })
  getFolderPermissionsPlaces(@Auth() auth: AuthDto) {
    return this.service.getAll(auth);
  }

  @Get('search')
  @Authenticated()
  @Endpoint({
    summary: 'Search streets and sights',
    description: 'Search the text in OpenStreetMap and, for addresses in Spain, in CartoCiudad.',
    history: new HistoryBuilder().added('v4'),
  })
  searchFolderPermissionsPlaces(@Query('query') query: string, @Query('language') language?: string) {
    return this.service.search(query, language);
  }

  @Post()
  @Authenticated()
  @Endpoint({
    summary: 'Save a place',
    description: 'Save a place with a name, for the current user or for the editors of some folders.',
    history: new HistoryBuilder().added('v4'),
  })
  createFolderPermissionsPlace(@Auth() auth: AuthDto, @Body() body: Record<string, unknown>) {
    return this.service.create(auth, body);
  }

  @Put(':id')
  @Authenticated()
  @Endpoint({
    summary: 'Change a saved place',
    description: 'Change the name, the position or the folders of a saved place.',
    history: new HistoryBuilder().added('v4'),
  })
  updateFolderPermissionsPlace(@Auth() auth: AuthDto, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.service.update(auth, id, body);
  }

  @Delete(':id')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Forget a saved place',
    description: 'Remove a saved place. The photos keep their location.',
    history: new HistoryBuilder().added('v4'),
  })
  removeFolderPermissionsPlace(@Auth() auth: AuthDto, @Param('id') id: string): Promise<void> {
    return this.service.remove(auth, id);
  }
}
