import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, OpsOnly, Public, SuperAdminOnly, type AuthUser } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { AvailabilityService } from './availability.service';
import { INTEREST_SERVICES } from './launch-interest';
import { InterestPreferencesService } from './interest-preferences.service';
import { CHANNELS, REGIONS } from './interest-preferences';
import { IsApiLocale } from '@kiorly/platform/common/locales';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

class AvailabilityDraftBody { @IsIn(['INTERNAL_TEST', 'INVESTOR_DEMO', 'PUBLIC_PRELAUNCH', 'LIVE']) mode!: string; @IsOptional() @IsString() @MaxLength(40) effectiveFrom?: string; @IsString() @MinLength(5) @MaxLength(500) note!: string }
class AvailabilityNoteBody { @IsString() @MinLength(5) @MaxLength(500) note!: string }
class RollbackBody { @IsInt() @Min(1) @Max(100000) toVersion!: number; @IsString() @MinLength(5) @MaxLength(500) note!: string }
class AvailabilityDecideBody { @IsBoolean() approve!: boolean; @IsOptional() @IsString() @MaxLength(500) note?: string }
class InterestBody {
  @IsString() @MaxLength(2) market!: string;
  @IsOptional() @IsIn([...INTEREST_SERVICES]) service?: string;
  @IsOptional() @IsString() @MaxLength(40) district?: string;
  @IsOptional() @IsIn(['LAUNCH', 'COVERAGE']) kind?: string;
  @IsString() @MaxLength(254) contact!: string;
  @IsBoolean() consent!: boolean;
  @IsOptional() @IsBoolean() marketingConsent?: boolean; // separate, optional tick; never required, never bundled
  @IsOptional() @IsApiLocale() locale?: string;
}
class LaunchNoticeBody { @IsOptional() @IsIn([...INTEREST_SERVICES]) service?: string; @IsOptional() @IsBoolean() dryRun?: boolean; @IsOptional() @IsIn(['TRANSACTIONAL', 'MARKETING']) messageClass?: 'TRANSACTIONAL' | 'MARKETING' }
class AvailabilityWithdrawBody { @IsString() @MinLength(16) @MaxLength(128) token!: string }

/** Public: the single authoritative availability decision. No internal reason codes. */
@ApiTags('availability')
@Controller()
export class AvailabilityPublicController {
  constructor(private readonly svc: AvailabilityService) {}

  @Public() @Get('availability/decision') @Header('Cache-Control', 'no-store') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'The one availability decision for a market (a market): state, bookingOpen, whether a provider count may be shown, the one public notice and the one local action' })
  async decision(@Query('market') market = 'EG', @Query('careType') careType?: string, @Query('district') district?: string, @Query('homeVisit') homeVisit?: string) {
    const ct = careType && /^[A-Z_]{3,20}$/.test(careType) ? careType : undefined; // closed shape; anything else is ignored
    const d = district && /^[A-Za-z0-9 _-]{2,40}$/.test(district) ? district : undefined;
    return this.svc.publicDecision(market, { careType: ct, district: d, homeVisit: homeVisit === 'true' });
  }

  @Public() @Post('launch-interest') @HttpCode(201) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Public: ask to be told once at launch (or to have a district covered). Explicit consent, a closed vocabulary, no medical data; idempotent; 429 RATE_LIMITED' })
  interest(@Body() b: InterestBody, @Req() req: { ip?: string }) { return this.svc.registerInterest(b, req.ip); }

  @Public() @Post('launch-interest/withdraw') @HttpCode(200) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Public: withdraw a launch-interest consent with the token returned at sign-up' })
  withdraw(@Body() b: AvailabilityWithdrawBody) { return this.svc.withdrawInterest(b.token); }
}

/** Ops console: readiness view and the audited configuration. Operations read; only a super administrator changes. */
@ApiTags('ops')
@Controller('admin/availability')
export class AvailabilityAdminController {
  constructor(private readonly svc: AvailabilityService) {}

  @OpsOnly() @Get(':market') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Readiness view: the decision with its internal reason codes, the version in force, the next scheduled change and the full version history' })
  readiness(@Param('market') market: string) { return this.svc.readiness(market); }

