import { Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '@kiorly/platform/common/auth';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { SURGICAL_CARE_FLAG, SURGICAL_TRAVEL_FLAG, SurgicalCareService } from './surgical-care.service';
import { SurgicalOp, SurgicalPolicyGuard } from './surgical-care.policy';
import { PROVIDER_REGISTRY, type ProviderRegistryPort } from '@kiorly/platform/common/ports/provider-registry.port';
import * as D from './surgical-care.dto';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/**
 * Every handler carries `@SurgicalOp(<operation>)`: the operation policy (roles, relationship scope, purpose, audit) lives in surgical-care.policy.ts and the guard denies any handler
 * that has none. There is NO class-level role list: a role never grants access to all cases. Ids come from the route only; bodies are allowlisted DTOs; actors come from the principal.
 */
@ApiTags('surgical-care')
@Controller('surgical-care')
@RequiresFlag(SURGICAL_CARE_FLAG)
@UseGuards(SurgicalPolicyGuard)
export class SurgicalCareController {
  constructor(private readonly svc: SurgicalCareService, @Inject(PROVIDER_REGISTRY) private readonly registry: ProviderRegistryPort) {}

  @Post('registry/practitioners') @SurgicalOp('registry.register')
  @ApiOperation({ summary: 'Maker: register a practitioner (identity only; grants no access)' }) @ApiOkResponse(OBJ)
  regPractitioner(@CurrentUser() u: AuthUser, @Body() body: D.RegistryPractitionerDto) { return this.registry.registerPractitioner(u, body); }

  @Post('registry/facilities') @SurgicalOp('registry.register')
  @ApiOperation({ summary: 'Maker: register a facility or branch' }) @ApiOkResponse(OBJ)
  regFacility(@CurrentUser() u: AuthUser, @Body() body: D.RegistryFacilityDto) { return this.registry.registerFacility(u, body); }

  @Post('registry/practitioners/:id/status') @SurgicalOp('registry.status')
  @ApiOperation({ summary: 'Checker: verify or suspend a practitioner' }) @ApiOkResponse(OBJ)
  practitionerStatus(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.RegistryStatusDto) { return this.registry.setStatus(u, 'practitioner', id, body.status, body.reason); }

  @Post('registry/facilities/:id/status') @SurgicalOp('registry.status')
  @ApiOperation({ summary: 'Checker: verify or suspend a facility' }) @ApiOkResponse(OBJ)
  facilityStatus(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.RegistryStatusDto) { return this.registry.setStatus(u, 'facility', id, body.status, body.reason); }

  @Post('registry/affiliations') @SurgicalOp('registry.affiliationRequest')
  @ApiOperation({ summary: 'Record an affiliation request' }) @ApiOkResponse(OBJ)
  requestAffiliation(@CurrentUser() u: AuthUser, @Body() body: D.AffiliationRequestDto) { return this.registry.requestAffiliation(u, body.practitionerId, body.facilityId, body.validTo); }

  @Post('registry/affiliations/:id/end') @SurgicalOp('registry.affiliationEnd')
  @ApiOperation({ summary: 'Suspend or revoke an affiliation' }) @ApiOkResponse(OBJ)
  endAffiliation(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.AffiliationEndDto) { return this.registry.endAffiliation(u, id, body.status, body.reason); }

  @Post('partners/hospital/:facilityRef/affiliations/:affiliationId/decision') @SurgicalOp('registry.affiliationDecide')
  @ApiOperation({ summary: 'Facility confirms or rejects an affiliation' }) @ApiOkResponse(OBJ)
  async decideAffiliation(@CurrentUser() u: AuthUser, @Param('facilityRef') facilityRef: string, @Param('affiliationId') affiliationId: string, @Body() body: D.AffiliationDecisionDto) {
    await this.svc.assertFacilityPartner(u.sub, facilityRef);
    return this.registry.decideAffiliation(u, facilityRef, affiliationId, body.decision);
  }

  @Post('partners/hospital/:facilityRef/affiliations/:affiliationId/privileges') @SurgicalOp('registry.privilegeGrant')
  @ApiOperation({ summary: 'Facility grants a procedure privilege' }) @ApiOkResponse(OBJ)
  async grantPrivilege(@CurrentUser() u: AuthUser, @Param('facilityRef') facilityRef: string, @Param('affiliationId') affiliationId: string, @Body() body: D.PrivilegeGrantDto) {
    await this.svc.assertFacilityPartner(u.sub, facilityRef);
    return this.registry.grantPrivilege(u, facilityRef, affiliationId, body);
  }

  @Get('registry/eligibility') @SurgicalOp('registry.eligibility')
  @ApiOperation({ summary: 'Eligibility with reason codes' }) @ApiOkResponse(OBJ)
  eligibility(@Query('practitionerId') practitionerId: string, @Query('facilityId') facilityId: string, @Query('procedureId') procedureId: string, @Query('market') market?: string) {
    return this.registry.check({ practitionerId: String(practitionerId ?? ''), facilityId: String(facilityId ?? ''), procedureId: procedureId ? String(procedureId) : null, market: market ?? 'EG' }, new Date());
  }


  @Get('procedures') @SurgicalOp('catalogue.read')
  @ApiOperation({ summary: 'List published surgical procedures for a market' }) @ApiOkResponse(OBJ)
  procedures(@Query('market') market?: string, @Query('specialty') specialty?: string) { return this.svc.listPublishedProcedures(market ?? 'EG', specialty); }

  @Post('procedures/draft') @SurgicalOp('catalogue.draft')
  @ApiOperation({ summary: 'Maker: upsert a procedure catalogue draft (ops)' }) @ApiOkResponse(OBJ)
  draftProc(@CurrentUser() u: AuthUser, @Body() body: D.ProcedureDraftDto) { return this.svc.upsertProcedureDraft(u, body); }

  @Post('procedures/:procedureId/publish') @SurgicalOp('catalogue.publish')
  @ApiOperation({ summary: 'Checker: publish a procedure for a market; the clinical reviewer is the authenticated clinician (not the drafter)' }) @ApiOkResponse(OBJ)
  publishProc(@CurrentUser() u: AuthUser, @Param('procedureId') procedureId: string, @Body() body: D.PublishProcedureDto) { return this.svc.publishProcedure(u, procedureId, body.market); }

  @Get('packages/compare') @SurgicalOp('package.compare')
  @ApiOperation({ summary: 'Compare published package templates by templateId' }) @ApiOkResponse(OBJ)
  compare(@Query('ids') ids?: string) { return this.svc.comparePackages((ids ?? '').split(',').map((s) => s.trim()).filter(Boolean)); }

  @Post('packages') @SurgicalOp('package.create')
  @ApiOperation({ summary: 'Maker: create package template draft' }) @ApiOkResponse(OBJ)
  createPkg(@CurrentUser() u: AuthUser, @Body() body: D.PackageCreateDto) { return this.svc.createPackageTemplate(u, body as any); }

  @Post('packages/:id/publish') @SurgicalOp('package.publish')
  @ApiOperation({ summary: 'Checker: publish package template (immutable version; not the creator)' }) @ApiOkResponse(OBJ)
  publishPkg(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.publishPackageTemplate(u, id); }

  @Post('ops/scopes') @SurgicalOp('scope.grant')
  @ApiOperation({ summary: 'Grant or revoke a facility / travel-partner scope (ops)' }) @ApiOkResponse(OBJ)
  scope(@CurrentUser() u: AuthUser, @Body() body: D.ScopeDto) { return this.svc.grantScope(u, body); }

  @Post('ops/facility-resources') @SurgicalOp('facility.resource')
  @ApiOperation({ summary: 'Register or deactivate a bookable facility resource (ops, step-up)' }) @ApiOkResponse(OBJ)
  facilityResource(@CurrentUser() u: AuthUser, @Body() body: D.FacilityResourceDto) { return this.svc.registerFacilityResource(u, body); }

  @Post('clinical-evidence/invalidate') @SurgicalOp('clinical.evidenceInvalidate')
  @ApiOperation({ summary: 'Revoke or downgrade a clinician’s recorded evidence; readiness is withdrawn on every affected case' }) @ApiOkResponse(OBJ)
  invalidateEvidence(@CurrentUser() u: AuthUser, @Body() body: D.EvidenceInvalidateDto) { return this.svc.invalidateClinicianEvidence(u, body.clinicianRef, body.kind as 'REVOKED' | 'DOWNGRADED', body.reason); }

  @Get('cases/:id/finance/ledger') @SurgicalOp('finance.caseLedger')
  @ApiOperation({ summary: 'Case payment ledger: Kiorly Pay states, signed entries and per-provider allocation' }) @ApiOkResponse(OBJ)
  ledger(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.caseLedger(u, id); }

  @Post('cases') @SurgicalOp('case.create')
  @ApiOperation({ summary: 'Patient creates own surgical inquiry / case intake (no diagnosis); subject bound to the principal' }) @ApiOkResponse(OBJ)
  createCase(@CurrentUser() u: AuthUser, @Body() body: D.CreateCaseDto) { return this.svc.createInquiry(u, body); }

  @Get('cases') @SurgicalOp('case.list')
  @ApiOperation({ summary: 'List the cases the principal participates in (relationship-scoped)' }) @ApiOkResponse(OBJ)
  listCases(@CurrentUser() u: AuthUser, @Query('market') market?: string, @Query('journeyStatus') journeyStatus?: string) { return this.svc.listCases(u, { market, journeyStatus }); }

  @Get('cases/:id') @SurgicalOp('case.read')
  @ApiOperation({ summary: 'Get surgical case (role-specific projection)' }) @ApiOkResponse(OBJ)
  getCase(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.getCase(u, id); }

  @Get('cases/:id/workspace') @SurgicalOp('case.workspace')
  @ApiOperation({ summary: 'Role-specific case workspace (patient, clinician, coordinator, finance, ops) with Arabic and English labels' }) @ApiOkResponse(OBJ)
  workspace(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.caseWorkspace(u, id); }

  @Post('cases/:id/coordinator') @SurgicalOp('case.assignCoordinator')
  @ApiOperation({ summary: 'Assign case coordinator (ops)' }) @ApiOkResponse(OBJ)
  assign(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.CoordinatorDto) { return this.svc.assignCoordinator(u, id, body.coordinatorRef); }

  @Post('cases/:id/clinician') @SurgicalOp('case.assignClinician')
  @ApiOperation({ summary: 'Explicit clinician (re)assignment with reason (ops); consent and readiness are withdrawn for re-review' }) @ApiOkResponse(OBJ)
  assignClinician(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.ClinicianAssignDto) { return this.svc.assignClinician(u, id, body.clinicianRef, body.reason); }

  @Post('cases/:id/facility') @SurgicalOp('case.assignFacility')
  @ApiOperation({ summary: 'Bind facility and organisation to the case (ops)' }) @ApiOkResponse(OBJ)
  assignFacility(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.FacilityAssignDto) { return this.svc.assignFacility(u, id, body.facilityRef, body.orgRef); }

  @Post('cases/:id/representatives') @SurgicalOp('representative.grant')
  @ApiOperation({ summary: 'Record a verified guardian / representative grant for one case (ops)' }) @ApiOkResponse(OBJ)
  representative(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.RepresentativeDto) { return this.svc.grantRepresentative(u, id, body); }

  @Post('cases/:id/assessment') @SurgicalOp('clinical.assessment')
  @ApiOperation({ summary: 'Assigned clinician records the assessment outcome' }) @ApiOkResponse(OBJ)
  assessment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.AssessmentDto) { return this.svc.setClinicalAssessment(u, id, body.state as any); }

  @Post('cases/:id/clinical-evidence') @SurgicalOp('clinical.evidence')
  @ApiOperation({ summary: 'Assigned clinician records authoritative clinical evidence (separate from patient intake)' }) @ApiOkResponse(OBJ)
  evidence(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.EvidenceDto) { return this.svc.recordClinicalEvidence(u, id, body); }

  @Post('cases/:id/clinical-evidence/verify') @SurgicalOp('clinical.evidenceVerify')
  @ApiOperation({ summary: 'Checker (ops, not the recorder): verify identity + credentials of the recorded evidence version' }) @ApiOkResponse(OBJ)
  verifyEvidence(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.VerifyEvidenceDto) { return this.svc.verifyClinicalEvidence(u, id, body.identityVerified); }

  @Post('cases/:id/clinical-consent') @SurgicalOp('clinical.consent')
  @ApiOperation({ summary: 'Assigned clinician attests clinical consent for a document version (distinct from quotation acceptance)' }) @ApiOkResponse(OBJ)
  consent(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.ConsentDto) { return this.svc.recordClinicalConsent(u, id, body.docVersion); }

  @Post('cases/:id/clinical-consent/revoke') @SurgicalOp('clinical.consentRevoke')
  @ApiOperation({ summary: 'Patient or assigned clinician revokes clinical consent (withdraws readiness)' }) @ApiOkResponse(OBJ)
  revokeConsent(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.RevokeConsentDto) { return this.svc.revokeClinicalConsent(u, id, body.reason); }

  @Post('cases/:id/readiness/approve') @SurgicalOp('clinical.readiness')
  @ApiOperation({ summary: 'Assigned clinician approves medical readiness from verified authoritative evidence' }) @ApiOkResponse(OBJ)
  readiness(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.approveMedicalReadiness(u, id); }

  @Post('cases/:id/payment-fixture') @SurgicalOp('payment.fixture')
  @ApiOperation({ summary: 'SYNTHETIC-ONLY fixture deposit (fails closed unless an explicitly synthetic environment; production settlement is Kiorly Pay signed events only)' }) @ApiOkResponse(OBJ)
  payFixture(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { paymentRef: string }) {
    return this.svc.recordPaymentFixture(u, id, String(body?.paymentRef ?? '').slice(0, 80));
  }

  @Post('cases/:id/insurance') @SurgicalOp('insurance.set')
  @ApiOperation({ summary: 'Set insurance domain state (UNKNOWN until verified; AUTHORIZED needs an evidence reference)' }) @ApiOkResponse(OBJ)
  insurance(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.InsuranceDto) { return this.svc.setInsuranceState(u, id, body.state as any, body.evidenceRef); }

  @Post('cases/:id/quotations') @SurgicalOp('quote.issue')
  @ApiOperation({ summary: 'Issue personalized quotation from a published template (medical approval bound to the assessing clinician)' }) @ApiOkResponse(OBJ)
  issueQuote(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.QuoteIssueDto) { return this.svc.issueQuotation(u, id, body); }

  @Post('quotations/:quotationId/accept') @SurgicalOp('quote.accept')
  @ApiOperation({ summary: 'Case patient (or verified representative) accepts a quotation; acting role is derived, not selected (not clinical consent)' }) @ApiOkResponse(OBJ)
  acceptQuote(@CurrentUser() u: AuthUser, @Param('quotationId') quotationId: string) { return this.svc.acceptQuotation(u, quotationId); }

  @Post('quotations/:quotationId/decline') @SurgicalOp('quote.decline')
  @ApiOperation({ summary: 'Case patient (or verified representative) declines an issued quotation; it can no longer be accepted' }) @ApiOkResponse(OBJ)
  declineQuote(@CurrentUser() u: AuthUser, @Param('quotationId') quotationId: string) { return this.svc.declineQuotation(u, quotationId); }

  @Post('quotations/:quotationId/expire') @SurgicalOp('quote.expire')
  @ApiOperation({ summary: 'Expire a quotation past validUntil (server clock; idempotent)' }) @ApiOkResponse(OBJ)
  expireQuote(@CurrentUser() u: AuthUser, @Param('quotationId') quotationId: string) { return this.svc.expireQuotation(u, quotationId); }

  @Post('cases/:id/complication') @SurgicalOp('case.complication')
  @ApiOperation({ summary: 'Escalate clinical complication (never blocked by payment disputes)' }) @ApiOkResponse(OBJ)
  complication(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.reportComplication(u, id); }

  @Post('cases/:id/companions') @SurgicalOp('case.companion')
  @ApiOperation({ summary: 'Register companion without clinical access' }) @ApiOkResponse(OBJ)
  async companion(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.CompanionDto) {
    await this.svc.caseFor(u, id, 'OWN_CASE');
    return this.svc.registerCompanion({ caseId: id, companionRef: body.companionRef, accessToClinical: Boolean(body.accessToClinical) });
  }

  @Post('cases/:id/travel-clearance') @SurgicalOp('clinical.travelClearance')
  @ApiOperation({ summary: 'Assigned clinician travel clearance decision (no day-count rules)' }) @ApiOkResponse(OBJ)
  clearance(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.ClearanceDto) { return this.svc.travelClearance(u, id, body.approve); }

  @Get('ops/control-center') @SurgicalOp('ops.controlCenter')
  @ApiOperation({ summary: 'Surgical operations control center queues' }) @ApiOkResponse(OBJ)
  ops(@Query('market') market?: string) { return this.svc.opsControlCenter(market); }

  @Post('ai/assist') @SurgicalOp('ai.assist')
  @ApiOperation({ summary: 'Evaluate AI admin-assist intent (never approves surgery; role derived from the principal)' }) @ApiOkResponse(OBJ)
  aiAssist(@CurrentUser() u: AuthUser, @Body() body: D.AiAssistDto) { return this.svc.evaluateAiAssist(u, body); }

  @Post('finance/scenario') @SurgicalOp('finance.scenario')
  @ApiOperation({ summary: 'Illustrative commercial scenario planner (not investor forecast)' }) @ApiOkResponse(OBJ)
  scenario(@Body() body: Record<string, unknown>) { return this.svc.commercialScenario(body as any); }

  @Post('finance/refund-preview') @SurgicalOp('finance.refundPreview')
  @ApiOperation({ summary: 'Component-level refund preview' }) @ApiOkResponse(OBJ)
  refund(@Body() body: D.RefundPreviewDto) { return this.svc.refundPreview(body.lines as any, body.reason as any); }

  @Post('finance/economics') @SurgicalOp('finance.economics')
  @ApiOperation({ summary: 'SIMULATION from a caller-supplied snapshot (basis CLIENT_SNAPSHOT_SIMULATION) — never an authoritative figure; use GET cases/:id/finance/economics' }) @ApiOkResponse(OBJ)
  economics(@Body() body: D.EconomicsDto) { return this.svc.caseEconomics(body.snapshot as any, (body.costs ?? {}) as any); }

  @Get('cases/:id/finance/economics') @SurgicalOp('finance.caseEconomics')
  @ApiOperation({ summary: 'Authoritative case economics from the accepted quotation + posted ledger facts; unknown values are labelled, not zero' }) @ApiOkResponse(OBJ)
  authoritativeEconomics(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.authoritativeCaseEconomics(u, id); }

  @Get('partners/hospital/:facilityRef/cases') @SurgicalOp('partner.hospitalCases')
  @ApiOperation({ summary: 'Hospital partner portal — facility-scoped case queue (no intake, no evidence)' }) @ApiOkResponse(OBJ)
  hospitalCases(@CurrentUser() u: AuthUser, @Param('facilityRef') facilityRef: string) { return this.svc.hospitalPartnerCases(u, facilityRef); }

  @Post('cases/:id/facility-hold') @SurgicalOp('facility.hold')
  @ApiOperation({ summary: 'Place facility schedule hold on a real interval (server clock; overlap-checked)' }) @ApiOkResponse(OBJ)
  facilityHold(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.FacilityHoldDto) { return this.svc.placeFacilityHold(u, id, body); }

  @Post('cases/:id/facility-hold/confirm') @SurgicalOp('facility.holdConfirm')
  @ApiOperation({ summary: 'Confirm the facility hold (refuses lapsed holds; idempotent)' }) @ApiOkResponse(OBJ)
  facilityHoldConfirm(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.confirmFacilityHold(u, id); }

  @Post('cases/:id/facility-hold/expire') @SurgicalOp('facility.holdExpire')
  @ApiOperation({ summary: 'Expire the facility hold if past its server-side expiry (client time is ignored)' }) @ApiOkResponse(OBJ)
  expireFacilityHold(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.expireFacilityHoldIfDue(u, id); }

  @Post('cases/:id/facility-hold/cancel') @SurgicalOp('facility.holdCancel')
  @ApiOperation({ summary: 'Cancel the facility hold / booking' }) @ApiOkResponse(OBJ)
  facilityHoldCancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.cancelFacilityHold(u, id); }

  @Post('cases/:id/facility-hold/extend') @SurgicalOp('facility.holdExtend')
  @ApiOperation({ summary: 'Extend an unexpired hold within bounds' }) @ApiOkResponse(OBJ)
  facilityHoldExtend(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.HoldExtendDto) { return this.svc.extendFacilityHold(u, id, body.ttlMinutes); }

  @Post('cases/:id/second-opinion') @SurgicalOp('clinical.secondOpinion')
  @ApiOperation({ summary: 'Request linked second-opinion case (not AI suitability)' }) @ApiOkResponse(OBJ)
  secondOpinion(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.requestSecondOpinion(u, id); }

  @Post('cases/:id/interpreter') @SurgicalOp('case.interpreter')
  @ApiOperation({ summary: 'Request or update medical interpreter assignment' }) @ApiOkResponse(OBJ)
  interpreter(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.InterpreterDto) { return this.svc.setInterpreter(u, id, { language: body.language, status: body.status as any }); }

  @Post('cases/:id/link-operation') @SurgicalOp('case.linkOperation')
  @ApiOperation({ summary: 'Link Clinic Operation external ref (Clinic remains SoR)' }) @ApiOkResponse(OBJ)
  linkOp(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.LinkOperationDto) { return this.svc.linkClinicOperation(u, id, body.clinicOperationExternalRef); }

  @Post('cases/:id/procedure-phase') @SurgicalOp('clinical.procedurePhase')
  @ApiOperation({ summary: 'Advance procedure phase overlay (assigned clinician)' }) @ApiOkResponse(OBJ)
  procedurePhase(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.PhaseDto) { return this.svc.advanceProcedurePhase(u, id, body.phase as any); }

  @Post('cases/:id/discharge-plan') @SurgicalOp('clinical.discharge')
  @ApiOperation({ summary: 'Set discharge care plan JSON (assigned clinician)' }) @ApiOkResponse(OBJ)
  discharge(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.DischargeDto) { return this.svc.setDischargeCarePlan(u, id, body.plan); }

  @Post('cases/:id/return-home') @SurgicalOp('clinical.returnHome')
  @ApiOperation({ summary: 'Assigned clinician return-home / travel clearance decision' }) @ApiOkResponse(OBJ)
  returnHome(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.ClearanceDto) { return this.svc.markReturnHomeClearance(u, id, body.approve); }

  @Post('cases/:id/follow-up/start') @SurgicalOp('clinical.followUp')
  @ApiOperation({ summary: 'Start post-journey follow-up (assigned clinician or coordinator)' }) @ApiOkResponse(OBJ)
  followUpStart(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.startFollowUp(u, id); }

  @Post('cases/:id/follow-up/complete') @SurgicalOp('clinical.followUp')
  @ApiOperation({ summary: 'Mark follow-up complete → journey completed' }) @ApiOkResponse(OBJ)
  followUpComplete(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.markFollowUpComplete(u, id); }
}

