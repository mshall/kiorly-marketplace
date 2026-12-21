import { applyDecorators, Body, Controller, Delete, Get, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Public, Roles, type AuthUser } from '@kiorly/platform/common/auth';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { SURGICAL_CARE_FLAG, SURGICAL_TRAVEL_FLAG } from '../surgical-care/surgical-care-public';
import { AgencyApiKeyGuard, AgencyApiKeys, ApiScope } from './api-keys';
import * as D from './medical-travel.dto';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { CoordinationService } from './coordination.service';
import { TravelDocumentsService } from './documents.service';
import { TravelExtrasService } from './extras.service';
import { InquiryService } from './inquiry.service';
import { AgencyGuard, AgencyRolesAllowed, DISPATCHERS, MANAGE, OFFICE, SALES, type AgencyRole } from './medical-travel.policy';
import { OperationsService } from './operations.service';
import { PackageService } from './package.service';
import { MedicalTravelReadService } from './read.service';

const SIGNED = () => applyDecorators(
  ApiHeader({ name: 'X-Kiorly-Client-Key', required: true }), ApiHeader({ name: 'X-Kiorly-Timestamp', required: true }), ApiHeader({ name: 'X-Kiorly-Nonce', required: true }),
  ApiHeader({ name: 'X-Kiorly-Signature', required: true }), ApiHeader({ name: 'X-Kiorly-Org-Ref', required: false, description: 'Clinic: the organisation (required)' }),
  ApiUnauthorizedResponse({ description: 'Unsigned, unknown key, wrong secret, stale or replayed signature' }),
);

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
/** Medical documents: the people who prepare the offer, not drivers, dispatch, finance or support. */
const DOCUMENTS: readonly AgencyRole[] = ['OWNER', 'ADMIN', 'SALES', 'COORDINATOR'];

@ApiTags('surgical-discovery')
@Controller('surgical-care/discovery')
@RequiresFlag(SURGICAL_CARE_FLAG)
export class HospitalWorkspaceController {
  constructor(private readonly extras: TravelExtrasService) {}

  @Get('my-facilities') @Roles('hospital_partner') @ApiOperation({ summary: 'The facilities I act for' }) @ApiOkResponse(OBJ)
  facilities(@CurrentUser() u: AuthUser) { return this.extras.myFacilities(u); }

  @Get('facilities/:facilityId/affiliations') @Roles('hospital_partner') @ApiOperation({ summary: 'Facility: surgeon affiliation requests and links' }) @ApiOkResponse(OBJ)
  affiliations(@CurrentUser() u: AuthUser, @Param('facilityId') f: string) { return this.extras.affiliations(u, f); }
}

@ApiTags('medical-travel-marketplace')
@Controller('medical-travel')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
export class TravelPatientExtrasController {
  constructor(private readonly extras: TravelExtrasService, private readonly documents: TravelDocumentsService) {}

  @Get('inquiries/:id/documents') @Roles('patient') @ApiOperation({ summary: 'Documents I shared for this request' }) @ApiOkResponse(OBJ)
  shared(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.documents.mine(u, id); }

  @Post('inquiries/:id/documents') @Roles('patient') @ApiOperation({ summary: 'Share one of my documents with the company, with consent' }) @ApiOkResponse(OBJ)
  share(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.DocumentShareDto) { return this.documents.share(u, id, body); }

  @Delete('document-shares/:id') @Roles('patient') @ApiOperation({ summary: 'Stop sharing a document' }) @ApiOkResponse(OBJ)
  revoke(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.documents.revoke(u, id); }

  @Get('portals/:slug') @Public() @ApiOperation({ summary: "A company's own branded page" }) @ApiOkResponse(OBJ)
  portal(@Param('slug') slug: string) { return this.extras.portal(slug); }
}

@ApiTags('medical-travel-agency')
@Controller('medical-travel/agencies/:agencyId')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
@UseGuards(AgencyGuard)
export class AgencyExtrasController {
  constructor(private readonly extras: TravelExtrasService, private readonly documents: TravelDocumentsService, private readonly keys: AgencyApiKeys, private readonly read: MedicalTravelReadService) {}

