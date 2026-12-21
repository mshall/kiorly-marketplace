import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public, Roles, SuperAdminOnly, OPS_ROLES } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PassportV2AcquisitionService } from './acquisition.service';
import { PassportV2ConnectivityService } from './connectivity.service';
import { PASSPORT_OPS_SEATS } from './ops-console-core';
import { PassportV2OpsConsoleService } from './ops-console.service';
import { ensureG7 } from './passport-v2-g7-support';
import { PassportV2ToolkitService } from './toolkit.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const OpsSeats = () => Roles(...OPS_ROLES, ...PASSPORT_OPS_SEATS);

/** s22: low-bandwidth operation. The device keeps encrypted drafts; the server only re-authorises and de-duplicates what the device sends on reconnect. */
@ApiTags('passport-v2')
@Controller('me/passport-v2/connectivity')
export class PassportV2ConnectivityController {
  constructor(private readonly svc: PassportV2ConnectivityService) {}
  @Get('policy') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Safe action kinds, never-queued kinds, state labels in four languages and the never-assumed notice' })
  policy() { ensureG7('CONNECTIVITY'); return this.svc.policy(); }
  @Post('actions') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'On reconnect: re-check identity, assignment, permission, branch, consent and revision for one queued safe action; idempotent by key' })
  admit(@CurrentUser() u: AuthUser, @Body() b: B) { ensureG7('CONNECTIVITY'); return this.svc.admit(u, b ?? {}); }
  @Get('actions') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Your queued actions and their server-side outcomes' })
  list(@CurrentUser() u: AuthUser) { ensureG7('CONNECTIVITY'); return this.svc.list(u); }
  @Post('actions/:id/cancel') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Cancel a conflicted or pending queued action' })
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureG7('CONNECTIVITY'); return this.svc.cancel(u, id); }
}

@ApiTags('passport-v2')
@Controller('admin/passport-v2/connectivity')
export class PassportV2ConnectivityAdminController {
  constructor(private readonly svc: PassportV2ConnectivityService) {}
  @SuperAdminOnly() @Put('targets/:contextRef') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record a revision, closure or consent withdrawal for something queued actions may refer to (called by the owning product)' })
  touch(@CurrentUser() u: AuthUser, @Param('contextRef') ref: string, @Body() b: B) { ensureG7('CONNECTIVITY'); return this.svc.touchTarget(u, ref, { orgRef: b?.orgRef as string | null | undefined, branchRef: b?.branchRef as string | null | undefined, closed: b?.closed as boolean | undefined, consentRevoked: b?.consentRevoked as boolean | undefined, bump: b?.bump as boolean | undefined }); }
}

/** s23: Passport operations console inside the Control Center. Queue-scoped seats; no clinical access. */
@ApiTags('passport-v2')
@Controller('admin/passport-v2/ops-console')
export class PassportV2OpsConsoleController {
  constructor(private readonly svc: PassportV2OpsConsoleService) {}
  @OpsSeats() @Get('meta') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Queues this seat covers, action list and reason codes' })
  meta(@CurrentUser() u: AuthUser) { ensureG7('OPS_CONSOLE'); return this.svc.meta(u); }
  @OpsSeats() @Get('summary') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Open, at-risk and breached counts per queue inside your scope' })
  summary(@CurrentUser() u: AuthUser) { ensureG7('OPS_CONSOLE'); return this.svc.summary(u); }
  @OpsSeats() @Get('cases') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Cases in your queues and scope, most urgent first (safe summaries only)' })
  list(@CurrentUser() u: AuthUser, @Query() q: { queue?: string; state?: string; mine?: string }) { ensureG7('OPS_CONSOLE'); return this.svc.list(u, q); }
  @OpsSeats() @Post('cases') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Open a case from a coded reason and opaque references (idempotent by queue and sourceRef)' })
  open(@CurrentUser() u: AuthUser, @Body() b: B) { ensureG7('OPS_CONSOLE'); return this.svc.open(u, b ?? {}); }
  @OpsSeats() @Get('cases/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'One case with its history; out-of-scope cases answer 404' })
  get(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureG7('OPS_CONSOLE'); return this.svc.get(u, id); }
  @OpsSeats() @Post('cases/:id/actions/:action') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'CLAIM, RELEASE, REQUEST_EVIDENCE, EVIDENCE_RECEIVED, ESCALATE, RESOLVE, APPROVE_RESOLUTION or REOPEN; compare-and-set on expectedVersion' })
  act(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('action') action: string, @Body() b: B) { ensureG7('OPS_CONSOLE'); return this.svc.act(u, id, action, b ?? {}); }
  @OpsSeats() @Post('cases/:id/exceptional-access') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Request purpose-bound, expiring exceptional access (fresh MFA); a different person must review; nothing is served here' })
  request(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { ensureG7('OPS_CONSOLE'); return this.svc.requestAccess(u, id, b ?? {}); }
  @OpsSeats() @Post('exceptional-access/:accessId/:decision') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approve or reject a request (a different person, privacy or super seat, fresh MFA)' })
  decide(@CurrentUser() u: AuthUser, @Param('accessId') id: string, @Param('decision') d: string) { ensureG7('OPS_CONSOLE'); const x = d.toUpperCase(); if (x !== 'APPROVE' && x !== 'REJECT') throw badRequest('DECISION_INVALID', 'approve or reject'); return this.svc.decideAccess(u, id, x); }
}

