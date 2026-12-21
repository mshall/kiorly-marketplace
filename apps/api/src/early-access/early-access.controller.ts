import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { passportScaleEnsureOn as ensureOn } from '../passport-scale/passport-scale-public';
import { EarlyAccessService } from './early-access.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type Req_ = { headers: Record<string, string | undefined> };
const need = (v: string | undefined, name: string) => { if (!v || v.length < 20 || v.length > 120) throw badRequest('TOKEN_REQUIRED', `${name} is required`); return v; };

/** V7-H s12 public surface. Secrets travel in headers, never in a URL or a query string. Gated by the existing waitlist switch (PASSPORT_MARKET_WAITLIST_ENABLED). */
@ApiTags('early-access')
@Controller('public/early-access')
export class EarlyAccessPublicController {
  constructor(private readonly svc: EarlyAccessService) {}

  @Public() @Get('area-status') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Aggregated, opted-in readiness for a city or area (small cohorts suppressed, never a date or a position)' })
  area(@Query('market') market?: string, @Query('city') city?: string, @Query('area') area?: string) {
    ensureOn('WAITLIST'); if (!market || !/^[A-Za-z]{2}$/.test(market) || !city) throw badRequest('PLACE_REQUIRED', 'market and city are required'); return this.svc.area(market, city, area);
  }

  @Public() @Get('entries/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Your enrolment, your three separate choices and the real area status (header x-waitlist-token)' })
  mine(@Param('id') id: string, @Req() req: Req_) { ensureOn('WAITLIST'); return this.svc.mine(id, need(req.headers['x-waitlist-token'], 'The manage token')); }

  @Public() @Patch('entries/:id/preferences') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Change beta interest, area notice and marketing, each on its own' })
  prefs(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() req: Req_) { ensureOn('WAITLIST'); return this.svc.setPrefs(id, need(req.headers['x-waitlist-token'], 'The manage token'), body ?? {}); }

  @Public() @Get('invites/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'What an invited person sees (header x-invite-token)' })
  peek(@Param('id') id: string, @Req() req: Req_) { ensureOn('WAITLIST'); return this.svc.peek(id, need(req.headers['x-invite-token'], 'The invitation token')); }

  @Public() @Post('invites/:id/accept') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Accept a referral invitation (grants nothing)' })
  accept(@Param('id') id: string, @Req() req: Req_) { ensureOn('WAITLIST'); return this.svc.accept(id, need(req.headers['x-invite-token'], 'The invitation token')); }

  @Public() @Post('invites/:id/decline') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Decline an invitation' })
  decline(@Param('id') id: string, @Req() req: Req_) { ensureOn('WAITLIST'); return this.svc.decline(id, need(req.headers['x-invite-token'], 'The invitation token')); }
}

/** The signed-in person's own invitations (user-initiated only). */
@ApiTags('early-access')
@Controller('me/early-access/invites')
export class EarlyAccessMeController {
  constructor(private readonly svc: EarlyAccessService) {}

  @Post() @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Invite family, a friend, my doctor, or request a provider (TEST sink only; a referral, never a record permission)' })
  create(@CurrentUser() u: AuthUser, @Body() body: Record<string, unknown>) { ensureOn('WAITLIST'); return this.svc.createInvite(u, body ?? {}); }

  @Get() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'My invitations and their status' })
  list(@CurrentUser() u: AuthUser) { ensureOn('WAITLIST'); return this.svc.myInvites(u); }

  @Post(':id/revoke') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Withdraw an invitation I sent' })
  revoke(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOn('WAITLIST'); return this.svc.revoke(u, id); }
}
