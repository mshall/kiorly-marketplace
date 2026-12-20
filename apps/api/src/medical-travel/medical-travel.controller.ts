import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles, type AuthUser } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { SURGICAL_CARE_FLAG, SURGICAL_TRAVEL_FLAG } from '../surgical-care/surgical-care-public';
import { AgencyService } from './agency.service';
import { DiscoveryService } from './discovery.service';
import { InquiryService } from './inquiry.service';
import { AGENCY_ROLES, AgencyGuard, AgencyRolesAllowed, DISPATCHERS, DRIVERS, MANAGE, MONEY, OFFICE, OPERATE, SALES, type AgencyRole } from './medical-travel.policy';
import * as D from './medical-travel.dto';
import { OperationsService } from './operations.service';
import { PackageService } from './package.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const OPS = ['ops_admin', 'super_admin'] as const;
type Req_ = { agencyRole: AgencyRole };
/** Negotiated rates, invoices and expenses are returned to money roles only, whoever entered them. */
const forRole = <T extends object>(role: AgencyRole, row: T) => (MONEY.includes(role) ? row : Object.fromEntries(Object.entries(row).filter(([k]) => !['rateMinor', 'invoiceMinor', 'invoiceRef', 'invoiceDueAt', 'invoicePaidAt', 'expenseMinor'].includes(k))));
const day = (s: string | undefined, fallback: Date) => {
  if (!s) return fallback;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw badRequest('INVALID_TIME', 'dates must be ISO');
  return d;
};

/** Domestic surgical marketplace (wave 2): discovery, indicative offers and facility-confirmed booking. Flag OFF. */
@ApiTags('surgical-discovery')
@Controller('surgical-care/discovery')
@RequiresFlag(SURGICAL_CARE_FLAG)
export class SurgicalDiscoveryController {
  constructor(private readonly svc: DiscoveryService) {}

  @Get('procedures/:procedureId') @ApiOperation({ summary: 'Procedure first: eligible surgeon and facility combinations' }) @ApiOkResponse(OBJ)
  byProcedure(@Param('procedureId') id: string, @Query('market') market?: string) { return this.svc.byProcedure(id, market ?? 'EG'); }

  @Get('surgeons') @ApiOperation({ summary: 'Verified surgeons' }) @ApiOkResponse(OBJ)
  surgeons(@Query('market') market?: string, @Query('specialty') specialty?: string, @Query('q') q?: string) { return this.svc.surgeons(market ?? 'EG', specialty, q?.slice(0, 80)); }

  @Get('surgeons/:id') @ApiOperation({ summary: 'Surgeon first: bookable procedures and authorised facilities only' }) @ApiOkResponse(OBJ)
  surgeon(@Param('id') id: string, @Query('market') market?: string) { return this.svc.surgeon(id, market ?? 'EG'); }

  @Get('hospitals') @ApiOperation({ summary: 'Verified hospitals and branches' }) @ApiOkResponse(OBJ)
  hospitals(@Query('market') market?: string, @Query('q') q?: string) { return this.svc.hospitals(market ?? 'EG', q?.slice(0, 80)); }

  @Get('hospitals/:id') @ApiOperation({ summary: 'Hospital first: bookable procedures and authorised surgeons only' }) @ApiOkResponse(OBJ)
  hospital(@Param('id') id: string, @Query('market') market?: string) { return this.svc.hospital(id, market ?? 'EG'); }

  @Post('bookings') @Roles('patient') @ApiOperation({ summary: 'Patient asks for a surgeon at a facility (opens a case; the facility confirms)' }) @ApiOkResponse(OBJ)
  book(@CurrentUser() u: AuthUser, @Body() body: D.DirectBookingDto) { return this.svc.requestBooking(u, body); }

  @Get('bookings') @Roles('patient') @ApiOperation({ summary: 'My booking requests' }) @ApiOkResponse(OBJ)
  mine(@CurrentUser() u: AuthUser) { return this.svc.myBookings(u); }

