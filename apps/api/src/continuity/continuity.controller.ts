import { applyDecorators, Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiForbiddenResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags, ApiTooManyRequestsResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser, Public, Roles } from '@kiorly/platform/common/auth';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { ContinuityService } from './continuity.service';
import { HandoffService } from './handoff.service';
import { RecallService } from './recall.service';
import { RECALL_KINDS } from './recall.core';
import { STAGES } from './handoff.core';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const LIST = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } } as const;
const OPS = ['ops_admin', 'super_admin'];
const PARTNER_SIGNED = () => applyDecorators(
  ApiHeader({ name: 'X-Kiorly-Client-Key', required: true, description: 'Partner client key (Clinic: the Clinic key; Pharmacy, Lab, Radiology, Dental: the registered client key)' }),
  ApiHeader({ name: 'X-Kiorly-Timestamp', required: true, description: 'Unix milliseconds, within 5 minutes of the server clock' }),
  ApiHeader({ name: 'X-Kiorly-Nonce', required: true, description: 'One-time value; a replay is 401' }),
  ApiHeader({ name: 'X-Kiorly-Signature', required: true, description: 'Kiorly request HMAC over method, path (query excluded) and body hash' }),
  ApiHeader({ name: 'X-Kiorly-Org-Ref', required: false, description: 'Clinic: the tenant id (required). Others: optional centre reference' }),
  ApiUnauthorizedResponse({ description: 'Unsigned, unknown key, wrong secret, stale or replayed signature' }),
  ApiForbiddenResponse({ description: 'PARTNER_ORG_MISMATCH: another organisation was named' }),
  ApiTooManyRequestsResponse({ description: 'PARTNER_RATE_LIMITED, with Retry-After' }),
);

export class ContinuityActingQuery {
  @IsOptional() @IsString() @MaxLength(64) dependantId?: string;
  @IsOptional() @IsString() @MaxLength(64) grantId?: string;
}
export class ContinuityScopesBody { @IsArray() @ArrayMaxSize(8) @IsString({ each: true }) scopes!: string[] }
export class ContinuityShareBody {
  @IsOptional() @IsString() @MaxLength(64) dependantId?: string;
  @IsIn(['PERSON', 'ORGANISATION']) recipientKind!: 'PERSON' | 'ORGANISATION';
  @IsString() @MaxLength(64) recipient!: string;
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) recordIds!: string[];
  @IsInt() @Min(1) @Max(90) days!: number;
  @IsString() @MaxLength(32) purpose!: string;
}
export class ContinuityOptOutBody { @IsString() @MaxLength(16) kind!: string; @IsBoolean() optedOut!: boolean }
export class ContinuityPatientStepBody { @IsString() @MaxLength(24) state!: string }
export class ContinuityHandoffEventBody {
  @IsIn(STAGES as unknown as string[]) stage!: string;
  @IsOptional() @IsInt() @Min(1) @Max(99) version?: number;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9:_-]{3,80}$/) eventId?: string;
  @IsOptional() @IsBoolean() failed?: boolean;
  @IsOptional() @IsBoolean() partnerUnavailable?: boolean;
  @IsOptional() @IsISO8601() at?: string;
}
export class ContinuityResolveBody { @IsString() @MaxLength(40) resolution!: string }
export class ContinuityInstructBody {
  @IsString() @MaxLength(80) sub!: string;
  @IsOptional() @IsString() @MaxLength(64) dependantId?: string;
  @IsIn(RECALL_KINDS as unknown as string[]) kind!: string;
  @IsISO8601() dueAt!: string;
  @IsString() @MaxLength(80) approvalRef!: string;
  @IsOptional() @IsString() @MaxLength(80) sourceRef?: string;
}

@ApiTags('continuity')
@Controller('me/continuity')
export class ContinuityPatientController {
  constructor(private readonly svc: ContinuityService, private readonly recalls: RecallService) {}

  @Get('timeline') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'One chronological view of the active person (self, dependant or delegated owner): source, status, version, time, next action (kiorly.continuity)' })
  timeline(@CurrentUser() u: AuthUser, @Query() q: ContinuityActingQuery, @Query('categories') categories?: string) { return this.svc.timeline(u.sub, { ...q, categories: categories ? categories.split(',').slice(0, 8) : undefined }); }

  @Get('delegations') @ApiOkResponse(OBJ) delegations(@CurrentUser() u: AuthUser) { return this.svc.delegations(u.sub); }
  @Put('delegations/:id/scopes') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The owner sets which record categories a delegate may read; takes effect on the delegate\'s next request' })
  scopes(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ContinuityScopesBody) { return this.svc.setScopes(u.sub, id, b.scopes); }
  @Delete('delegations/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Revoke at once (owner or member); the next protected request of the member is refused' })
  revoke(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.revokeDelegation(u.sub, id); }

  @Post('shares') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Share named records with a person or an organisation until an expiry (max 90 days)' })
  share(@CurrentUser() u: AuthUser, @Body() b: ContinuityShareBody) { return this.svc.createShare(u.sub, { dependantId: b.dependantId, recipientKind: b.recipientKind, recipient: b.recipient, recordIds: b.recordIds, days: b.days, purpose: b.purpose }); }
  @Get('shares') @ApiOkResponse(LIST) shares(@CurrentUser() u: AuthUser) { return this.svc.shares(u.sub); }
  @Delete('shares/:id') @ApiOkResponse(OBJ) unshare(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.revokeShare(u.sub, id); }
  @Get('shared-with-me') @ApiOkResponse(LIST) sharedWithMe(@CurrentUser() u: AuthUser) { return this.svc.sharedWithMe(u.sub); }
  @Get('shared-with-me/:id') @ApiOkResponse(OBJ) viewShared(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.viewShared(u.sub, id); }
  @Get('access-history') @ApiOkResponse(LIST) @ApiOperation({ summary: 'Who looked at this person\'s records, in which role, allowed or refused' })
  history(@CurrentUser() u: AuthUser, @Query() q: ContinuityActingQuery) { return this.svc.accessHistory(u.sub, q); }

  @Get('recall-preferences') @ApiOkResponse(OBJ) prefs(@CurrentUser() u: AuthUser) { return this.recalls.prefs(u.sub); }
  @Put('recall-preferences') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Opt out of (or back into) all reminders or one type; honoured before anything is queued' })
  setPrefs(@CurrentUser() u: AuthUser, @Body() b: ContinuityOptOutBody) { return this.recalls.setOptOut(u.sub, b.kind, b.optedOut); }
  @Get('recalls') @ApiOkResponse(LIST) recallsList(@CurrentUser() u: AuthUser) { return this.recalls.mine(u.sub); }
  @Post('recalls/:id/step') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Decline, or mark done elsewhere: ends the reminders for this step' })
  step(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ContinuityPatientStepBody) { return this.recalls.patientStep(u.sub, id, b.state); }
}

