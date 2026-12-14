import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles, StepUp } from '../common/auth';
import { IDP_PROVIDER_OPS_ROLES } from './idp-provider-permissions';
import { IdpProviderOpsService } from './idp-provider-ops.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };
const ARR = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } };

/**
 * IDP-05 Identity Provider Management Center (Global Workspace).
 * Roles: platform_owner / super_admin / identity_provider_steward only —
 * marketplace_super_admin and business_super_admin are intentionally excluded from @Roles
 * and re-checked via identity.provider.* permission helpers.
 *
 * OFF unless CONTROL_CENTER_IDENTITY_PROVIDERS_ENABLED=true. Mutations need @StepUp + admin-writes kill switch.
 */
@ApiTags('internal back office')
@ApiBearerAuth()
@Controller('admin/internal/control-center/identity-providers')
export class IdpProviderOpsController {
  constructor(private readonly svc: IdpProviderOpsService) {}

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get() @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: Identity Providers hub — multi-provider summary, capabilities, lifecycle projection, stubs (no secrets)' })
  hub(@CurrentUser() u: AuthUser) { return this.svc.hub(u); }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('summary') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: multi-provider config summary (Passport contract projection; Cognito default)' })
  summary(@CurrentUser() u: AuthUser) { return this.svc.summary(u); }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('capabilities') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'IDP-05: honest Cognito vs Keycloak capability highlights (no pretended parity)' })
  capabilities(@CurrentUser() u: AuthUser) { return this.svc.capabilities(u); }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('lifecycle') @ApiOkResponse(ARR)
  @ApiOperation({ summary: 'IDP-07: provider configuration lifecycle projection (DRAFT→…→ACTIVE / ROLLBACK_*)' })
  lifecycle(@CurrentUser() u: AuthUser) { return this.svc.lifecycle(u); }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @Get('audit') @ApiOkResponse(ARR)
  @ApiOperation({ summary: 'IDP-05: recent identity-providers audit events (scaffolding + AuditLog best-effort)' })
  audit(@CurrentUser() u: AuthUser) { return this.svc.auditLog(u); }

  @Roles(...IDP_PROVIDER_OPS_ROLES) @StepUp() @Post('lifecycle/transition') @HttpCode(200) @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'IDP-07: governed lifecycle transition (fresh MFA step-up; maker-checker; rejects invalid jumps and boolean toggle activation; admin-writes kill switch)',
  })
  transition(@CurrentUser() u: AuthUser, @Body() body: Record<string, unknown>) {
    return this.svc.transition(u, body as { id?: string; to?: string; note?: string });
  }
}
