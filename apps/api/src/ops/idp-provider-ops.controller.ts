import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Roles, StepUp } from '../common/auth';
import { IDP_PROVIDER_OPS_ROLES } from './idp-provider-permissions';
import { IdpProviderOpsService } from './idp-provider-ops.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };
const ARR = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } };

function operatorBearer(req: Request): string {
  const h = String(req.headers.authorization ?? '');
  if (!h.toLowerCase().startsWith('bearer ')) return '';
  return h.slice(7).trim();
}

/**
 * IDP-05 Identity Provider Management Center (Global Workspace).
 * Roles: platform_owner / super_admin / identity_provider_steward only —
 * marketplace_super_admin and business_super_admin are intentionally excluded from @Roles
 * and re-checked via identity.provider.* permission helpers.
 *
 * OFF unless CONTROL_CENTER_IDENTITY_PROVIDERS_ENABLED=true. Mutations need @StepUp + admin-writes kill switch.
 * Lifecycle authority: Passport `/api/v1/idp/*` (Account #72) — operator bearer forwarded; S2S attestation when configured.
 */
@ApiTags('internal back office')
@ApiBearerAuth()
@Controller('admin/internal/control-center/identity-providers')
export class IdpProviderOpsController {
  constructor(private readonly svc: IdpProviderOpsService) {}

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get() @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: Identity Providers hub — Passport summary, lifecycle, capabilities (no secrets)' })
  hub(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.hub(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('summary') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: operating mode + multi-provider summary (Passport SoR)' })
  summary(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.summary(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('capabilities') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: capability highlights + Passport steward capabilities' })
  capabilities(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.capabilities(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('lifecycle') @ApiOkResponse(ARR)
  @ApiOperation({ summary: 'IDP-07: provider configuration lifecycle from Passport configs' })
  lifecycle(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.lifecycle(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('configs') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: Passport provider config revisions (secret refs only)' })
  configs(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.configs(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('health') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: Passport IdP control-plane health' })
  health(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.health(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('modes') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-04: Passport operating mode for this deployment scope' })
  modes(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.modes(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('approvals') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: recent Passport IdP change approvals' })
  approvals(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.approvals(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('audit') @ApiOkResponse(ARR)
  @ApiOperation({ summary: 'IDP-05: recent identity-providers audit events from Passport' })
  audit(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.svc.auditLog(u, operatorBearer(req));
  }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @StepUp() @Post('lifecycle/transition') @HttpCode(200) @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'IDP-07: governed lifecycle transition (Passport SoR; fresh MFA step-up; maker-checker; admin-writes kill switch)',
  })
  transition(@CurrentUser() u: AuthUser, @Req() req: Request, @Body() body: Record<string, unknown>) {
    return this.svc.transition(u, operatorBearer(req), body as { id?: string; to?: string; note?: string; approvalId?: string });
  }
}