  @Get('facilities/:facilityId/bookings') @Roles('hospital_partner') @ApiOperation({ summary: 'Facility: booking requests' }) @ApiOkResponse(OBJ)
  facilityBookings(@CurrentUser() u: AuthUser, @Param('facilityId') f: string) { return this.svc.facilityBookings(u, f); }

  @Post('facilities/:facilityId/bookings/:id/decision') @Roles('hospital_partner') @ApiOperation({ summary: 'Facility confirms or declines a booking request' }) @ApiOkResponse(OBJ)
  decide(@CurrentUser() u: AuthUser, @Param('facilityId') f: string, @Param('id') id: string, @Body() body: D.BookingDecisionDto) { return this.svc.decideBooking(u, f, id, body.decision, body.reason); }

  @Get('facilities/:facilityId/offers') @Roles('hospital_partner') @ApiOperation({ summary: 'Facility: its indicative offers' }) @ApiOkResponse(OBJ)
  offers(@CurrentUser() u: AuthUser, @Param('facilityId') f: string) { return this.svc.facilityOffers(u, f); }

  @Put('facilities/:facilityId/offers') @Roles('hospital_partner') @ApiOperation({ summary: 'Facility publishes or withdraws an indicative offer' }) @ApiOkResponse(OBJ)
  offer(@CurrentUser() u: AuthUser, @Param('facilityId') f: string, @Body() body: D.OfferDto) { return this.svc.upsertOffer(u, f, body); }
}

/** Patient marketplace for agency packages (wave 3). Flag OFF. */
@ApiTags('medical-travel-marketplace')
@Controller('medical-travel')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
export class MedicalTravelMarketController {
  constructor(private readonly packages: PackageService, private readonly inquiries: InquiryService, private readonly ops: OperationsService) {}

  @Get('packages') @ApiOperation({ summary: 'Published agency packages (eligibility re-checked)' }) @ApiOkResponse(OBJ)
  search(@Query('market') market?: string, @Query('procedureId') procedureId?: string, @Query('language') language?: string) { return this.packages.search(market ?? 'EG', procedureId, language); }

  @Get('packages/compare') @ApiOperation({ summary: 'Compare packages side by side' }) @ApiOkResponse(OBJ)
  compare(@Query('ids') ids?: string) { return this.packages.compare((ids ?? '').split(',').map((s) => s.trim()).filter(Boolean)); }

  @Post('inquiries') @Roles('patient') @ApiOperation({ summary: 'Ask one or more companies for an offer' }) @ApiOkResponse(OBJ)
  inquire(@CurrentUser() u: AuthUser, @Body() body: D.InquiryDto) { return this.inquiries.request(u, body); }

  @Get('inquiries') @Roles('patient') @ApiOperation({ summary: 'My requests and their quotations' }) @ApiOkResponse(OBJ)
  mine(@CurrentUser() u: AuthUser) { return this.inquiries.mine(u); }

  @Post('inquiries/:id/cancel') @Roles('patient') @ApiOperation({ summary: 'Withdraw a request' }) @ApiOkResponse(OBJ)
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.inquiries.cancel(u, id); }

  @Post('quotations/:id/accept') @Roles('patient') @ApiOperation({ summary: 'Accept a quotation (opens the surgical case; the hospital still confirms)' }) @ApiOkResponse(OBJ)
  accept(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.inquiries.accept(u, id); }

  @Post('quotations/:id/reject') @Roles('patient') @ApiOperation({ summary: 'Decline a quotation; the request reopens' }) @ApiOkResponse(OBJ)
  reject(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.inquiries.reject(u, id); }

  @Get('trips') @Roles('patient') @ApiOperation({ summary: 'My travel itinerary' }) @ApiOkResponse(OBJ)
  trips(@CurrentUser() u: AuthUser) { return this.ops.travellerTrips(u); }
}

