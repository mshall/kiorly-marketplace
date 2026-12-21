import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '@kiorly/platform/common/auth';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { RaAgencyService } from './ra-agency.service';
import { RaCoreService } from './ra-core.service';
import { RaFinanceService } from './ra-finance.service';
import { RaOversightService } from './ra-oversight.service';
import { RaOp, RaPolicyGuard, type RaOpName } from './ra.policy';
import { RA_FLAG } from './ra.shared';
import * as D from './revenue-assurance.dto';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

const clean = <T extends Record<string, string | undefined>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => !!v)) as { [K in keyof T]?: string };
/** Approval has its own route (second person + step-up); the ordinary advance route never approves. */
const notApproval = (b: D.AdvanceDto) => (b.to === 'APPROVED' ? { ...b, to: 'APPROVAL_NEEDS_APPROVE_ROUTE' } : b);

/** Staff (finance / operations) revenue assurance. Every handler names a policy; the whole surface is behind the launch-locked flag. */
@ApiTags('revenue-assurance')
@Controller('revenue-assurance')
@RequiresFlag(RA_FLAG)
@UseGuards(RaPolicyGuard)
export class RevenueAssuranceController {
  constructor(private readonly core: RaCoreService, private readonly fin: RaFinanceService, private readonly ops: RaOversightService, private readonly agency: RaAgencyService) {}

  @Get('workspace') @RaOp('ra.read') @ApiOperation({ summary: 'Revenue assurance workspace' }) @ApiOkResponse(OBJ)
  workspace(@Query() q: D.WorkspaceQuery) { return this.ops.workspace(q); }

  @Post('cases/:caseId') @RaOp('ra.record') @ApiOperation({ summary: 'Open the commercial face of a case' }) @ApiOkResponse(OBJ)
  openCase(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.OpenCaseDto) { return this.core.openCase(u, caseId, b.agencyRef); }

  @Get('cases/:caseId/trace') @RaOp('ra.read') @ApiOperation({ summary: 'Drill-down: every figure of one case' }) @ApiOkResponse(OBJ)
  trace(@Param('caseId') caseId: string) { return this.ops.trace(caseId); }

  @Get('cases/:caseId/summary') @RaOp('ra.read') @ApiOperation({ summary: 'Rule-based evidence summary' }) @ApiOkResponse(OBJ)
  summary(@Param('caseId') caseId: string) { return this.ops.caseSummary(caseId); }

  @Get('cases/:caseId/advisor') @RaOp('ra.read') @ApiOperation({ summary: 'Advisor: explanation and suggested authorised steps' }) @ApiOkResponse(OBJ)
  advisor(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Query('lang') lang?: string) { return this.ops.advise(u, caseId, lang === 'ar' ? 'ar' : 'en'); }

  @Get('advisor/queue') @RaOp('ra.read') @ApiOperation({ summary: 'Advisor: prioritised review queue and recurring weaknesses' }) @ApiOkResponse(OBJ)
  advisorQueue() { return this.ops.advisorQueue(); }

  @Post('cases/:caseId/attribution') @RaOp('ra.record') @ApiOperation({ summary: 'Record acquisition attribution' }) @ApiOkResponse(OBJ)
  attribution(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.AttributionDto) { return this.core.recordAttribution(u, caseId, b); }

  @Get('cases/:caseId/attribution') @RaOp('ra.read') @ApiOperation({ summary: 'Attribution history' }) @ApiOkResponse(OBJ)
  attributionHistory(@Param('caseId') caseId: string) { return this.core.attributionHistory(caseId); }

  @Post('cases/:caseId/attribution/corrections') @RaOp('ra.record') @ApiOperation({ summary: 'Maker: request an attribution correction' }) @ApiOkResponse(OBJ)
  correct(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.CorrectionDto) { return this.core.requestCorrection(u, caseId, b); }

  @Get('attribution/corrections') @RaOp('ra.read') @ApiOperation({ summary: 'Attribution corrections' }) @ApiOkResponse(OBJ)
  corrections(@Query('state') state?: string) { return this.core.corrections(state); }

  @Post('attribution/corrections/:id/decision') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: decide a correction' }) @ApiOkResponse(OBJ)
  decideCorrection(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.DecideDto) { return this.core.decideCorrection(u, id, b.approve); }