/** s24: acquisition economics. */
@ApiTags('passport-v2')
@Controller('admin/passport-v2/acquisition')
export class PassportV2AcquisitionController {
  constructor(private readonly svc: PassportV2AcquisitionService) {}
  @SuperAdminOnly() @Post('events') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Ingest dimensioned acquisition events (pseudonymised on arrival; person mapping only when asserted verified)' })
  ingest(@CurrentUser() u: AuthUser, @Body() b: { events?: B[] }) { ensureG7('ACQUISITION'); return this.svc.ingest(u, b?.events ?? []); }
  @SuperAdminOnly() @Post('costs') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record a cost attributed to a product and channel' })
  cost(@CurrentUser() u: AuthUser, @Body() b: B) { ensureG7('ACQUISITION'); return this.svc.addCost(u, b ?? {}); }
  @OpsSeats() @Get('funnel') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Invitations, unique eligible recipients, activated, verified, active and first marketplace bookings by product, facility, branch, channel and cohort, with overlap against the channel sum' })
  funnel(@Query() q: { from?: string; to?: string; view?: string; groupBy?: string }) { ensureG7('ACQUISITION'); return this.svc.funnel(q); }
  @OpsSeats() @Get('attribution') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'First-touch, assist and conversion credit within a lag window' })
  attribution(@Query() q: { from?: string; to?: string; view?: string; lagDays?: string }) { ensureG7('ACQUISITION'); return this.svc.attribution(q); }
  @OpsSeats() @Get('unit-costs') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Invitation, activation, active-patient and first-booking unit costs; missing denominators are stated' })
  costs(@Query() q: { from?: string; to?: string; view?: string; product?: string }) { ensureG7('ACQUISITION'); return this.svc.costs(q); }
  @OpsSeats() @Get('usage') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Retention and multi-product use, aggregate and suppressed below ten' })
  usage(@Query() q: { from?: string; to?: string; view?: string; cohortMonth?: string }) { ensureG7('ACQUISITION'); return this.svc.usage(q); }
  @SuperAdminOnly() @Get('fixture') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Fixture demonstration: channel counts, rates, injected overlap and why their sum is not unique growth (in memory, TEST only)' })
  fixture(@CurrentUser() u: AuthUser) { ensureG7('ACQUISITION'); return this.svc.fixture(u); }
}

/** s25: provider growth toolkit, tenant scoped by the caller's own organization seat. */
@ApiTags('passport-v2')
@Controller('provider/passport-v2/toolkit/:orgRef')
export class PassportV2ToolkitController {
  constructor(private readonly svc: PassportV2ToolkitService) {}
  @Get('metrics') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Tenant metrics, each labelled MEASURED, ESTIMATED (formula and baseline) or UNAVAILABLE (reason)' })
  metrics(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Query() q: { from?: string; to?: string }) { ensureG7('TOOLKIT'); return this.svc.metrics(u, o, q); }
  @Post('records') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record a tenant counter or a timed sample (no patient identifiers)' })
  record(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Body() b: B) { ensureG7('TOOLKIT'); return this.svc.record(u, o, b ?? {}); }
  @Get('profile') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Branding and profile used by posters and the branded signup' })
  profile(@CurrentUser() u: AuthUser, @Param('orgRef') o: string) { ensureG7('TOOLKIT'); return this.svc.getProfile(u, o); }
  @Put('profile') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Save the organization display name, brand colour, languages and completeness fields' })
  saveProfile(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Body() b: B) { ensureG7('TOOLKIT'); return this.svc.saveProfile(u, o, b ?? {}); }
  @Get('join-codes') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Public join codes behind your posters' })
  codes(@CurrentUser() u: AuthUser, @Param('orgRef') o: string) { ensureG7('TOOLKIT'); return this.svc.listCodes(u, o); }
  @Post('join-codes') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create a public join code for a branch and language' })
  createCode(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Body() b: B) { ensureG7('TOOLKIT'); return this.svc.createCode(u, o, b ?? {}); }
  @Delete('join-codes/:code') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Revoke a join code; printed posters stop resolving' })
  revoke(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Param('code') c: string) { ensureG7('TOOLKIT'); return this.svc.revokeCode(u, o, c); }
  @Get('posters/:code') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Print-ready SVG poster in physical millimetres (A4, A5, CARD, DISPLAY) with scan quality check' })
  poster(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Param('code') c: string, @Query('size') size = 'A4') { ensureG7('TOOLKIT'); return this.svc.poster(u, o, c, size); }
  @Get('training') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Staff training modules in the chosen language' })
  training(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Query('locale') l = 'en') { ensureG7('TOOLKIT'); return this.svc.training(u, o, l); }
  @Post('copy-check') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Check invitation or poster copy for incentives or coercion' })
  copy(@CurrentUser() u: AuthUser, @Param('orgRef') o: string, @Body() b: { text?: string }) { ensureG7('TOOLKIT'); this.svc.training(u, o, 'en'); return this.svc.checkCopy(b?.text ?? ''); }
}

@ApiTags('passport-v2')
@Controller('public/passport-v2/join')
export class PassportV2JoinPublicController {
  constructor(private readonly svc: PassportV2ToolkitService) {}
  @Public() @Get(':code') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Branded signup context behind a poster QR (public organization and branch context only; redeems nothing)' })
  context(@Param('code') code: string) { ensureG7('TOOLKIT'); return this.svc.publicContext(code); }
}