/** Clinical counterparties and Kiorly operations review. Flag OFF. */
@ApiTags('medical-travel-partners')
@Controller('medical-travel')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
export class MedicalTravelPartnerController {
  constructor(private readonly agencies: AgencyService, private readonly packages: PackageService) {}

  @Get('facilities/:facilityId/agreements') @Roles('hospital_partner') @ApiOperation({ summary: 'Facility: agreements proposed by agencies' }) @ApiOkResponse(OBJ)
  facilityAgreements(@CurrentUser() u: AuthUser, @Param('facilityId') f: string) { return this.agencies.facilityAgreements(u, f); }

  @Post('facilities/:facilityId/agreements/:id/decision') @Roles('hospital_partner') @ApiOperation({ summary: 'Facility accepts or rejects an agreement' }) @ApiOkResponse(OBJ)
  facilityDecide(@CurrentUser() u: AuthUser, @Param('facilityId') f: string, @Param('id') id: string, @Body() body: D.AgreementDecisionDto) { return this.agencies.facilityDecide(u, f, id, body.decision); }

  @Get('practitioner/agreements') @ApiOperation({ summary: 'Surgeon: my agency agreements' }) @ApiOkResponse(OBJ)
  practitionerAgreements(@CurrentUser() u: AuthUser) { return this.agencies.practitionerAgreements(u); }

  @Post('practitioner/agreements/:id/decision') @ApiOperation({ summary: 'Surgeon accepts or rejects an agreement' }) @ApiOkResponse(OBJ)
  practitionerDecide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.AgreementDecisionDto) { return this.agencies.practitionerDecide(u, id, body.decision); }

  @Get('review/agencies') @Roles(...OPS) @ApiOperation({ summary: 'Operations: agencies awaiting review' }) @ApiOkResponse(OBJ)
  agencyQueue(@Query('status') status?: string) { return this.agencies.reviewQueue(status); }

  @Post('review/agencies/:id') @Roles(...OPS) @ApiOperation({ summary: 'Operations: approve, reject or suspend an agency' }) @ApiOkResponse(OBJ)
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.AgencyDecisionDto) { return this.agencies.decide(u, id, body); }

  @Get('review/packages') @Roles(...OPS) @ApiOperation({ summary: 'Operations: packages awaiting publication' }) @ApiOkResponse(OBJ)
  packageQueue() { return this.packages.reviewQueue(); }

  @Post('review/packages/:id') @Roles(...OPS) @ApiOperation({ summary: 'Operations: publish or return a package' }) @ApiOkResponse(OBJ)
  review(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.PackageReviewDto) { return this.packages.review(u, id, body); }

  @Post('agencies') @ApiOperation({ summary: 'Register a medical tourism company (approval is separate)' }) @ApiOkResponse(OBJ)
  register(@CurrentUser() u: AuthUser, @Body() body: D.AgencyRegisterDto) { return this.agencies.register(u, body); }

  @Get('agencies') @ApiOperation({ summary: 'Companies I belong to' }) @ApiOkResponse(OBJ)
  mine(@CurrentUser() u: AuthUser) { return this.agencies.mine(u); }
}

/** The agency workspace (waves 3 and 5). Membership of the agency in the path decides everything; works standalone, without the marketplace. */
@ApiTags('medical-travel-agency')
@Controller('medical-travel/agencies/:agencyId')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
@UseGuards(AgencyGuard)
export class AgencyWorkspaceController {
  constructor(private readonly agencies: AgencyService, private readonly packages: PackageService, private readonly inquiries: InquiryService, private readonly ops: OperationsService) {}

  @Get() @AgencyRolesAllowed(AGENCY_ROLES) @ApiOperation({ summary: 'Agency profile and my role' }) @ApiOkResponse(OBJ)
  async profile(@Param('agencyId') a: string, @Req() req: Req_) {
    const agency = await this.agencies.get(a);
    return req.agencyRole === 'DRIVER' ? { id: agency.id, nameEn: agency.nameEn, nameAr: agency.nameAr, myRole: req.agencyRole } : { ...agency, myRole: req.agencyRole };
  }