  @OpsOnly() @Get(':market/preview') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Preview the decision at a moment (approved versions only), e.g. to check a scheduled change before it takes effect' })
  preview(@Param('market') market: string, @Query('at') at?: string) {
    const when = at ? new Date(at) : new Date();
    if (Number.isNaN(when.getTime())) throw badRequest('INVALID_DATE', 'at is not a date');
    return this.svc.preview(market, when);
  }

  @OpsOnly() @Get(':market/interest') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'How many people are waiting, per service and district (counts only)' })
  interest(@Param('market') market: string) { return this.svc.interestCounts(market); }

  @SuperAdminOnly() @Post(':market/drafts') @HttpCode(201) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Draft a mode change with an optional effective date. A different super administrator must approve it' })
  draft(@CurrentUser() u: AuthUser, @Param('market') market: string, @Body() b: AvailabilityDraftBody) { return this.svc.createDraft(u.sub, market, b); }

  @SuperAdminOnly() @Post(':market/versions/:version/decision') @HttpCode(200) @ApiOkResponse(OBJ)
  decide(@CurrentUser() u: AuthUser, @Param('market') market: string, @Param('version') version: string, @Body() b: AvailabilityDecideBody) { return this.svc.decideDraft(u.sub, market, Number(version), b.approve, b.note); }

  @SuperAdminOnly() @Post(':market/rollback') @HttpCode(201) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Restore an earlier approved version as a new version. Narrowing applies at once; widening needs a second approver' })
  rollback(@CurrentUser() u: AuthUser, @Param('market') market: string, @Body() b: RollbackBody) { return this.svc.rollback(u.sub, market, b.toVersion, b.note); }

  @SuperAdminOnly() @Post(':market/launch-notices') @HttpCode(200) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Send the one-off launch notice to the people who asked (dryRun by default; only when the market is LIVE; transactional unless MARKETING, which reaches only people with the separate marketing consent). Wording is PROPOSED.' })
  launchNotices(@CurrentUser() u: AuthUser, @Param('market') market: string, @Body() b: LaunchNoticeBody) { return this.svc.sendLaunchNotices(u.sub, market, b); }

  @SuperAdminOnly() @Post(':market/pause') @HttpCode(201) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Emergency pause: new orders stop at once; existing records, refunds, support and affected bookings stay reachable' })
  pause(@CurrentUser() u: AuthUser, @Param('market') market: string, @Body() b: AvailabilityNoteBody) { return this.svc.pause(u.sub, market, b.note); }

  @SuperAdminOnly() @Post(':market/resume') @HttpCode(201) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Draft the end of a pause; a different super administrator approves it' })
  resume(@CurrentUser() u: AuthUser, @Param('market') market: string, @Body() b: AvailabilityNoteBody) { return this.svc.resume(u.sub, market, b.note); }
}

class InterestPrefsBody {
  @IsString() @MinLength(16) @MaxLength(128) token!: string;
  @IsOptional() @IsIn([...REGIONS]) region?: string;
  @IsOptional() @IsString() @MaxLength(40) district?: string;
  @IsOptional() @IsIn([...INTEREST_SERVICES]) service?: string;
  @IsOptional() @IsIn([...CHANNELS]) channel?: string;
  @IsOptional() @IsString() @MaxLength(254) altContact?: string;
}

/** Optional second step after a launch sign-up, and the aggregated demand view. */
@ApiTags('availability')
@Controller()
export class InterestPreferencesController {
  constructor(private readonly svc: InterestPreferencesService) {}

  @Public() @Post('launch-interest/preferences') @HttpCode(200) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Public, optional: region, district, broad service and preferred channel for a person who asked to be told at launch (identified by the withdrawal token). Closed vocabularies, no clinical data; never marketing consent' })
  save(@Body() b: InterestPrefsBody, @Req() req: { ip?: string }) { return this.svc.save(b, req.ip); }

  @OpsOnly() @Get('admin/availability/:market/demand') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Aggregated launch demand by region and service against verified supply; groups under five are folded and withheld' })
  demand(@Param('market') market: string) { return this.svc.demand(market); }
}
