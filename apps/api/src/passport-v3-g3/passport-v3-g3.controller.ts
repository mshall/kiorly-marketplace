import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles, SuperAdminOnly, OPS_ROLES } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { COMMERCE_MODULES, CORE_MODULES, DECISION_TABLE, MARKET_MODES, RESTRICTIONS, VISIBILITIES } from './visibility-core';
import { AppControlService } from './app-control.service';
import { PassportV3G3Guard } from './passport-v3-g3-flags';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The app side. The client says where it is and what build it is; the server derives market, cohort and audience from the signed session. */
@ApiTags('passport-v3')
@UseGuards(PassportV3G3Guard)
@Controller('me/passport-v2/app-control')
export class AppControlMeController {
  constructor(private readonly svc: AppControlService) {}
  @Get('config') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Module visibility decisions for this person, platform and build, with config version, checksum and bounded cache age. Visibility is never entitlement' })
  config(@CurrentUser() u: AuthUser, @Query() q: B) { return this.svc.clientConfig(u, q); }
  @Post('recheck') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Server verdict for one sensitive action or link before it is rendered or executed; never performs the action' })
  recheck(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.recheck(u, b ?? {}); }
  @Get('marketplace/participation') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Your own Marketplace choices per region and service' })
  mine(@CurrentUser() u: AuthUser) { return this.svc.myParticipation(u); }
  @Post('marketplace/terms') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Show the current terms for one region and service (records that they were shown)' })
  terms(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.showTerms(u, str(b?.region).toUpperCase(), str(b?.service).toLowerCase(), str(b?.district).toLowerCase()); }
  @Post('marketplace/opt-in') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Choose to participate: verified identity, current terms accepted, only missing fields supplied. Automatic enrolment is refused' })
  optIn(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.optIn(u, b ?? {}); }
  @Post('marketplace/decline') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Decline; direct care is unaffected' })
  decline(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.decline(u, str(b?.region).toUpperCase(), str(b?.service).toLowerCase()); }
  @Post('marketplace/withdraw') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Withdraw; existing bookings, records and statements are unaffected' })
  withdraw(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.withdraw(u, str(b?.region).toUpperCase(), str(b?.service).toLowerCase()); }
}

@ApiTags('passport-v3')
@UseGuards(PassportV3G3Guard)
@Controller('admin/passport-v2/app-control')
export class AppControlAdminController {
  constructor(private readonly svc: AppControlService) {}
  @Roles(...OPS_ROLES) @Get('decision-table') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The single documented table mapping module visibility to market modes, audience and commerce' })
  table() { return { visibilities: VISIBILITIES, restrictions: RESTRICTIONS, marketModes: MARKET_MODES, coreModules: CORE_MODULES, commerceModules: COMMERCE_MODULES, table: DECISION_TABLE }; }
  @Roles(...OPS_ROLES) @Get('versions') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Configuration versions of this environment, newest first' })
  versions() { return this.svc.list(); }
  @Roles(...OPS_ROLES) @Get('audit') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Append-only audit of configuration changes' })
  audit(@Query('limit') limit?: string) { return this.svc.audit(Number(limit) || 100); }
  @Roles(...OPS_ROLES) @Post('preview') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Dry run on a synthetic population: impacted count, version diff, personas, approval need. Writes nothing but an audit line' })
  preview(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.preview(u, b ?? {}); }
  @Roles(...OPS_ROLES) @Post('versions') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Propose a version (owner, reason, effective time, expiry). Widening needs a second person; narrowing is applied at once' })
  propose(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.propose(u, b ?? {}); }
  @SuperAdminOnly() @Post('versions/:id/:decision') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approve or reject a pending version (a different person than the maker)' })
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('decision') d: string, @Body() b: B) { const x = d.toUpperCase(); if (x !== 'APPROVE' && x !== 'REJECT') throw badRequest('DECISION_INVALID', 'approve or reject'); return this.svc.decide(u, id, x, str(b?.note) || undefined); }
  @Roles(...OPS_ROLES) @Post('kill') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Kill switch: stops new commerce and hides the named optional modules at once. Core care access and obligations stay open' })
  kill(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.kill(u, b ?? {}); }
  @Roles(...OPS_ROLES) @Post('rollback/:version') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Restore an earlier approved version as a new, higher version' })
  rollback(@CurrentUser() u: AuthUser, @Param('version', ParseIntPipe) v: number, @Body() b: B) { return this.svc.rollback(u, v, str(b?.reason)); }
  @Roles(...OPS_ROLES) @Post('marketplace/invite') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Invite one account to an INVITE_ONLY region and service; it grants visibility only' })
  invite(@CurrentUser() u: AuthUser, @Body() b: B) { return this.svc.invite(u, str(b?.accountSub), str(b?.region).toUpperCase(), str(b?.service).toLowerCase()); }
}