  @Patch() @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Update profile' }) @ApiOkResponse(OBJ)
  update(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.AgencyUpdateDto) { return this.agencies.updateProfile(u, a, body); }

  @Post('submit') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Submit for qualification review' }) @ApiOkResponse(OBJ)
  submit(@CurrentUser() u: AuthUser, @Param('agencyId') a: string) { return this.agencies.submit(u, a); }

  @Get('members') @AgencyRolesAllowed(OFFICE) @ApiOperation({ summary: 'Members' }) @ApiOkResponse(OBJ)
  members(@Param('agencyId') a: string) { return this.agencies.members(a); }

  @Put('members') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Add or change a member' }) @ApiOkResponse(OBJ)
  member(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.MemberDto) { return this.agencies.setMember(u, a, body as never); }

  // agreements
  @Get('agreements') @AgencyRolesAllowed(MONEY) @ApiOperation({ summary: 'Clinical partner agreements' }) @ApiOkResponse(OBJ)
  agreements(@Param('agencyId') a: string) { return this.agencies.agreements(a); }

  @Post('agreements') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Propose an agreement or a new version' }) @ApiOkResponse(OBJ)
  propose(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.AgreementDto) { return this.agencies.proposeAgreement(u, a, body as never); }

  @Post('agreements/:id/terminate') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Terminate an agreement (existing care continues)' }) @ApiOkResponse(OBJ)
  terminate(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.ReasonDto) { return this.agencies.terminateAgreement(u, a, id, body.reason); }

  // packages
  @Get('packages') @AgencyRolesAllowed(OFFICE) @ApiOperation({ summary: 'My packages' }) @ApiOkResponse(OBJ)
  async list(@Param('agencyId') a: string, @Req() req: Req_) {
    const rows = await this.packages.list(a);
    // internal costs are for money roles
    return MONEY.includes(req.agencyRole) ? rows : rows.map((r) => ({ ...r, componentsJson: (r.componentsJson as Array<Record<string, unknown>>).map(({ internalCostMinor: _c, ...c }) => c) }));
  }

  @Post('packages') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Create a draft package' }) @ApiOkResponse(OBJ)
  create(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.PackageDto) { return this.packages.create(u, a, body as never); }

  @Patch('packages/:id') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Edit a draft' }) @ApiOkResponse(OBJ)
  edit(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.PackageDto) { return this.packages.update(a, id, body as never); }

