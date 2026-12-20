import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, UseGuards, applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createHash, randomUUID } from 'node:crypto';
import { Public } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { PassportBookingService } from './booking.service';
import { PassportListingService } from './listing.service';
import { PassportCareGuard } from './passport-care.guard';
import { PassportServiceRequestService } from './service-request.service';
import { PassportTrustService } from './trust.service';
import type { RequestState } from './service-request-core';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const SIGNED = () => applyDecorators(...['X-Kiorly-Client-Key', 'X-Kiorly-Timestamp', 'X-Kiorly-Nonce', 'X-Kiorly-Signature', 'X-Kiorly-Org-Ref'].map((h) => ApiHeader({ name: h, required: h !== 'X-Kiorly-Org-Ref' })));
/** Origins only the authenticated provider may set. MARKETPLACE is never one of them. */
const PROVIDER_ORIGINS = ['PROVIDER_DIRECT', 'WALK_IN', 'PROVIDER_WEBSITE', 'EXTERNAL_INTEGRATION', 'FOLLOW_UP', 'REFERRAL', 'WHATSAPP', 'PORTAL', 'MOBILE'];

/**
 * Provider side of listings, capacity, booking, service requests and trust (PASSPORT_SCALE_01). Signed Kiorly partner request: the authenticated organisation is the actor and the
 * only organisation whose records it can touch; another organisation's id is the same 404 as an unknown one.
 */
@ApiTags('partner')
@UseGuards(PassportCareGuard)
@Controller('partner/passport-care')
export class PassportCarePartnerController {
  constructor(
    private readonly auth: PassportPartnerAuthService, private readonly listings: PassportListingService, private readonly book: PassportBookingService,
    private readonly reqs: PassportServiceRequestService, private readonly trust: PassportTrustService,
  ) {}
  private async org(req: PassportPartnerReq) { const a = await this.auth.authenticate(req); const org = a.tenantOrgRef ?? a.orgRef; return { org, actor: `org:${org}` }; }