  @Post('attribution/policies') @RaOp('ra.record') @ApiOperation({ summary: 'Maker: draft an attribution window policy' }) @ApiOkResponse(OBJ)
  draftPolicy(@CurrentUser() u: AuthUser, @Body() b: D.PolicyDto) { return this.core.draftPolicy(u, b); }

  @Post('attribution/policies/:id/approve') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: approve a window policy' }) @ApiOkResponse(OBJ)
  approvePolicy(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.PolicyApproveDto) { return this.core.approvePolicy(u, id, b.legalApprovalRef); }

  @Get('attribution/policies') @RaOp('ra.read') @ApiOperation({ summary: 'Window policies' }) @ApiOkResponse(OBJ)
  policies() { return this.core.policies(); }

  @Post('existing-patient/:id/decision') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: decide an existing-patient claim' }) @ApiOkResponse(OBJ)
  decideExisting(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.DecideDto) { return this.core.decideExistingPatient(u, id, b.approve); }

  @Post('agreements') @RaOp('ra.record') @ApiOperation({ summary: 'Maker: draft a commercial agreement version' }) @ApiOkResponse(OBJ)
  draftAgreement(@CurrentUser() u: AuthUser, @Body() b: D.RaAgreementDto) { return this.core.draftAgreement(u, b); }

  @Post('agreements/:id/approve') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: approve an agreement version' }) @ApiOkResponse(OBJ)
  approveAgreement(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.core.approveAgreement(u, id); }

