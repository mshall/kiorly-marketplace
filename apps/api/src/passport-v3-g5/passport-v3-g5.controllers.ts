import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { PassportV3AppGrowthService } from './app-growth.service';
import { ensureV3G5 } from './passport-v3-g5-support';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = { events?: Record<string, unknown>[] };

/** s11 from the patient app: a signed-in app reports safe events about its own actor. Server derives account, person and staff marker. */
@ApiTags('passport-v3')
@Controller('me/passport-v3/app-growth')
export class PassportV3AppGrowthMeController {
  constructor(private readonly svc: PassportV3AppGrowthService) {}
  @Post('events') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Report safe app growth events (dictionary-typed, consent GRANTED only, pseudonymised, replay safe)' })
  events(@CurrentUser() u: AuthUser, @Body() b: B) { ensureV3G5(); return this.svc.ingestFromApp(u, b?.events ?? []); }
  @Post('opt-out') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Leave app growth measurement; what was stored for you is erased and direct care is unaffected' })
  optOut(@CurrentUser() u: AuthUser) { ensureV3G5(); return this.svc.optOutSelf(u); }
}

/** s11 Control Center view: Patient App & Marketplace Growth. */
@ApiTags('passport-v3')
@Controller('admin/passport-v3/app-growth')
export class PassportV3AppGrowthAdminController {
  constructor(private readonly svc: PassportV3AppGrowthService) {}
  @OpsOnly() @Get('dictionary') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The app growth event dictionary: allowed events, properties, origins and what is never collected' })
  dictionary() { ensureV3G5(); return this.svc.dictionary(); }
  @OpsOnly() @Get('view') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Patient App & Marketplace Growth: funnel, retention, connections, opt-in, first bookings, incremental cost; small cells suppressed, exclusions and attribution confidence stated' })
  view(@Query() q: { from?: string; to?: string; view?: string; market?: string }) { ensureV3G5(); return this.svc.view(q); }
  @SuperAdminOnly() @Post('events') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Server-side facts (web landing, store click, bookings, relationships, cohorts) from the systems that own them' })
  events(@CurrentUser() u: AuthUser, @Body() b: B) { ensureV3G5(); return this.svc.ingestFromServer(u, b?.events ?? []); }
}