  @Get('coverage') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Shifts and uncovered arrivals and transfers, next 7 days' }) @ApiOkResponse(OBJ)
  coverage(@Param('agencyId') a: string) { return this.extras.coverage(a); }

  @Post('shifts') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Add a coordinator shift' }) @ApiOkResponse(OBJ)
  shift(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.ShiftDto) { return this.extras.addShift(u, a, body); }

  @Delete('shifts/:id') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Remove a shift' }) @ApiOkResponse(OBJ)
  removeShift(@Param('agencyId') a: string, @Param('id') id: string) { return this.extras.removeShift(a, id); }

  @Get('suppliers/:id/unavailable') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'When a supplier is not available' }) @ApiOkResponse(OBJ)
  blocks(@Param('agencyId') a: string, @Param('id') id: string) { return this.extras.blocks(a, id); }

  @Post('suppliers/:id/unavailable') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Mark a supplier unavailable for a period' }) @ApiOkResponse(OBJ)
  block(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.SupplierBlockDto) { return this.extras.addBlock(u, a, id, body); }

  @Delete('unavailable/:id') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Remove an unavailable period' }) @ApiOkResponse(OBJ)
  unblock(@Param('agencyId') a: string, @Param('id') id: string) { return this.extras.removeBlock(a, id); }

  @Get('inquiries/:id/documents') @AgencyRolesAllowed(DOCUMENTS) @ApiOperation({ summary: 'Documents the patient shared for this request' }) @ApiOkResponse(OBJ)
  shared(@Param('agencyId') a: string, @Param('id') id: string) { return this.documents.forAgency(a, id); }

  @Get('documents/:id/content') @AgencyRolesAllowed(DOCUMENTS) @ApiOperation({ summary: 'Open a shared document (logged)' })
  @ApiOkResponse({ description: 'The shared file (application/pdf, image/jpeg, image/png)', schema: { type: 'string', format: 'binary' } })
  async content(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Res() res: Response) {
    const file = await this.documents.download(u, a, id);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(file.bytes);
  }

  @Get('portal') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'My branded page settings' }) @ApiOkResponse(OBJ)
  portal(@Param('agencyId') a: string) { return this.extras.portalSettings(a); }

  @Put('portal') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Save my branded page' }) @ApiOkResponse(OBJ)
  savePortal(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.PortalDto) { return this.extras.savePortal(u, a, body); }

  @Get('api-keys') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Integration keys' }) @ApiOkResponse(OBJ)
  apiKeys(@Param('agencyId') a: string) { return this.keys.list(a); }

  @Post('api-keys') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Create an integration key (shown once)' }) @ApiOkResponse(OBJ)
  createKey(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.ApiKeyDto) { return this.keys.create(u, a, body); }

  @Delete('api-keys/:id') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Revoke an integration key' }) @ApiOkResponse(OBJ)
  revokeKey(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string) { return this.keys.revoke(u, a, id); }

  @Get('supplier-signals') @AgencyRolesAllowed(['OWNER', 'ADMIN', 'FINANCE', 'OPERATIONS']) @ApiOperation({ summary: 'Supplier price rises and overdue recorded invoices' }) @ApiOkResponse(OBJ)
  signals(@Param('agencyId') a: string) { return this.read.supplierSignals(a); }
}

/** Enterprise integration API: authenticated by the agency's key, never by a person's token. */
@ApiTags('medical-travel-agency-api')
@Controller('medical-travel/partner-api')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
@Public()
@UseGuards(AgencyApiKeyGuard)
export class AgencyApiController {
  constructor(private readonly inquiries: InquiryService, private readonly ops: OperationsService, private readonly packages: PackageService) {}