  @Post('agreements/:id/terminate') @RaOp('ra.approve') @ApiOperation({ summary: 'Terminate an agreement' }) @ApiOkResponse(OBJ)
  terminate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.RaReasonDto) { return this.core.terminateAgreement(u, id, b.reason); }

  @Get('agreements') @RaOp('ra.read') @ApiOperation({ summary: 'Agreements' }) @ApiOkResponse(OBJ)
  agreements(@Query('partyRef') partyRef?: string) { return this.core.agreements(partyRef); }

  @Post('cases/:caseId/evidence') @RaOp('ra.record') @ApiOperation({ summary: 'Record completion evidence from a system source' }) @ApiOkResponse(OBJ)
  evidence(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.RaEvidenceDto) { return this.core.staffEvidence(u, caseId, b); }

  @Get('cases/:caseId/evidence') @RaOp('ra.read') @ApiOperation({ summary: 'Evidence and confidence' }) @ApiOkResponse(OBJ)
  caseEvidence(@Param('caseId') caseId: string) { return this.core.caseEvidence(caseId); }

  @Get('cases/:caseId/entitlement') @RaOp('ra.read') @ApiOperation({ summary: 'Entitlement preview (not revenue)' }) @ApiOkResponse(OBJ)
  entitlement(@Param('caseId') caseId: string) { return this.fin.evaluate(caseId); }

  @Post('cases/:caseId/fees') @RaOp('ra.record') @ApiOperation({ summary: 'Maker: post the fee obligation and snapshot the terms' }) @ApiOkResponse(OBJ)
  postFee(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.PostFeeDto) { return this.fin.postFee(u, caseId, b.agreementKey); }

  @Get('fees') @RaOp('ra.read') @ApiOperation({ summary: 'Fee obligations' }) @ApiOkResponse(OBJ)
  fees(@Query('state') state?: string, @Query('payerPartyRef') payerPartyRef?: string, @Query('caseId') caseId?: string) { return this.fin.fees(clean({ state, payerPartyRef, caseId })); }

  @Get('fees/:id/events') @RaOp('ra.read') @ApiOperation({ summary: 'Fee history' }) @ApiOkResponse(OBJ)
  feeEvents(@Param('id') id: string) { return this.fin.feeEvents(id); }

  @Post('fees/:id/invoice') @RaOp('ra.record') @ApiOperation({ summary: 'Maker: propose the invoice' }) @ApiOkResponse(OBJ)
  invoice(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.InvoiceDto) { return this.fin.proposeInvoice(u, id, b.invoiceRef); }

  @Post('fees/:id/invoice/approve') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: approve the invoice' }) @ApiOkResponse(OBJ)
  approveInvoice(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.fin.approveInvoice(u, id); }

  @Post('fees/:id/collections') @RaOp('ra.record') @ApiOperation({ summary: 'Record a collection' }) @ApiOkResponse(OBJ)
  collect(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.CollectDto) { return this.fin.collect(u, id, b); }

  @Post('fees/:id/adjustments') @RaOp('ra.record') @ApiOperation({ summary: 'Maker: propose a waiver, reversal or write-off' }) @ApiOkResponse(OBJ)
  adjust(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.AdjustDto) { return this.fin.proposeAdjustment(u, id, b); }

  @Post('fees/:id/adjustments/approve') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: approve the adjustment' }) @ApiOkResponse(OBJ)
  approveAdjust(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.fin.approveAdjustment(u, id); }

  @Get('statements') @RaOp('ra.read') @ApiOperation({ summary: 'Partner statements' }) @ApiOkResponse(OBJ)
  statements(@Query('partnerRef') partnerRef?: string) { return this.fin.statements(partnerRef); }

  @Post('statements/:id/decision') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: approve and reconcile a statement' }) @ApiOkResponse(OBJ)
  decideStatement(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.DecideDto) { return this.fin.decideStatement(u, id, b.approve); }

  @Get('direct-payments') @RaOp('ra.read') @ApiOperation({ summary: 'Payments patients made straight to partners' }) @ApiOkResponse(OBJ)
  directPayments(@Query('state') state?: string) { return this.core.directPayments(state); }

  @Post('direct-payments/:id/decision') @RaOp('ra.approve') @ApiOperation({ summary: 'Verify or reject a reported direct payment' }) @ApiOkResponse(OBJ)
  decideDirectPayment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.DecideDto) { return this.core.decideDirectPayment(u, id, b.approve); }

  @Post('scan') @RaOp('ra.record') @ApiOperation({ summary: 'Run the deterministic detection rules' }) @ApiOkResponse(OBJ)
  scan(@CurrentUser() u: AuthUser) { return this.ops.scan(u); }

  @Get('alerts') @RaOp('ra.read') @ApiOperation({ summary: 'Exceptions with evidence' }) @ApiOkResponse(OBJ)
  alerts(@Query('status') status?: string, @Query('severity') severity?: string, @Query('caseId') caseId?: string, @Query('partnerRef') partnerRef?: string) { return this.ops.alerts(clean({ status, severity, caseId, partnerRef })); }

  @Post('alerts/:id/investigation') @RaOp('ra.record') @ApiOperation({ summary: 'Open an investigation' }) @ApiOkResponse(OBJ)
  openInvestigation(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.NoteDto) { return this.ops.openInvestigation(u, id, b.note); }

  @Get('investigations') @RaOp('ra.read') @ApiOperation({ summary: 'Investigation queue' }) @ApiOkResponse(OBJ)
  investigations(@Query('state') state?: string) { return this.ops.investigations(state); }

  @Post('investigations/:id/advance') @RaOp('ra.record') @ApiOperation({ summary: 'Advance one step (not approval)' }) @ApiOkResponse(OBJ)
  advance(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.AdvanceDto) { return this.ops.advance(u, id, notApproval(b)); }

  @Post('investigations/:id/approve') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: approve the proposed resolution' }) @ApiOkResponse(OBJ)
  approveResolution(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.NoteDto) { return this.ops.advance(u, id, { to: 'APPROVED', note: b.note }); }

  @Get('investigations/:id/history') @RaOp('ra.read') @ApiOperation({ summary: 'Investigation history' }) @ApiOkResponse(OBJ)
  investigationHistory(@Param('id') id: string) { return this.ops.history('INVESTIGATION', id); }

  @Get('disputes') @RaOp('ra.read') @ApiOperation({ summary: 'Commercial disputes' }) @ApiOkResponse(OBJ)
  disputes(@Query('state') state?: string) { return this.ops.disputes(clean({ state })); }

  @Post('disputes/:id/decision') @RaOp('ra.approve') @ApiOperation({ summary: 'Progress or decide a dispute' }) @ApiOkResponse(OBJ)
  decideDispute(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.DisputeDecisionDto) { return this.ops.decideDispute(u, id, b); }

  @Get('disputes/:id/history') @RaOp('ra.read') @ApiOperation({ summary: 'Dispute history' }) @ApiOkResponse(OBJ)
  disputeHistory(@Param('id') id: string) { return this.ops.history('DISPUTE', id); }

  @Post('remedies') @RaOp('ra.record') @ApiOperation({ summary: 'Maker: propose a contractual remedy' }) @ApiOkResponse(OBJ)
  proposeRemedy(@CurrentUser() u: AuthUser, @Body() b: D.RemedyDto) { return this.ops.proposeRemedy(u, b); }

  @Post('remedies/:id/decision') @RaOp('ra.approve') @ApiOperation({ summary: 'Checker: decide a remedy (nothing is executed)' }) @ApiOkResponse(OBJ)
  decideRemedy(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: D.DecideDto) { return this.ops.decideRemedy(u, id, b.approve); }

  @Get('remedies') @RaOp('ra.read') @ApiOperation({ summary: 'Remedies' }) @ApiOkResponse(OBJ)
  remedies() { return this.ops.remedies(); }

  @Get('partners/:partnerRef/indicators') @RaOp('ra.read') @ApiOperation({ summary: 'Explainable partner indicators' }) @ApiOkResponse(OBJ)
  indicators(@Param('partnerRef') partnerRef: string, @Query('kind') kind?: string) { return this.ops.partnerIndicators(partnerRef, kind === 'AGENCY' ? 'AGENCY' : 'HOSPITAL'); }

  @Post('access/agency') @RaOp('ra.access.grant') @ApiOperation({ summary: 'Grant or revoke agency portal access' }) @ApiOkResponse(OBJ)
  grantAccess(@CurrentUser() u: AuthUser, @Body() b: D.AccessDto) { return this.core.grantAgencyAccess(u, b); }

}