  @Get('packages/:id/problems') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'What blocks publication' }) @ApiOkResponse(OBJ)
  problems(@Param('agencyId') a: string, @Param('id') id: string) { return this.packages.validate(a, id); }

  @Post('packages/:id/submit') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Send for publication review' }) @ApiOkResponse(OBJ)
  submitPackage(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string) { return this.packages.submit(u, a, id); }

  @Post('packages/:id/new-version') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Start the next version' }) @ApiOkResponse(OBJ)
  newVersion(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string) { return this.packages.newVersion(u, a, id); }

  @Post('packages/:id/withdraw') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Withdraw from the marketplace' }) @ApiOkResponse(OBJ)
  withdraw(@Param('agencyId') a: string, @Param('id') id: string) { return this.packages.withdraw(a, id); }

  // marketplace inquiries
  @Get('inquiries') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Requests received' }) @ApiOkResponse(OBJ)
  inbox(@Param('agencyId') a: string) { return this.inquiries.inbox(a); }

  @Post('inquiries/:id/coordinator') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Assign a coordinator' }) @ApiOkResponse(OBJ)
  assign(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.CoordinatorAssignDto) { return this.inquiries.assign(a, id, body.coordinatorSub); }

  @Post('inquiries/:id/quotations') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Issue a quotation (new revision)' }) @ApiOkResponse(OBJ)
  quote(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.QuoteDto) { return this.inquiries.quote(u, a, id, body as never); }

  // private CRM
  @Get('leads') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Private leads and funnel' }) @ApiOkResponse(OBJ)
  leads(@Param('agencyId') a: string, @Query('status') status?: string) { return this.inquiries.leads(a, status); }

  @Post('leads') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Add a lead' }) @ApiOkResponse(OBJ)
  lead(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.LeadDto) { return this.inquiries.createLead(u, a, body); }

  @Get('leads/:id') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Lead history' }) @ApiOkResponse(OBJ)
  leadDetail(@Param('agencyId') a: string, @Param('id') id: string) { return this.inquiries.leadDetail(a, id); }

  @Patch('leads/:id') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Update a lead' }) @ApiOkResponse(OBJ)
  updateLead(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.LeadUpdateDto) { return this.inquiries.updateLead(u, a, id, body); }

  @Post('leads/:id/activities') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Log contact or a follow-up task' }) @ApiOkResponse(OBJ)
  activity(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.ActivityDto) { return this.inquiries.addActivity(u, a, id, body); }

  @Post('activities/:id/done') @AgencyRolesAllowed(SALES) @ApiOperation({ summary: 'Close a follow-up task' }) @ApiOkResponse(OBJ)
  done(@Param('agencyId') a: string, @Param('id') id: string) { return this.inquiries.completeActivity(a, id); }

  // suppliers
  @Get('suppliers') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Private suppliers and contracts' }) @ApiOkResponse(OBJ)
  suppliers(@Param('agencyId') a: string, @Req() req: Req_, @Query('kind') kind?: string) { return this.ops.suppliers(a, req.agencyRole, kind); }

  @Post('suppliers') @AgencyRolesAllowed(OPERATE) @ApiOperation({ summary: 'Add a supplier' }) @ApiOkResponse(OBJ)
  supplier(@Param('agencyId') a: string, @Body() body: D.SupplierDto) { return this.ops.createSupplier(a, body); }

  @Patch('suppliers/:id') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Suspend or restore a supplier' }) @ApiOkResponse(OBJ)
  supplierActive(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.ActiveDto) { return this.ops.setSupplierActive(a, id, body.active); }

  @Post('suppliers/:id/contracts') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'New supplier contract version' }) @ApiOkResponse(OBJ)
  contract(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.SupplierContractDto) { return this.ops.addContract(u, a, id, body); }

  @Patch('supplier-contracts/:id') @AgencyRolesAllowed(MANAGE) @ApiOperation({ summary: 'Suspend, restore or terminate a contract' }) @ApiOkResponse(OBJ)
  contractStatus(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.ContractStatusDto) { return this.ops.setContractStatus(a, id, body.status); }

  // trips and itinerary
  @Get('workspace') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Coordinator day: today, at risk, follow-ups, workload' }) @ApiOkResponse(OBJ)
  workspace(@CurrentUser() u: AuthUser, @Param('agencyId') a: string) { return this.ops.workspace(u, a); }

  @Get('trips') @AgencyRolesAllowed(OFFICE) @ApiOperation({ summary: 'Trips' }) @ApiOkResponse(OBJ)
  trips(@Param('agencyId') a: string, @Query('status') status?: string) { return this.ops.trips(a, status); }

  @Post('trips') @AgencyRolesAllowed(OPERATE) @ApiOperation({ summary: 'Open a trip for a direct customer' }) @ApiOkResponse(OBJ)
  trip(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Body() body: D.TripDto) { return this.ops.createTrip(u, a, body); }

  @Get('trips/:id') @AgencyRolesAllowed(OFFICE) @ApiOperation({ summary: 'Trip with itinerary, stays and transfers' }) @ApiOkResponse(OBJ)
  tripDetail(@Param('agencyId') a: string, @Param('id') id: string, @Req() req: Req_) { return this.ops.tripDetail(a, id, req.agencyRole); }

  @Patch('trips/:id') @AgencyRolesAllowed(OPERATE) @ApiOperation({ summary: 'Update status, coordinator or handover' }) @ApiOkResponse(OBJ)
  updateTrip(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.TripUpdateDto) { return this.ops.updateTrip(a, id, body); }

  @Post('trips/:id/items') @AgencyRolesAllowed(OPERATE) @ApiOperation({ summary: 'Add an itinerary item' }) @ApiOkResponse(OBJ)
  item(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.ItineraryItemDto) { return this.ops.addItem(u, a, id, body); }

  @Patch('items/:id') @AgencyRolesAllowed(OPERATE) @ApiOperation({ summary: 'Change an item; dependents are flagged at risk' }) @ApiOkResponse(OBJ)
  changeItem(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.ItineraryChangeDto) { return this.ops.changeItem(u, a, id, body); }

  @Post('trips/:id/accommodation') @AgencyRolesAllowed(OPERATE) @ApiOperation({ summary: 'Record an accommodation request' }) @ApiOkResponse(OBJ)
  async stay(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.AccommodationDto, @Req() req: Req_) { return forRole(req.agencyRole, await this.ops.requestAccommodation(u, a, id, body)); }

  @Patch('accommodation/:id') @AgencyRolesAllowed(OPERATE) @ApiOperation({ summary: 'Confirm, check in/out, cancel, invoice' }) @ApiOkResponse(OBJ)
  async changeStay(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.AccommodationChangeDto, @Req() req: Req_) { return forRole(req.agencyRole, await this.ops.changeAccommodation(a, id, body)); }

  // fleet and dispatch
  @Get('fleet') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Vehicles and drivers' }) @ApiOkResponse(OBJ)
  fleet(@Param('agencyId') a: string) { return this.ops.fleet(a); }

  @Post('vehicles') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Add a vehicle' }) @ApiOkResponse(OBJ)
  vehicle(@Param('agencyId') a: string, @Body() body: D.VehicleDto) { return this.ops.addVehicle(a, body); }

  @Patch('vehicles/:id') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Status, documents, maintenance' }) @ApiOkResponse(OBJ)
  updateVehicle(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.VehicleUpdateDto) { return this.ops.updateVehicle(a, id, body); }

  @Post('drivers') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Add a driver' }) @ApiOkResponse(OBJ)
  driver(@Param('agencyId') a: string, @Body() body: D.DriverDto) { return this.ops.addDriver(a, body); }

  @Get('dispatch') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Dispatch board' }) @ApiOkResponse(OBJ)
  board(@Param('agencyId') a: string, @Req() req: Req_, @Query('from') from?: string, @Query('to') to?: string) {
    const start = day(from, new Date(Date.now() - 24 * 3_600_000));
    return this.ops.board(a, req.agencyRole, start, day(to, new Date(start.getTime() + 8 * 24 * 3_600_000)));
  }

  @Post('trips/:id/dispatch') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Assign a transfer (own fleet or supplier)' }) @ApiOkResponse(OBJ)
  dispatch(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.DispatchDto) { return this.ops.dispatch(u, a, id, body); }

  @Patch('dispatch/:id') @AgencyRolesAllowed(DISPATCHERS) @ApiOperation({ summary: 'Change a transfer' }) @ApiOkResponse(OBJ)
  async changeDispatch(@Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.DispatchChangeDto, @Req() req: Req_) { return forRole(req.agencyRole, await this.ops.changeDispatch(a, id, body)); }

  @Get('my-tasks') @AgencyRolesAllowed(DRIVERS) @ApiOperation({ summary: 'Driver: my transfers only' }) @ApiOkResponse(OBJ)
  myTasks(@CurrentUser() u: AuthUser, @Param('agencyId') a: string) { return this.ops.myTasks(u, a); }

  @Post('my-tasks/:id') @AgencyRolesAllowed(DRIVERS) @ApiOperation({ summary: 'Driver: progress or incident' }) @ApiOkResponse(OBJ)
  myTask(@CurrentUser() u: AuthUser, @Param('agencyId') a: string, @Param('id') id: string, @Body() body: D.DriverUpdateDto) { return this.ops.driverUpdate(u, a, id, body); }
}
