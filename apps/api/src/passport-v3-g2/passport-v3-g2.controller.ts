import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { ensureV3G2 } from './passport-v3-g2-flags';
import { PassportV3G2Service } from './passport-v3-g2.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type Body_ = Record<string, unknown>;
type Q = { market?: string; city?: string; district?: string; build?: string };

/**
 * Patient side. The person is the server-derived subject. Nothing here confers entitlement: a visible tab or card never opens a service, and the booking and payment paths recheck eligibility.
 * Personal answers (subscriptions, card state) are never cached by a shared cache.
 */
@ApiTags('passport-v3-g2')
@Controller('me/passport-v3')
export class PassportV3G2PatientController {
  constructor(private readonly svc: PassportV3G2Service) {}

  @Get('navigation') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Tabs, Home card and Discover availability for this person and place at this stage (safe default when configuration cannot be trusted)' })
  navigation(@CurrentUser() u: AuthUser, @Query() q: Q) { ensureV3G2('NAVIGATION'); return this.svc.navigation(u, q); }

  @Post('home-card/dismiss') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Dismiss the Home coming-soon card (frequency limited)' })
  dismiss(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureV3G2('NAVIGATION'); return this.svc.dismissCard(u, b ?? {}); }

  @Get('coming-soon') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Service areas with their honest availability here, and my own entries' })
  overview(@CurrentUser() u: AuthUser, @Query() q: Q) { ensureV3G2('COMING_SOON'); return this.svc.overview(u, q); }

  @Post('coming-soon/subscriptions') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Notify me / join early access for one place and service (one record per scope; repeat requests update it)' })
  join(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureV3G2('COMING_SOON'); return this.svc.join(u, b ?? {}); }

  @Patch('coming-soon/subscriptions/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Change interests, place, kind or the separate marketing choice' })
  edit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Body_) { ensureV3G2('COMING_SOON'); return this.svc.edit(u, id, b ?? {}); }

  @Post('coming-soon/subscriptions/:id/verify') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Complete a pending verification once the contact is verified' })
  verify(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureV3G2('COMING_SOON'); return this.svc.verify(u, id); }

  @Delete('coming-soon/subscriptions/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Withdraw: effective before the next delivery decision' })
  withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureV3G2('COMING_SOON'); return this.svc.withdraw(u, id); }

  @Post('coming-soon/withdraw-all') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Withdraw every entry and suppress all further notices' })
  withdrawAll(@CurrentUser() u: AuthUser) { ensureV3G2('COMING_SOON'); return this.svc.withdrawAll(u); }
}

/** Control Center. Under the already classified admin/passport-scale prefix. Reads: ops roles. Writes: super admin seats. */
@ApiTags('passport-v3-g2')
@Controller('admin/passport-scale/v3/g2')
export class PassportV3G2AdminController {
  constructor(private readonly svc: PassportV3G2Service) {}

  @OpsOnly() @Get('settings') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Teaser and fifth-tab placement settings for a market' })
  settings(@Query('market') market?: string) { ensureV3G2('NAVIGATION'); if (!market) throw badRequest('MARKET_INVALID', 'market is required'); return this.svc.listSettings(market); }

  @SuperAdminOnly() @Put('settings') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Set the teaser shown while nothing is live, or the Discover tab placement (service "*"); versioned, reason required, audited' })
  setSetting(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureV3G2('NAVIGATION'); return this.svc.setSetting(u, b ?? {}); }

  @OpsOnly() @Get('coming-soon/stats') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Entries per place, service and status (small counts suppressed)' })
  stats(@Query('market') market?: string) { ensureV3G2('COMING_SOON'); if (!market) throw badRequest('MARKET_INVALID', 'market is required'); return this.svc.stats(market); }

  @SuperAdminOnly() @Post('coming-soon/invite') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Invite early-access entries of an invite-only or beta scope' })
  invite(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureV3G2('COMING_SOON'); return this.svc.invite(u, b ?? {}); }

  @SuperAdminOnly() @Post('coming-soon/dispatch') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Decide a notice now (withdrawal, suppression, verification, place and eligibility read immediately before); deliver:true writes to the TEST SINK only' })
  dispatch(@CurrentUser() u: AuthUser, @Body() b: Body_) { ensureV3G2('COMING_SOON'); return this.svc.dispatch(u, b ?? {}); }
}
