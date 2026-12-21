import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { LabIdentityService } from './lab-identity.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const LIST = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } } as const;

/** G-P1-07: lab results held because they named an account other than the one that placed the order. Super admin only; ids and codes only; every action audited. */
@ApiTags('admin')
@Controller()
export class LabIdentityController {
  constructor(private readonly svc: LabIdentityService) {}
  @SuperAdminOnly() @Get('admin/lab/result-holds') @ApiOperation({ summary: 'Super admin: held lab results (?status HELD | DELIVERED | REJECTED); opaque ids only' }) @ApiOkResponse(LIST)
  list(@Query('status') status?: string) { return this.svc.list(status); }
  @SuperAdminOnly() @Get('admin/lab/result-holds/count') @ApiOperation({ summary: 'Super admin: number of held lab results awaiting a decision (ops alert badge)' }) @ApiOkResponse(OBJ)
  count() { return this.svc.openCount(); }
  @SuperAdminOnly() @Post('admin/lab/result-holds/:id/decision') @HttpCode(200) @ApiOperation({ summary: 'Super admin: DELIVER to the account that placed the order, or REJECT (with a note); audited; the Lab is told' }) @ApiOkResponse(OBJ)
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.svc.decide(u.sub, id, b); }
  @SuperAdminOnly() @Post('admin/lab/result-holds/:id/notify-lab') @HttpCode(200) @ApiOperation({ summary: 'Super admin: send the latest notice to the Lab again; audited' }) @ApiOkResponse(OBJ)
  resend(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.resend(u.sub, id); }
}
