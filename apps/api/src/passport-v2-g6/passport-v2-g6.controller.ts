import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, Public, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { ensureG6 } from './passport-v2-g6-flags';
import { PassportGeoService } from './geo.service';
import { PassportSearchService } from './search.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type Body_ = Record<string, unknown>;

/** Public surface. Search text travels in the body (POST) so what a person typed never lands in a URL, a proxy or an access log. Nothing here stores a location. */
@ApiTags('passport-v2-g6')
@Controller('public/passport-v2')
export class PassportV2G6PublicController {
  constructor(private readonly geo: PassportGeoService, private readonly search: PassportSearchService) {}

  @Public() @Post('search') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Search approved public projections: Arabic, English, French, Spanish; transparent deterministic ranking; sponsorship labelled; zero-result alternatives' })
  query(@Body() b: Body_) { ensureG6('SEARCH'); return this.search.query(b ?? {}); }

  @Public() @Get('geography/units') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Geography directory for a market (names and hierarchy only, never polygons)' })
  units(@Query('market') market?: string, @Query('level') level?: string) { ensureG6('GEOGRAPHY'); if (!market) throw badRequest('MARKET_INVALID', 'market is required'); return this.geo.publicUnits(market, level); }

  @Public() @Post('geography/eligibility') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Nearest eligible facility for a service and location (exact, approximate or manual unit). The location is used for this answer only and is never stored or echoed' })
  eligibility(@Body() b: Body_) { ensureG6('GEOGRAPHY'); return this.geo.eligibility(b ?? {}); }
}

/** Control Center. Sits under the already classified admin/passport-scale prefix. Reads: ops roles inside authorized markets. Writes: super admin seats. */
@ApiTags('passport-v2-g6')
@Controller('admin/passport-scale/v2')
export class PassportV2G6AdminController {
  constructor(private readonly geo: PassportGeoService, private readonly search: PassportSearchService) {}

  // ───────── s19 geography ─────────
  @OpsOnly() @Get('geography/units') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Geography units in force at a date (versioned)' })
  units(@CurrentUser() u: AuthUser, @Query() q: { market?: string; level?: string; asOf?: string }) { ensureG6('GEOGRAPHY'); return this.geo.listUnits(u, q); }

  @SuperAdminOnly() @Post('geography/units') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create a unit or a new version of one (names, polygon, postal codes); the previous version stays answerable' })
  saveUnit(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureG6('GEOGRAPHY'); return this.geo.upsertUnit(u, b ?? {}); }

  @OpsOnly() @Get('geography/zones') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Coverage zones in force and their overlaps' })
  zones(@CurrentUser() u: AuthUser, @Query() q: { market?: string; service?: string }) { ensureG6('GEOGRAPHY'); return this.geo.listZones(u, q); }

  @SuperAdminOnly() @Post('geography/zones') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create a coverage zone or a new version (dryRun true previews overlaps and the effect on existing bookings, writes nothing)' })
  saveZone(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureG6('GEOGRAPHY'); return this.geo.saveZone(u, b ?? {}); }

  @SuperAdminOnly() @Post('geography/zones/:id/retire') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Retire the zone version in force; existing bookings are honoured and listed for review' })
  retire(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { reason?: string }) { ensureG6('GEOGRAPHY'); return this.geo.retireZone(u, id, b?.reason ?? ''); }

  @SuperAdminOnly() @Post('geography/pins') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Pin the zone version, fee and eligibility a booking was confirmed under (synthetic in TEST; the booking module calls the same service method)' })
  pin(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureG6('GEOGRAPHY'); return this.geo.pinBooking(u.sub, b ?? {}); }

  @OpsOnly() @Get('geography/pins/:bookingRef/recheck') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'What a reschedule would mean under the zone version in force now (changes nothing)' })
  recheck(@CurrentUser() u: AuthUser, @Param('bookingRef') ref: string) { ensureG6('GEOGRAPHY'); return this.geo.recheck(u, ref); }

  @SuperAdminOnly() @Post('geography/pins/purge') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Remove the stored location cell of expired pins (retention)' })
  purge(@CurrentUser() u: AuthUser) { ensureG6('GEOGRAPHY'); return this.geo.purgeExpiredPins(u); }

  @OpsOnly() @Get('geography/dashboard') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Bookings by administrative unit and service: k-suppressed, no coordinates, no addresses' })
  dashboard(@CurrentUser() u: AuthUser, @Query() q: { market?: string }) { ensureG6('GEOGRAPHY'); return this.geo.coverageDashboard(u, q); }

  // ───────── s20 search readiness ─────────
  @OpsOnly() @Get('search/projections') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Public projections by approval state' })
  projections(@CurrentUser() u: AuthUser, @Query() q: { market?: string; state?: string }) { ensureG6('SEARCH'); return this.search.list(u, q); }

  @SuperAdminOnly() @Post('search/projections') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Submit a public projection (allowlisted fields only); a second person approves' })
  submit(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureG6('SEARCH'); return this.search.submit(u, b); }

  @SuperAdminOnly() @Post('search/projections/:id/approve') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approve pending content (never the submitter)' })
  approve(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureG6('SEARCH'); return this.search.approve(u, id); }

  @SuperAdminOnly() @Post('search/projections/:id/reject') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Reject pending content' })
  reject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { reason?: string }) { ensureG6('SEARCH'); return this.search.reject(u, id, b?.reason ?? ''); }

  @SuperAdminOnly() @Post('search/projections/:id/withdraw') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Take a projection off search at once (one person)' })
  withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { reason?: string }) { ensureG6('SEARCH'); return this.search.withdraw(u, id, b?.reason ?? ''); }

  @SuperAdminOnly() @Post('search/credentials') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Apply a credential withdrawal or expiry, or unpublish a listing, at once' })
  credential(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureG6('SEARCH'); return this.search.setCredential(u, b ?? {}); }

  @OpsOnly() @Get('search/index') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Index version, size, excluded projections with reasons, invalidation log head' })
  indexStatus() { ensureG6('SEARCH'); return this.search.indexStatus(); }

  @SuperAdminOnly() @Post('search/index/rebuild') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Rebuild the index now' })
  rebuild(@CurrentUser() u: AuthUser) { ensureG6('SEARCH'); return this.search.rebuild(u); }

  @SuperAdminOnly() @Post('search/evaluation') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Run the labeled-query evaluation: relevance, empty-result rate and latency by locale (fixtures, or a supplied reviewed set against the live index)' })
  evaluate(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureG6('SEARCH'); return this.search.runEvaluation(u, b ?? {}); }

  @OpsOnly() @Get('search/evaluation/latest') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Latest stored evaluation run' })
  latest() { ensureG6('SEARCH'); return this.search.latestEvaluation(); }
}
