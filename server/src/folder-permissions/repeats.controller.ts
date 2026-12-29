import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { RepeatsService, parseRepeatQuery } from 'src/folder-permissions/repeats.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags('Folder permissions (admin)')
@ApiExcludeController()
@Controller('admin/folder-permissions/repeats')
export class FolderRepeatsAdminController {
  constructor(private service: RepeatsService) {}

  @Get('scan')
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'Get the state of the search for repeated photos',
    description: 'Show the progress of the search, or when the last one finished.',
    history: new HistoryBuilder().added('v4'),
  })
  getRepeatsScan() {
    return this.service.getScan();
  }

  @Post('scan')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.ACCEPTED)
  @Endpoint({
    summary: 'Search for repeated photos',
    description: 'Start comparing the photos of every folder of the archive, without changing anything.',
    history: new HistoryBuilder().added('v4'),
  })
  startRepeatsScan() {
    return this.service.startScan();
  }

  @Get()
  @Authenticated({ admin: true })
  @Endpoint({
    summary: 'List repeated photos',
    description: 'List a page of the repeated photos of the last search, with a suggestion of which one to keep.',
    history: new HistoryBuilder().added('v4'),
  })
  getRepeats(@Query() query: Record<string, unknown>) {
    return this.service.getGroups(parseRepeatQuery(query));
  }

  @Post('dismiss')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Keep repeated photos',
    description: 'Keep every copy of a group and stop showing it.',
    history: new HistoryBuilder().added('v4'),
  })
  dismissRepeats(@Body() body: Record<string, unknown>) {
    return this.service.dismiss(body);
  }

  @Post('resolve')
  @Authenticated({ admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Remove repeated photos',
    description: 'Keep one photo of each group, give it the data of the others and move those to the trash.',
    history: new HistoryBuilder().added('v4'),
  })
  resolveRepeats(@Auth() auth: AuthDto, @Body() body: Record<string, unknown>) {
    return this.service.resolve(auth, body);
  }
}