@ApiTags('ops')
@Roles(...OPS)
@Controller('admin/continuity')
export class ContinuityOpsController {
  constructor(private readonly handoffs: HandoffService, private readonly recalls: RecallService) {}

  @Get('exceptions') @ApiOkResponse(LIST) @ApiOperation({ summary: 'Recoverable exception queue: missing events, unavailable partners, overdue handoffs, unreviewed or amended results. Ids and codes only.' })
  queue(@Query('status') status?: string, @Query('ownerRole') ownerRole?: string) { return this.handoffs.queue({ status, ownerRole }); }
  @Post('scan') @HttpCode(200) @ApiOkResponse(OBJ) scan() { return this.handoffs.scan(); }
  @Post('exceptions/:id/claim') @HttpCode(200) @ApiOkResponse(OBJ) claim(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.handoffs.claim(u.sub, id); }
  @Post('exceptions/:id/replay') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Safe replay of a failed patient notification (same message, same dedupe key, capped)' })
  replay(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.handoffs.replay(u.sub, id); }
  @Post('exceptions/:id/resolve') @HttpCode(200) @ApiOkResponse(OBJ) resolve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ContinuityResolveBody) { return this.handoffs.resolve(u.sub, id, b.resolution); }
  @Post('handoffs/:ref/events') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record an event for the responsible team (accepted, doctor reviewed, follow-up done, partner unavailable). Idempotent per stage and version.' })
  event(@CurrentUser() u: AuthUser, @Param('ref') ref: string, @Body() b: ContinuityHandoffEventBody) { return this.handoffs.recordEvent(u.sub, ref, b); }
  @Get('handoffs/tracking') @ApiOkResponse(LIST) @ApiOperation({ summary: 'Open handoffs with sender, recipient, state, accountable owner, elapsed time, last confirmed update and the safe corrective actions (ids and codes only)' })
  tracking(@Query('health') health?: string, @Query('kind') kind?: string, @Query('limit') limit?: string) { return this.handoffs.tracking({ health, kind: kind === 'lab' || kind === 'img' ? kind : undefined, limit: limit ? Number(limit) : undefined }); }
  @Get('completion') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Completion per required step, lab and imaging chains' })
  completion() { return this.handoffs.completion(); }
  @Post('recall-instructions') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Register a clinician-approved recall (repeat care, vaccination, follow-up); an approval reference is mandatory' })
  instruct(@CurrentUser() u: AuthUser, @Body() b: ContinuityInstructBody) { return this.recalls.instruct(u.sub, b); }
  @Post('recalls/run') @HttpCode(200) @ApiOkResponse(OBJ) runRecalls() { return this.recalls.run(); }
}

/**
 * Depth Master 06.05 partner read: a provider organisation named as the recipient of a patient's share reads exactly the shared records while the share is active.
 * Same signed-request contract as the Health Passport partner routes (X-Kiorly-Client-Key, -Timestamp, -Nonce, -Signature over method, path and body hash; one-time nonce;
 * rate limited). The organisation is the authenticated one, never a value in the request. Flag kiorly.continuity (launch-locked, OFF): 404 while it is off.
 */
@ApiTags('partner')
@Controller('partner/continuity')
export class ContinuityPartnerController {
  constructor(private readonly svc: ContinuityService, private readonly auth: PassportPartnerAuthService) {}

  private async orgs(req: PassportPartnerReq) {
    const a = await this.auth.authenticate(req, { tenantOrgRef: true });
    return { org: a.orgRef, refs: [a.orgRef, ...(a.tenantOrgRef ? [a.tenantOrgRef] : [])] };
  }

  @Public() @Get('shares') @ApiOkResponse(LIST) @PARTNER_SIGNED()
  @ApiOperation({ summary: 'Active shares naming the signed partner organisation as recipient (ids, purpose, record count, expiry; no content)' })
  async shares(@Req() req: PassportPartnerReq) { const o = await this.orgs(req); return this.svc.partnerShares(o.refs); }

  @Public() @Get('shares/:id') @ApiOkResponse(OBJ) @PARTNER_SIGNED()
  @ApiOperation({ summary: 'The records named in one share, at their latest version, while it is active. Revoked, expired or another organisation\'s share is 404 SHARE_NOT_FOUND; every read is in the patient\'s access history' })
  async view(@Req() req: PassportPartnerReq, @Param('id') id: string) { const o = await this.orgs(req); return this.svc.partnerViewShared(o.refs, o.org, id); }
}
