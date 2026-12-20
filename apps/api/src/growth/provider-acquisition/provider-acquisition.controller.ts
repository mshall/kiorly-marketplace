import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '@kiorly/platform/common/auth';
import { PAC_IMPORT_ROLES, PAC_READ_ROLES, PAC_WRITE_ROLES } from './provider-acquisition';
import { ProviderAcquisitionService } from './provider-acquisition.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };

/**
 * R10-17 — Provider acquisition CRM write lifecycle (Control Center / Growth).
 * OFF unless GROWTH_PROVIDER_ACQUISITION_CRM_ENABLED=true. Growth is the CRM SoR.
 */
@ApiTags('internal back office')
@ApiBearerAuth()
@Controller('admin/internal/control-center/provider-acquisition')
export class ProviderAcquisitionController {
  constructor(private readonly svc: ProviderAcquisitionService) {}

  @Roles(...PAC_READ_ROLES)
  @Get('prospects')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'R10-17/R11-02: list provider acquisition prospects (Growth CRM SoR); assignment-preserving market/vertical ABAC; unregistered ≠ verified provider; no PHI',
  })
  list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    return this.svc.list(u, q);
  }

  @Roles(...PAC_WRITE_ROLES)
  @Post('prospects')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-17/R11-02: create a provider prospect (UNREGISTERED; resource ABAC; not a verified provider)' })
  create(@CurrentUser() u: AuthUser, @Body() body: Record<string, unknown>) {
    return this.svc.create(u, body);
  }

  @Roles(...PAC_IMPORT_ROLES)
  @Post('prospects/import')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary: 'R10-17: authorized lead import batch (LEAD_IMPORTED); never auto-verifies providers',
  })
  importLeads(@CurrentUser() u: AuthUser, @Body() body: Record<string, unknown>) {
    return this.svc.importLeads(u, body);
  }

  @Roles(...PAC_READ_ROLES)
  @Get('prospects/:id')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-17: prospect detail + stage history' })
  get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.get(u, id);
  }

  @Roles(...PAC_WRITE_ROLES)
  @Patch('prospects/:id')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'R10-17/R11-11: patch prospect lifecycle (qualification, demo, proposal, conversion, registration, onboarding, activation); conversion links existing org identity and never creates or merges orgs',
  })
  patch(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.svc.patch(u, id, body);
  }

  @Roles(...PAC_READ_ROLES)
  @Get('prospects/:id/duplicates')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-17/R11-11: authorized duplicate investigation (candidates + reason codes; no silent merge)' })
  duplicates(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.investigateDuplicates(u, id);
  }
}