  @Post('leads') @ApiScope('leads:write') @ApiOperation({ summary: "Add a lead to the agency's private CRM" }) @ApiOkResponse(OBJ)
  async lead(@Req() req: { agencyId: string }, @Body() body: D.ApiLeadDto) {
    const row = await this.inquiries.createLead({ sub: `api:${req.agencyId}`, roles: [] } as unknown as AuthUser, req.agencyId, body);
    return { id: row.id };
  }

  @Get('trips') @ApiScope('trips:read') @ApiOperation({ summary: 'Trip references and statuses' }) @ApiOkResponse(OBJ)
  async trips(@Req() req: { agencyId: string }) {
    return (await this.ops.trips(req.agencyId)).map((t) => ({ id: t.id, reference: t.reference, status: t.status, updatedAt: t.updatedAt }));
  }

  @Get('packages') @ApiScope('packages:read') @ApiOperation({ summary: "The agency's packages and their status" }) @ApiOkResponse(OBJ)
  async list(@Req() req: { agencyId: string }) {
    return (await this.packages.list(req.agencyId)).map((p) => ({ id: p.id, titleEn: p.titleEn, titleAr: p.titleAr, status: p.status, version: p.version, priceMinor: p.priceMinor, currency: p.currency }));
  }
}

@ApiTags('medical-travel-coordination')
@Controller('medical-travel')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
export class CoordinationPeopleController {
  constructor(private readonly coordination: CoordinationService) {}

  @Get('coordinations') @Roles('patient') @ApiOperation({ summary: 'Provider requests an agency wants my permission for' }) @ApiOkResponse(OBJ)
  mine(@CurrentUser() u: AuthUser) { return this.coordination.mine(u); }

  @Post('coordinations/:id/consent') @Roles('patient') @ApiOperation({ summary: 'Agree to or withdraw a provider request' }) @ApiOkResponse(OBJ)
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.CoordinationConsentDto) { return this.coordination.decide(u, id, b.agree); }

  @Post('review/agencies/:id/entitlement') @Roles('ops_admin', 'super_admin') @ApiOperation({ summary: 'Withdraw or restore an agency\'s use of the software (identity and records stay)' }) @ApiOkResponse(OBJ)
  entitlement(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.AgencyEntitlementDto) { return this.coordination.setEntitlement(u, id, b.active, b.reason); }
}

@ApiTags('medical-travel-coordination')
@Controller('medical-travel/agencies/:agencyId')
@UseGuards(AgencyGuard)
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
export class CoordinationAgencyController {
  constructor(private readonly coordination: CoordinationService) {}

  @Get('coordinations') @AgencyRolesAllowed(DOCUMENTS) @ApiOperation({ summary: 'Provider requests of this agency' }) @ApiOkResponse(OBJ)
  list(@Param('agencyId') a: string) { return this.coordination.forAgency(a); }

  @Post('trips/:id/coordinations') @AgencyRolesAllowed(DOCUMENTS) @ApiOperation({ summary: 'Ask a provider organisation for a service; the patient must agree first' }) @ApiOkResponse(OBJ)
  create(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') trip: string, @Body() b: D.CoordinationDto) { return this.coordination.create(u, a, trip, b); }
}

/** The provider's own product (Clinic with Nurse, Dental, Pharmacy, Lab, Radiology), through a signed call. It sees only its organisation, only after patient consent. */
@ApiTags('partner')
@Controller('vertical/medical-travel/coordinations')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
export class CoordinationProviderController {
  constructor(private readonly coordination: CoordinationService, private readonly auth: PassportPartnerAuthService) {}

  @Public() @SIGNED() @Get() @ApiOperation({ summary: 'Open requests for the calling organisation' }) @ApiOkResponse(OBJ)
  async list(@Req() req: PassportPartnerReq) { return this.coordination.forProvider(await this.auth.authenticate(req, { tenantOrgRef: true })); }

  @Public() @SIGNED() @Post(':id/response') @ApiOperation({ summary: 'Accept, decline or complete a request' }) @ApiOkResponse(OBJ)
  async respond(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: D.CoordinationResponseDto) { return this.coordination.respond(await this.auth.authenticate(req, { tenantOrgRef: true }), id, b); }
}
