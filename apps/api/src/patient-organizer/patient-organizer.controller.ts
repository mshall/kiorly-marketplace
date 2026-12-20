import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { PatientOrganizerService } from './patient-organizer.service';
import { ensureOrganizer } from './patient-organizer-support';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;

/** V7-B Personal Health Organizer. Every route is scoped to the signed-in account; none needs a provider, payment, location or Marketplace. */
@ApiTags('patient-organizer')
@Controller('me/organizer')
export class PatientOrganizerController {
  constructor(private readonly svc: PatientOrganizerService) {}

  @Get('overview') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B first-run state: counts and what is NOT required (provider, payment, location, Marketplace)' })
  overview(@CurrentUser() u: AuthUser) { ensureOrganizer(); return this.svc.overview(u.sub); }

  @Get('items') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B list/search the organizer by subject, category, doctor, visit, date range or private text query (server-side, never logged)' })
  list(@CurrentUser() u: AuthUser, @Query() q: B) { ensureOrganizer(); return this.svc.list(u.sub, q); }
  @Post('items') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B add a file (PDF/JPEG/PNG base64) or text (note, medication list); source is patient-entered or imported, never verified' })
  create(@CurrentUser() u: AuthUser, @Body() b: B) { ensureOrganizer(); return this.svc.create(u.sub, b); }
  @Get('items/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B item detail with private note, text and version history' })
  detail(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.detail(u.sub, id); }
  @Patch('items/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B edit metadata, note or text' })
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.update(u.sub, id, b); }
  @Post('items/:id/versions') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B replace the file with a new version (older versions stay retrievable)' })
  newVersion(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.newVersion(u.sub, id, b); }
  @Get('items/:id/content') @ApiOkResponse({ description: 'The file, inline, private cache, nosniff', schema: { type: 'string', format: 'binary' } }) @ApiOperation({ summary: 'V7-B protected preview/download of the file (owner only, auth header, no-store; never a URL token)' })
  async content(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('version') version?: string) {
    ensureOrganizer();
    const f = await this.svc.content(u.sub, id, version ? Number(version) || undefined : undefined);
    return new StreamableFile(f.bytes, { type: f.mimeType, disposition: 'inline; filename="document"' });
  }
  @Post('items/:id/archive') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B archive' })
  archive(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.archive(u.sub, id, true); }
  @Post('items/:id/restore') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B restore from archive' })
  restore(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.archive(u.sub, id, false); }
  @Delete('items/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B delete a patient-entered/imported item and its bytes (provider originals can only be archived)' })
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.remove(u.sub, id); }
  @Post('items/:id/wrong-person') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B flag an upload as the wrong person: it leaves all views and file access stops until resolved' })
  wrong(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.flagWrongPerson(u.sub, id, b?.reason); }
  @Post('items/:id/wrong-person/resolve') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B resolve a wrong-person review: REASSIGN to another person you manage, or KEEP' })
  resolve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.resolveWrongPerson(u.sub, id, b ?? {}); }

  @Get('export') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B export manifest of everything in the organizer (audited)' })
  export(@CurrentUser() u: AuthUser) { ensureOrganizer(); return this.svc.exportAll(u.sub); }

  @Post('uploads') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B start (or resume by clientRequestId) a chunked upload that survives interruption' })
  initUpload(@CurrentUser() u: AuthUser, @Body() b: B) { ensureOrganizer(); return this.svc.initUpload(u.sub, b); }
  @Get('uploads/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B which chunks the server already has' })
  uploadStatus(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.uploadStatus(u.sub, id); }
  @Put('uploads/:id/chunks/:index') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B send one chunk (idempotent)' })
  chunk(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('index', ParseIntPipe) index: number, @Body() b: B) { ensureOrganizer(); return this.svc.putChunk(u.sub, id, index, b?.contentBase64); }
  @Post('uploads/:id/complete') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B assemble, verify hash and size, scan and store (repeat-safe)' })
  complete(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.completeUpload(u.sub, id, b ?? {}); }
  @Delete('uploads/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B abandon an upload and drop its chunks' })
  abort(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.abortUpload(u.sub, id); }

  @Get('doctors') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B My Doctors: private saved contacts with connection state and possible duplicates' })
  doctors(@CurrentUser() u: AuthUser, @Query('archived') a?: string) { ensureOrganizer(); return this.svc.listContacts(u.sub, a === 'true'); }
  @Post('doctors') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B save a practitioner or facility privately (never published, never matched)' })
  addDoctor(@CurrentUser() u: AuthUser, @Body() b: B) { ensureOrganizer(); return this.svc.createContact(u.sub, b); }
  @Get('doctors/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B contact with its documents count, personal appointments and link history' })
  doctor(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.contactDetail(u.sub, id); }
  @Patch('doctors/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B edit or archive a saved contact' })
  editDoctor(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.updateContact(u.sub, id, b); }
  @Delete('doctors/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B delete a private contact (its documents stay, unlinked)' })
  deleteDoctor(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.deleteContact(u.sub, id); }
  @Post('doctors/:id/connection-request') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B patient-initiated request to link a saved contact to a Kiorly provider; shares no history' })
  request(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.requestConnection(u.sub, id, b?.providerRef); }
  @Post('doctors/:id/connection-reverse') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B undo a request or a mistaken link; private history stays' })
  reverse(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.reverseConnection(u.sub, id); }
  @Post('doctors/:id/merge') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B merge a duplicate into another of your contacts (reversible)' })
  merge(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.merge(u.sub, id, b?.intoId); }
  @Post('doctors/:id/unmerge') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B undo a merge' })
  unmerge(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.unmerge(u.sub, id); }

  @Get('appointments') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B personal appointments (always labelled personal entries, never confirmed reservations)' })
  appts(@CurrentUser() u: AuthUser, @Query() q: B) { ensureOrganizer(); return this.svc.listAppts(u.sub, q); }
  @Post('appointments') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B add a personal appointment' })
  addAppt(@CurrentUser() u: AuthUser, @Body() b: B) { ensureOrganizer(); return this.svc.createAppt(u.sub, b); }
  @Patch('appointments/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B edit, cancel or mark done' })
  editAppt(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureOrganizer(); return this.svc.updateAppt(u.sub, id, b); }
  @Delete('appointments/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-B delete a personal appointment' })
  deleteAppt(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOrganizer(); return this.svc.deleteAppt(u.sub, id); }
}
