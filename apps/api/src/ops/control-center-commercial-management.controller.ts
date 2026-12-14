import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { COM_READ_ROLES, COM_WRITE_ROLES } from './control-center-commercial-management';
import { ControlCenterCommercialManagementService } from './control-center-commercial-management.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };
const ARR = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } };

/**
 * Workstream C — Business Commercial Management Center (COM-01..15).
 * Business workspace; reuses site-plans / plan-price-proposals / offers / commercial-simulate.
 * No competing catalogue or ledger. Cognito default; no AI.
 */
@ApiTags('internal back office')
@ApiBearerAuth()
@Controller('admin/internal/control-center/commercial-management')
export class ControlCenterCommercialManagementController {
  constructor(private readonly svc: ControlCenterCommercialManagementService) {}

  @Roles(...COM_READ_ROLES)
  @Get('catalogue')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'COM-01..15 Business Commercial Management: panel catalogue (Overview…Dental PlanPrice). Reuses Commerce Kernel / site-plans — no competing catalogue. OFF unless CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED=true.',
  })
  catalogue(@CurrentUser() u: AuthUser) {
    return this.svc.catalogue(u);
  }

  @Roles(...COM_READ_ROLES)
  @Get('overview')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'COM-01 Overview: packages, pending proposals, offers, Dental NO_ACTIVE_PRICE residual, deep-links to existing commercial surfaces.',
  })
  overview(@CurrentUser() u: AuthUser) {
    return this.svc.overview(u);
  }

  @Roles(...COM_READ_ROLES)
  @Get('dental')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'COM-15 Dental PlanPrice status (R10-15). Reads signed Dental /api/v1/marketplace/v1/plans when host is configured; otherwise NO_ACTIVE_PRICE — never invents Egypt prices (FA-11).',
  })
  dental(@CurrentUser() u: AuthUser, @Query('market') market?: string) {
    return this.svc.dentalStatus(u, market ?? 'EG');
  }

  @Roles(...COM_READ_ROLES)
  @Get('change-history')
  @ApiOkResponse(ARR)
  @ApiOperation({
    summary:
      'COM-14 Change History: append-only KiorlyPlanPriceProposal rows (optional ?product=&status=).',
  })
  history(@CurrentUser() u: AuthUser, @Query('product') product?: string, @Query('status') status?: string) {
    return this.svc.changeHistory(u, { product, status });
  }

  @Roles(...COM_WRITE_ROLES)
  @Post('proposals')
  @HttpCode(201)
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'COM-AT draft propose: proxies to existing plan-price maker path. Marketplace-only seats → 403 FORBIDDEN_WORKSPACE. Approve/reject stay on admin/kiorly-plans/proposals (StepUp + two-person).',
  })
  propose(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.svc.proposeDraft(u, body);
  }
}