  // ── listings (s09) ──
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Put('listings') @ApiOperation({ summary: 'Create or edit a private listing draft (new version if the current one is live); returns readiness, errors, diff, stale warnings and preview' })
  async draft(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.listings.saveDraft(org, actor, b as never); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('listings') @ApiOperation({ summary: 'Own listing versions' })
  async list(@Req() req: PassportPartnerReq) { const { org } = await this.org(req); return this.listings.list(org); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('listings/:id') @ApiOperation({ summary: 'One version: readiness contributions and fixes, field errors, comparison with the source, preview' })
  async one(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); return this.listings.get(org, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('listings/:id/log') @ApiOperation({ summary: 'Publication log' })
  async log(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); return this.listings.events(org, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('listings/:id/submit') @HttpCode(200) @ApiOperation({ summary: 'Submit for approval' })
  async submit(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org, actor } = await this.org(req); return this.listings.submit(org, actor, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('listings/:id/consent') @HttpCode(200) @ApiOperation({ summary: 'Explicit agreement to publish this version under the current terms' })
  async consent(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.listings.consent(org, actor, id, { termsVersion: String(b.termsVersion ?? ''), agree: b.agree === true }); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('listings/:id/publish') @HttpCode(200) @ApiOperation({ summary: 'Publish an approved, consented version when every hard gate holds' })
  async publish(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org, actor } = await this.org(req); return this.listings.publish(org, actor, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('listings/:id/pause') @HttpCode(200) @ApiOperation({ summary: 'Pause discovery: new marketplace bookings stop; every other booking path and every existing booking continue' })
  async pause(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org, actor } = await this.org(req); return this.listings.pause(org, actor, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('listings/:id/resume') @HttpCode(200) @ApiOperation({ summary: 'Resume a paused listing' })
  async resume(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org, actor } = await this.org(req); return this.listings.resume(org, actor, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('listings/:id/unpublish') @HttpCode(200) @ApiOperation({ summary: 'Unpublish' })
  async unpublish(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org, actor } = await this.org(req); return this.listings.unpublish(org, actor, id); }

  // ── capacity and booking (s10) ──
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Put('capacity') @ApiOperation({ summary: 'Publish bookable capacity for one resource and local day (time zone and DST aware)' })
  async capacity(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); return this.book.publishCapacity(org, b as never); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('calendar-sync') @HttpCode(200) @ApiOperation({ summary: 'Report a fresh external calendar snapshot for a resource: free overlapping slots are blocked, booked ones become PENDING with alternates' })
  async sync(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); return this.book.reconcileExternal(org, b as never); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('reservations') @HttpCode(201) @ApiOperation({ summary: 'Reserve for a patient from the provider side (walk-in, direct, website, integration); origin is never MARKETPLACE here' })
  async reserve(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) {
    const { org } = await this.org(req);
    const origin = String(b.origin ?? 'PROVIDER_DIRECT');
    if (!PROVIDER_ORIGINS.includes(origin)) throw badRequest('ORIGIN_NOT_ALLOWED', 'A provider cannot create a marketplace-origin booking');
    const sub = typeof b.patientSub === 'string' && b.patientSub ? b.patientSub : `walkin:${org}:${createHash('sha256').update(String(b.idempotencyKey ?? randomUUID())).digest('hex').slice(0, 16)}`;
    const out = await this.book.reserve(sub, { slotIds: b.slotIds as string[], idempotencyKey: b.idempotencyKey as string, origin, assistingChannel: b.assistingChannel as string | undefined, needsPayment: b.needsPayment === true, serviceCode: b.serviceCode as string | undefined, agreementVersion: b.agreementVersion as string | undefined });
    return out;
  }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('reservations/:id') @ApiOperation({ summary: 'Own reservation' })
  async getRes(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); return this.book.get(null, org, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('reservations/:id/payment-callback') @HttpCode(200) @ApiOperation({ summary: 'Payment outcome for a reservation (late callbacks are decided, never resurrect a cancellation; replays are no-ops)' })
  async cb(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); return this.book.paymentCallback(org, id, { callbackId: String(b.callbackId ?? ''), paymentRef: String(b.paymentRef ?? '') }); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('reservations/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'Provider cancellation (counts in slot reliability and provider cancellation)' })
  async cancel(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); return this.book.cancel({ orgId: org }, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('reservations/:id/reschedule') @HttpCode(200) @ApiOperation({ summary: 'Provider reschedule (the original stays until the replacement commits)' })
  async resched(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); return this.book.reschedule({ orgId: org }, id, { slotIds: b.slotIds as string[], idempotencyKey: b.idempotencyKey as string }); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('reservations/:id/complete') @HttpCode(200) @ApiOperation({ summary: 'Mark the visit completed (feeds trust indicators and makes it review-eligible)' })
  async complete(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); return this.book.complete(org, id, { startedAt: b.startedAt as string | undefined }); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('reservations/:id/resolve') @HttpCode(200) @ApiOperation({ summary: 'Resolve a PENDING reservation: CONFIRM or CANCEL' })
  async resolve(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); if (b.decision !== 'CONFIRM' && b.decision !== 'CANCEL') throw badRequest('INVALID_DECISION', 'decision must be CONFIRM or CANCEL'); return this.book.resolvePending(org, id, b.decision); }

  // ── service requests, recipient side (s13) ──
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('requests') @ApiOperation({ summary: 'Requests currently offered to this organisation (no patient identity beyond the minimum payload)' })
  async inbox(@Req() req: PassportPartnerReq) { const { org } = await this.org(req); return this.reqs.recipientInbox(org); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('requests/:id') @ApiOperation({ summary: 'The minimum necessary payload, only while this organisation is the current recipient' })
  async reqOne(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); return this.reqs.recipientRead(org, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('requests/:id/:action') @HttpCode(200) @ApiOperation({ summary: 'Recipient step: accept, reject, schedule, start, fulfil, release' })
  async reqAct(@Req() req: PassportPartnerReq, @Param('id') id: string, @Param('action') action: string, @Body() b: Record<string, unknown>) {
    const to: Record<string, RequestState> = { accept: 'ACCEPTED', reject: 'REJECTED', schedule: 'SCHEDULED', start: 'IN_PROGRESS', fulfil: 'FULFILLED', release: 'RELEASED' };
    if (!to[action]) throw badRequest('INVALID_ACTION', 'action must be accept, reject, schedule, start, fulfil or release');
    const { org } = await this.org(req); return this.reqs.recipientAct(org, id, to[action], { note: typeof b.note === 'string' ? b.note.slice(0, 200) : undefined });
  }

  // ── trust (s18) ──
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('trust') @ApiOperation({ summary: 'Own trust indicators with numerators, denominators and windows (internal by default)' })
  async myTrust(@Req() req: PassportPartnerReq) { const { org } = await this.org(req); return this.trust.providerView(org); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('trust/observations') @HttpCode(200) @ApiOperation({ summary: 'Report one timestamped observation (idempotent on metric and refId)' })
  async obs(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); const at = new Date(String(b.occurredAt ?? '')); if (Number.isNaN(at.getTime())) throw badRequest('INVALID_TIME', 'occurredAt must be a valid time'); await this.trust.observe(org, String(b.metric), b.ok === true, String(b.refId ?? ''), at); return { recorded: true }; }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Put('trust/public') @ApiOperation({ summary: 'Choose which indicators may be shown publicly (only with enough data)' })
  async optIn(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.trust.optIn(org, actor, Array.isArray(b.metrics) ? (b.metrics as string[]) : []); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('reviews/:id/respond') @HttpCode(200) @ApiOperation({ summary: 'Safe provider response to a published review (no patient identity or clinical detail)' })
  async respond(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org } = await this.org(req); return this.trust.respond(org, id, String(b.text ?? '')); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('slots') @ApiOperation({ summary: 'Own open capacity' })
  async slots(@Req() req: PassportPartnerReq, @Query('from') from?: string, @Query('to') to?: string) { const { org } = await this.org(req); const f = from ? new Date(from) : new Date(), t = to ? new Date(to) : new Date(Date.now() + 14 * 86_400_000); if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw badRequest('INVALID_RANGE', 'from/to must be valid'); return this.book.search({ orgId: org, from: f, to: t }); }
}
