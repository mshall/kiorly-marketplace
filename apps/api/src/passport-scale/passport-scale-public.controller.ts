import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PassportGrowthService } from './growth.service';
import { PassportLaunchService } from './launch.service';
import { ensureOn } from './passport-scale-support';
import { GateQuery } from './passport-scale.dto';
import type { Audience, GateAction } from './launch-core';
import { PassportWaitlistService } from './waitlist.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const tokenOf = (t?: string) => { if (!t || t.length < 20 || t.length > 100) throw badRequest('TOKEN_REQUIRED', 'The manage token is required'); return t; };

/**
 * Public surface of the market waitlist and the launch gate. No account is needed to join: the person receives a manage token once, and only a hash of it is kept.
 * The token travels in a header, never in a URL.
 */
@ApiTags('passport-scale')
@Controller('public/passport')
export class PassportScalePublicController {
  constructor(private readonly waitlist: PassportWaitlistService, private readonly launch: PassportLaunchService) {}

  @Public() @Get('waitlist/options') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Cities, areas, broad service interests, channels, languages and the current notice version for a market' })
  options(@Query('market') market?: string) { ensureOn('WAITLIST'); if (!market || !/^[A-Za-z]{2}$/.test(market)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code'); return this.waitlist.cities(market); }

  @Public() @Post('waitlist') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Join the voluntary market waitlist (city, area, broad interests, channel, language, explicit consent)' })
  join(@Body() body: Record<string, unknown>, @Req() req: { ip?: string; headers: Record<string, string | string[] | undefined> }) { ensureOn('WAITLIST'); return this.waitlist.join(body ?? {}, req.ip ?? 'unknown'); }

  @Public() @Get('waitlist/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'See your entry (header x-waitlist-token)' })
  get(@Param('id') id: string, @Req() req: { headers: Record<string, string | undefined> }) { ensureOn('WAITLIST'); return this.waitlist.get(id, tokenOf(req.headers['x-waitlist-token'])); }

  @Public() @Patch('waitlist/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Edit city, area, interests or language' })
  edit(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() req: { headers: Record<string, string | undefined> }) { ensureOn('WAITLIST'); return this.waitlist.edit(id, tokenOf(req.headers['x-waitlist-token']), body ?? {}); }

  @Public() @Post('waitlist/:id/unsubscribe') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Unsubscribe at once (suppressed before any delivery)' })
  unsubscribe(@Param('id') id: string, @Req() req: { headers: Record<string, string | undefined> }) { ensureOn('WAITLIST'); return this.waitlist.unsubscribe(id, tokenOf(req.headers['x-waitlist-token'])); }

  @Public() @Delete('waitlist/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Delete your entry and its contact' })
  remove(@Param('id') id: string, @Req() req: { headers: Record<string, string | undefined> }) { ensureOn('WAITLIST'); return this.waitlist.remove(id, tokenOf(req.headers['x-waitlist-token'])); }

  @Public() @Get('launch/gate') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Whether discovery is open for a place, specialty and audience (answers only allowed, state and the cache epoch)' })
  async gate(@Query() q: GateQuery) {
    ensureOn('LAUNCH');
    const g = await this.launch.gate(q, (q.action ?? 'LISTING_DISCOVERY') as GateAction, (q.audience ?? 'PUBLIC') as Audience);
    return { allowed: g.allowed, state: g.state, action: g.action, epoch: g.epoch, obligationsAlwaysOpen: ['PROVIDER_DIRECT_OPERATION', 'EXISTING_BOOKING_SERVICE', 'APPOINTMENT_RECOVERY', 'RECORDS_ACCESS', 'SUPPORT', 'REFUND'] };
  }
}

/** The signed-in person's own opt-out from growth measurement. */
@ApiTags('passport-scale')
@Controller('me/passport/analytics')
export class PassportScaleMeController {
  constructor(private readonly growth: PassportGrowthService) {}
  @Post('opt-out') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Opt out of growth measurement; events already stored for you are erased' })
  optOut(@CurrentUser() u: AuthUser) { ensureOn('GROWTH'); return this.growth.optOutSelf(u); }
}