/** Partner, clinician and patient routes. Partner routes are additionally scoped by the service to the organisations granted to the principal. */
@ApiTags('revenue-assurance')
@Controller('revenue-assurance')
@RequiresFlag(RA_FLAG)
@UseGuards(RaPolicyGuard)
export class RevenueAssurancePartnerController {
  constructor(private readonly core: RaCoreService, private readonly fin: RaFinanceService, private readonly ops: RaOversightService, private readonly agency: RaAgencyService) {}

  @Get('partner/:partyRef/overview') @RaOp('partner.read') @ApiOperation({ summary: 'Own cases, fees, agreements and disputes' }) @ApiOkResponse(OBJ)
  overview(@CurrentUser() u: AuthUser, @Param('partyRef') partyRef: string) { return this.ops.partnerOverview(u, partyRef); }

  @Post('partner/cases/:caseId/evidence') @RaOp('partner.write') @ApiOperation({ summary: 'Hospital or agency completion report' }) @ApiOkResponse(OBJ)
  partnerEvidence(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.RaEvidenceDto) { return this.core.partnerEvidence(u, caseId, b); }

  @Post('partner/cases/:caseId/attribution/corrections') @RaOp('partner.write') @ApiOperation({ summary: 'Partner requests an attribution correction' }) @ApiOkResponse(OBJ)
  partnerCorrection(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.CorrectionDto) { return this.core.requestCorrection(u, caseId, b); }

  @Post('partner/cases/:caseId/existing-patient') @RaOp('partner.write') @ApiOperation({ summary: 'Existing-patient claim with minimum evidence' }) @ApiOkResponse(OBJ)
  existingPatient(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.ExistingPatientDto) { return this.core.claimExistingPatient(u, caseId, b); }

  @Post('partner/cases/:caseId/direct-payments') @RaOp('partner.write') @ApiOperation({ summary: 'Report a payment the patient made to you' }) @ApiOkResponse(OBJ)
  reportDirectPayment(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.DirectPaymentDto) { return this.core.reportDirectPayment(u, caseId, b); }

  @Post('partner/statements') @RaOp('partner.approve') @ApiOperation({ summary: 'Submit a statement' }) @ApiOkResponse(OBJ)
  submitStatement(@CurrentUser() u: AuthUser, @Body() b: D.StatementDto) { return this.fin.submitStatement(u, b); }

  @Get('partner/:partyRef/statements') @RaOp('partner.read') @ApiOperation({ summary: 'Own statements' }) @ApiOkResponse(OBJ)
  partnerStatements(@CurrentUser() u: AuthUser, @Param('partyRef') partyRef: string) { return this.fin.partnerStatements(u, partyRef); }