@ApiTags('surgical-care-travel')
@Controller('surgical-care/travel')
@RequiresFlag(SURGICAL_TRAVEL_FLAG)
@UseGuards(SurgicalPolicyGuard)
export class SurgicalTravelController {
  constructor(private readonly svc: SurgicalCareService) {}

  @Post('reservations') @SurgicalOp('travel.create')
  @ApiOperation({ summary: 'MANUAL-mode accommodation or transport reservation (prerequisites derived from case state)' }) @ApiOkResponse(OBJ)
  create(@CurrentUser() u: AuthUser, @Body() body: D.TravelCreateDto) { return this.svc.createManualTravelReservation(u, body as any); }

  @Post('reservations/:id/expire') @SurgicalOp('travel.expire')
  @ApiOperation({ summary: 'Expire travel hold if past holdExpiresAt (server clock)' }) @ApiOkResponse(OBJ)
  expire(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.expireTravelReservationIfDue(u, id); }

  @Post('reservations/:id/confirm') @SurgicalOp('travel.confirm')
  @ApiOperation({ summary: 'Confirm MANUAL reservation (refuses expired holds; server clock)' }) @ApiOkResponse(OBJ)
  confirm(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.TravelConfirmDto) { return this.svc.confirmTravelReservation(u, id, body.confirmationRef); }

  @Post('reservations/:id/extend') @SurgicalOp('travel.extend')
  @ApiOperation({ summary: 'Extend accommodation check-out (manual)' }) @ApiOkResponse(OBJ)
  extend(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: D.AccommodationExtendDto) { return this.svc.extendAccommodation(u, id, body.newCheckOut); }

  @Get('partners/:partnerId/reservations') @SurgicalOp('travel.partnerQueue')
  @ApiOperation({ summary: 'Travel partner portal — logistics queue (no clinical PHI; own scoped partner only)' }) @ApiOkResponse(OBJ)
  partnerReservations(@CurrentUser() u: AuthUser, @Param('partnerId') partnerId: string) { return this.svc.travelPartnerReservations(u, partnerId); }

  @Post('disruptions') @SurgicalOp('travel.disruption')
  @ApiOperation({ summary: 'Plan journey disruption (no auto medical reschedule)' }) @ApiOkResponse(OBJ)
  disrupt(@CurrentUser() u: AuthUser, @Body() body: D.DisruptionDto) { return this.svc.planDisruptionFor(u, body.kind as any, body.caseRef); }
}
