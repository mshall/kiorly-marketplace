import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put, Query, Req, applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, Public, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { PassportV2JourneyService } from './journey.service';
import { PassportV2ReferralService } from './referral.service';
import { PassportV2ResourceService, type HoldRequest } from './resource.service';
import { PassportV2ShadowService } from './shadow.service';
import { ensureV2On } from './passport-v2-g5-support';
import type { Mode } from './shadow-core';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const SIGNED = () => applyDecorators(...['X-Kiorly-Client-Key', 'X-Kiorly-Timestamp', 'X-Kiorly-Nonce', 'X-Kiorly-Signature', 'X-Kiorly-Org-Ref'].map((h) => ApiHeader({ name: h, required: h !== 'X-Kiorly-Org-Ref' })));
const str = (v: unknown, name: string): string => { if (typeof v !== 'string' || !v) throw badRequest('FIELD_REQUIRED', `${name} is required`); return v; };

/** Patient side of V2 referrals (s13) and bound journeys (s17). The patient is the server-derived subject; nothing here trusts a client-supplied identity. */
@ApiTags('passport-v2-g5')
@Controller('me/passport-v2')
export class PassportV2PatientController {
  constructor(private readonly refs: PassportV2ReferralService, private readonly journeys: PassportV2JourneyService, private readonly res: PassportV2ResourceService) {}
  @ApiOkResponse(OBJ) @Get('referrals') @ApiOperation({ summary: 'My referrals' }) list(@CurrentUser() u: AuthUser) { ensureV2On('REFERRALS'); return this.refs.patientList(u.sub); }
  @ApiOkResponse(OBJ) @Get('referrals/:id') @ApiOperation({ summary: 'One referral with its history' }) one(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.patientGet(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('referrals/:id/share') @HttpCode(200) @ApiOperation({ summary: 'Choose the recipient (patient-led; a financial interest of the issuer must be disclosed)' })
  share(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { ensureV2On('REFERRALS'); return this.refs.patientShare(u.sub, id, { recipientOrgId: str(b.recipientOrgId, 'recipientOrgId'), financialInterest: b.financialInterest === true, disclosed: b.disclosed === true }); }
  @ApiOkResponse(OBJ) @Post('referrals/:id/reassign') @HttpCode(200) @ApiOperation({ summary: 'Pick another provider after a refusal (before work started)' }) reassign(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.patientReassign(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('referrals/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'Cancel' }) cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.patientCancel(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('referrals/:id/confirm-delivery') @HttpCode(200) @ApiOperation({ summary: 'Patient-carried route: confirm the result reached the referring clinician' }) confirm(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.patientConfirmDelivery(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('referrals/:id/withdraw-consent') @HttpCode(200) @ApiOperation({ summary: 'Withdraw consent: recipient access ends now, queued delivery stops, existing copies are not recalled' }) withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.withdraw(u.sub, id); }

  @ApiOkResponse(OBJ) @Post('resources/hold') @HttpCode(201) @ApiOperation({ summary: 'Hold every resource one visit needs (clinician and room, chair, modality and technician...) all-or-nothing' })
  hold(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { ensureV2On('RESOURCES'); return this.res.hold(u.sub, b as unknown as HoldRequest); }
  @ApiOkResponse(OBJ) @Post('resources/plan') @HttpCode(200) @ApiOperation({ summary: 'Dry run of a hold: chosen slots, or which resource fails and why, with the earliest alternative' }) plan(@Body() b: Record<string, unknown>) { ensureV2On('RESOURCES'); return this.res.plan(b as unknown as HoldRequest); }
  @ApiOkResponse(OBJ) @Post('resources/earliest') @HttpCode(200) @ApiOperation({ summary: 'Earliest or same-day bookable start' }) earliest(@Body() b: Record<string, unknown>) { ensureV2On('RESOURCES'); return this.res.earliest(b as never); }
  @ApiOkResponse(OBJ) @Post('resources/reconcile') @HttpCode(200) @ApiOperation({ summary: 'After reconnecting: check slots shown earlier against live capacity' }) reconcile(@Body() b: Record<string, unknown>) { ensureV2On('RESOURCES'); return this.res.reconcile((b.shown ?? []) as never); }

  @ApiOkResponse(OBJ) @Post('journeys/:id/bind') @HttpCode(200) @ApiOperation({ summary: 'Bind an anonymous journey to MY profile after I confirm (rotates the session secret)' })
  bind(@CurrentUser() u: AuthUser, @Param('id') id: string, @Headers('x-journey-session') session: string | undefined, @Body() b: Record<string, unknown>) { ensureV2On('JOURNEY'); return this.journeys.bind(id, session, u.sub, b.confirmed === true); }
  @ApiOkResponse(OBJ) @Post('journeys/:id/revalidate') @HttpCode(200) @ApiOperation({ summary: 'Revalidate price, availability, plan and patient before committing' })
  reval(@CurrentUser() u: AuthUser, @Param('id') id: string, @Headers('x-journey-session') session?: string) { ensureV2On('JOURNEY'); return this.journeys.revalidate(id, session, u.sub); }
  @ApiOkResponse(OBJ) @Post('journeys/:id/commit') @HttpCode(201) @ApiOperation({ summary: 'Commit the bound journey (revalidated, idempotent)' })
  commit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Headers('x-journey-session') session: string | undefined, @Body() b: Record<string, unknown>) { ensureV2On('JOURNEY'); return this.journeys.commit(id, session, u.sub, str(b.idempotencyKey, 'idempotencyKey')); }
}

/** Anonymous journey (s17): no account needed to start, keep and resume a selection. The session secret travels in a header, the resume secret in a request body (the link carries it in the fragment). */
@ApiTags('passport-v2-g5')
@Controller('public/passport-v2/journeys')
export class PassportV2PublicController {
  constructor(private readonly journeys: PassportV2JourneyService) {}
  @Public() @Post() @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Start a journey with the allow-listed selection (service, branch, provider, time, locale, quote). Returns the session secret, resume link and proof once' })
  create(@Body() b: Record<string, unknown>, @Req() req: { headers: Record<string, string | string[] | undefined> }) { ensureV2On('JOURNEY'); const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? 'localhost'); return this.journeys.create(b ?? {}, `https://${host.replace(/[^A-Za-z0-9.:-]/g, '')}`); }
  @Public() @Post('resume') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Resume with the secret (and the proof on another device). Rotates the session secret' })
  resume(@Body() b: Record<string, unknown>, @Headers('x-journey-session') session?: string) { ensureV2On('JOURNEY'); return this.journeys.resume({ secret: str(b.secret, 'secret'), proof: typeof b.proof === 'string' ? b.proof : undefined, session }, null); }
  @Public() @Get(':id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Read the journey (needs the session secret header)' }) get(@Param('id') id: string, @Headers('x-journey-session') session?: string) { ensureV2On('JOURNEY'); return this.journeys.get(id, session); }
  @Public() @Put(':id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Change the selection with the revision you last saw (back button and second tabs cannot overwrite newer choices)' })
  update(@Param('id') id: string, @Headers('x-journey-session') session: string | undefined, @Body() b: Record<string, unknown>) { ensureV2On('JOURNEY'); return this.journeys.update(id, session, Number(b.baseRev), (b.patch ?? {}) as Record<string, unknown>); }
  @Public() @Post(':id/locale') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Change language; the selection and quote are kept' }) locale(@Param('id') id: string, @Headers('x-journey-session') session: string | undefined, @Body() b: Record<string, unknown>) { ensureV2On('JOURNEY'); return this.journeys.setLocale(id, session, String(b.locale ?? '')); }
  @Public() @Post(':id/verification-pending') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Sign-in was interrupted: wait without losing the selection' }) pending(@Param('id') id: string, @Headers('x-journey-session') session?: string) { ensureV2On('JOURNEY'); return this.journeys.markVerificationPending(id, session); }
  @Public() @Delete(':id') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Discard the journey' }) revoke(@Param('id') id: string, @Headers('x-journey-session') session?: string) { ensureV2On('JOURNEY'); return this.journeys.revoke(id, session); }
}

/** Provider side (signed partner request): the authenticated organisation is the only actor and the only organisation whose referrals it can touch. */
@ApiTags('partner')
@Controller('partner/passport-v2')
export class PassportV2PartnerController {
  constructor(private readonly auth: PassportPartnerAuthService, private readonly refs: PassportV2ReferralService, private readonly res: PassportV2ResourceService) {}
  private async org(req: PassportPartnerReq) { const a = await this.auth.authenticate(req); return a.tenantOrgRef ?? a.orgRef; }
  @Public() @SIGNED() @Post('referrals') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Issue a referral by a named clinician (idempotent on the order reference: no duplicate orders)' })
  async issue(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { ensureV2On('REFERRALS'); return this.refs.issue(await this.org(req), str(b.clinicianId, 'clinicianId'), b as never); }
  @Public() @SIGNED() @Get('referrals/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Issuer view: state, accountable owner, overdue status and history' }) async issuerGet(@Req() req: PassportPartnerReq, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.issuerGet(await this.org(req), id); }
  @Public() @SIGNED() @Post('referrals/:id/share') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Share on the patient behalf with the patient confirmation and any financial interest disclosed' })
  async issuerShare(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { ensureV2On('REFERRALS'); return this.refs.issuerShare(await this.org(req), id, { recipientOrgId: str(b.recipientOrgId, 'recipientOrgId'), patientConfirmed: b.patientConfirmed === true, financialInterest: b.financialInterest === true, disclosed: b.disclosed === true }); }
  @Public() @SIGNED() @Post('referrals/:id/reassign') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Re-route after a refusal (before work started)' }) async reassign(@Req() req: PassportPartnerReq, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.issuerReassign(await this.org(req), id); }
  @Public() @SIGNED() @Post('referrals/:id/cancel') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Cancel' }) async cancel(@Req() req: PassportPartnerReq, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.issuerCancel(await this.org(req), id); }
  @Public() @SIGNED() @Post('referrals/:id/acknowledge') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Professional acknowledgement by a named clinician of the issuing organisation (needs a delivery receipt first)' })
  async ack(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { ensureV2On('REFERRALS'); return this.refs.acknowledge(await this.org(req), str(b.clinicianId, 'clinicianId'), id); }
  @Public() @SIGNED() @Post('referrals/:id/close') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Close with a follow-up decision' }) async close(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { ensureV2On('REFERRALS'); return this.refs.close(await this.org(req), id, String(b.followUp ?? '')); }

  @Public() @SIGNED() @Get('referral-inbox') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Referrals currently shared with this organisation' }) async inbox(@Req() req: PassportPartnerReq) { ensureV2On('REFERRALS'); return this.refs.recipientInbox(await this.org(req)); }
  @Public() @SIGNED() @Get('referral-inbox/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The minimum payload, only while this organisation is the current recipient and consent is active (first read marks it viewed)' }) async read(@Req() req: PassportPartnerReq, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.recipientRead(await this.org(req), id); }
  @Public() @SIGNED() @Post('referral-inbox/:id/:action') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Recipient step: accept, reject, schedule, start, complete, publish-result, correct' })
  async act(@Req() req: PassportPartnerReq, @Param('id') id: string, @Param('action') action: string, @Body() b: Record<string, unknown>) {
    ensureV2On('REFERRALS'); if (!['accept', 'reject', 'schedule', 'start', 'complete', 'publish-result', 'correct'].includes(action)) throw badRequest('INVALID_ACTION', 'unknown action');
    return this.refs.recipientAct(await this.org(req), id, action as never, { note: typeof b.note === 'string' ? b.note : undefined });
  }
  @Public() @SIGNED() @Post('referral-inbox/:id/billable') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record the single billable of this referral (a second claim is refused)' }) async bill(@Req() req: PassportPartnerReq, @Param('id') id: string) { ensureV2On('REFERRALS'); return this.refs.recordBillable(await this.org(req), id); }

  @Public() @SIGNED() @Put('resources/:resourceId/profile') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Skills and service areas of one resource (technician, nurse, modality)' })
  async profile(@Req() req: PassportPartnerReq, @Param('resourceId') rid: string, @Body() b: Record<string, unknown>) { ensureV2On('RESOURCES'); return this.res.setProfile(await this.org(req), rid, { skills: b.skills as string[], areas: b.areas as string[] }); }
}

/** Control Center: delivery receipts (test sink), timers, and Shadow Mode. Reads: ops roles. Writes: super admin seats. */
@ApiTags('passport-v2-g5')
@Controller('admin/passport-v2')
export class PassportV2AdminController {
  constructor(private readonly refs: PassportV2ReferralService, private readonly shadow: PassportV2ShadowService, private readonly journeys: PassportV2JourneyService) {}
  @SuperAdminOnly() @Post('referrals/:id/delivery-receipt') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record a delivery receipt from the messaging test sink (duplicates and superseded revisions are ignored)' })
  receipt(@Param('id') id: string, @Body() b: Record<string, unknown>) { ensureV2On('REFERRALS'); return this.refs.deliveryReceipt(id, { callbackId: str(b.callbackId, 'callbackId'), receiptId: str(b.receiptId, 'receiptId'), revision: Number(b.revision) }); }
  @SuperAdminOnly() @Post('referrals/sweep') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Run the timeout sweep (expiry and escalation)' }) sweep() { ensureV2On('REFERRALS'); return this.refs.sweep(); }
  @SuperAdminOnly() @Post('journeys/purge') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Purge expired anonymous journeys' }) purge() { ensureV2On('JOURNEY'); return this.journeys.purgeExpired(); }

  @OpsOnly() @Get('shadow/table') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The mode transition table (generated from the one launch state machine) and the pause matrix' }) table() { ensureV2On('SHADOW'); return this.shadow.table(); }
  @OpsOnly() @Get('shadow/scopes/:id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Mode of one scope; readiness is returned beside it, never inside it' }) mode(@Param('id') id: string) { ensureV2On('SHADOW'); return this.shadow.modeOfScope(id); }
  @OpsOnly() @Get('shadow/scopes/:id/check') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Dry check of a mode move (nothing is applied)' }) check(@Param('id') id: string, @Query('to') to: string) { ensureV2On('SHADOW'); return this.shadow.check(id, to as Mode); }
  @OpsOnly() @Post('shadow/resolve') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Effective mode for a context: the most restrictive applicable scope wins' }) resolve(@Body() b: Record<string, unknown>) { ensureV2On('SHADOW'); return this.shadow.resolve(b as never); }
  @SuperAdminOnly() @Put('shadow/scopes/:id/overlay') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Turn the shadow overlay on or off (closed scope, isolated TEST only)' }) overlay(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { ensureV2On('SHADOW'); return this.shadow.setOverlay(u, id, b.on === true); }
  @SuperAdminOnly() @Put('shadow/scopes/:id/dimensions') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Set branch and product dimensions of a scope' }) dims(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { ensureV2On('SHADOW'); return this.shadow.setDimensions(u, id, b as never); }
  @SuperAdminOnly() @Post('shadow/runs') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Run the isolated synthetic exercise and record the zero-live-mutation proof' }) run(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { ensureV2On('SHADOW'); return this.shadow.run(u, b as never); }
  @OpsOnly() @Get('shadow/runs') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Earlier shadow runs' }) runs() { ensureV2On('SHADOW'); return this.shadow.runs(); }
}