  @Post('partner/:partyRef/fees/:feeId/checkout') @RaOp('partner.approve') @ApiOperation({ summary: 'Pay an invoiced fee through Kiorly Pay' }) @ApiOkResponse(OBJ)
  checkout(@CurrentUser() u: AuthUser, @Param('partyRef') partyRef: string, @Param('feeId') feeId: string) { return this.fin.checkout(u, partyRef, feeId); }

  @Post('partner/disputes') @RaOp('partner.write') @ApiOperation({ summary: 'Raise a dispute with evidence' }) @ApiOkResponse(OBJ)
  raiseDispute(@CurrentUser() u: AuthUser, @Body() b: D.DisputeDto) { return this.ops.raiseDispute(u, b); }

  @Get('agency/:orgRef/command-center') @RaOp('partner.read') @ApiOperation({ summary: 'Agency executive command center' }) @ApiOkResponse(OBJ)
  commandCenter(@CurrentUser() u: AuthUser, @Param('orgRef') orgRef: string) { return this.agency.commandCenter(u, orgRef); }

  @Post('agency/:orgRef/costs') @RaOp('partner.write') @ApiOperation({ summary: 'Record a private case cost' }) @ApiOkResponse(OBJ)
  addCost(@CurrentUser() u: AuthUser, @Param('orgRef') orgRef: string, @Body() b: D.CostDto) { return this.agency.addCost(u, orgRef, b); }

  @Post('agency/:orgRef/actions/refresh') @RaOp('partner.write') @ApiOperation({ summary: 'Detect action center items' }) @ApiOkResponse(OBJ)
  refreshActions(@CurrentUser() u: AuthUser, @Param('orgRef') orgRef: string, @Body() b: D.RefreshDto) { return this.agency.refreshActions(u, orgRef, b); }

  @Get('agency/:orgRef/actions') @RaOp('partner.read') @ApiOperation({ summary: 'Action center' }) @ApiOkResponse(OBJ)
  actions(@CurrentUser() u: AuthUser, @Param('orgRef') orgRef: string) { return this.agency.actions(u, orgRef); }

  @Post('agency/:orgRef/actions/:id/transition') @RaOp('partner.write') @ApiOperation({ summary: 'Move an action through its lifecycle' }) @ApiOkResponse(OBJ)
  transition(@CurrentUser() u: AuthUser, @Param('orgRef') orgRef: string, @Param('id') id: string, @Body() b: D.ActionDto) { return this.agency.transition(u, orgRef, id, b); }

  @Post('agency/:orgRef/twin') @RaOp('partner.read') @ApiOperation({ summary: 'Business twin simulation' }) @ApiOkResponse(OBJ)
  twin(@CurrentUser() u: AuthUser, @Param('orgRef') orgRef: string, @Body() b: D.TwinDto) { return this.agency.twin(u, orgRef, b); }

  @Post('clinician/cases/:caseId/evidence') @RaOp('evidence.clinician') @ApiOperation({ summary: 'Assigned surgeon completion report' }) @ApiOkResponse(OBJ)
  clinicianEvidence(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.RaEvidenceDto) { return this.core.clinicianEvidence(u, caseId, b); }

  @Post('my/cases/:caseId/confirmation') @RaOp('patient.own') @ApiOperation({ summary: 'Optional patient confirmation' }) @ApiOkResponse(OBJ)
  confirm(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Body() b: D.PatientConfirmationDto) { return this.core.patientConfirmation(u, caseId, b); }

  @Get('my/cases/:caseId/journey') @RaOp('patient.own') @ApiOperation({ summary: 'The patient own journey: package contents, travel and connected services' }) @ApiOkResponse(OBJ)
  journey(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string) { return this.core.patientJourney(u, caseId); }

  @Post('my/cases/:caseId/direct-payments/:id/answer') @RaOp('patient.own') @ApiOperation({ summary: 'Confirm or deny a payment a partner says you made' }) @ApiOkResponse(OBJ)
  answerDirectPayment(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string, @Param('id') id: string, @Body() b: D.DirectPaymentAnswerDto) { return this.core.answerDirectPayment(u, caseId, id, b.confirmed); }

  @Get('my/cases/:caseId/payments') @RaOp('patient.own') @ApiOperation({ summary: 'The patient own payment record' }) @ApiOkResponse(OBJ)
  myPayments(@CurrentUser() u: AuthUser, @Param('caseId') caseId: string) { return this.core.patientPaymentRecord(u, caseId); }

}
