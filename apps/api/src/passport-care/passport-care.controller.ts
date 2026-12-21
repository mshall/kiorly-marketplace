import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public } from '@kiorly/platform/common/auth';
import { badRequest, forbidden } from '@kiorly/platform/common/errors';
import { FlagsService, RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { PassportActivationService } from './activation.service';
import { mayUseMarketplace } from './activation-core';
import { PassportBookingService } from './booking.service';
import { PassportConnectionService } from './connection.service';
import { PassportListingService } from './listing.service';
import { PassportCareGuard } from './passport-care.guard';
import { PassportServiceRequestService } from './service-request.service';
import { PassportTrustService } from './trust.service';
import type { SortKey } from './service-request-core';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
/** Origins a patient session may claim. Provider-side origins (direct, walk-in, website, external integration) are set only by the authenticated provider routes. */
const PATIENT_ORIGINS = ['MARKETPLACE', 'PORTAL', 'MOBILE', 'WHATSAPP', 'REFERRAL', 'FOLLOW_UP', 'CAMPAIGN'];

/** Patient side of listings discovery, unified booking, service requests, provider connection, reviews and activation (PASSPORT_SCALE_01 s09 to s25). */
@ApiTags('passport-care')
@UseGuards(PassportCareGuard)
@Controller('me/passport-care')
export class PassportCareController {
  constructor(
    private readonly act: PassportActivationService, private readonly book: PassportBookingService, private readonly req: PassportServiceRequestService,
    private readonly inv: PassportConnectionService, private readonly trust: PassportTrustService, private readonly flags: FlagsService,
  ) {}

  // ── activation (s25) ──
  @ApiOkResponse(OBJ) @Get('activation') @ApiOperation({ summary: 'Marketplace standing, terms version, communication choices; local care is never affected' })
  status(@CurrentUser() u: AuthUser) { return this.act.status(u.sub); }
  @ApiOkResponse(OBJ) @Post('activation/prefill') @HttpCode(200) @ApiOperation({ summary: 'Which profile fields are reused and which are missing (only the missing ones are asked)' })
  prefill(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.act.prefill(u.sub, (b.approvedProfile ?? {}) as never); }
  @ApiOkResponse(OBJ) @Post('activation') @HttpCode(200) @ApiOperation({ summary: 'Accept the current marketplace terms from the existing Passport session; separate communication choices are required' })
  activate(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.act.activate(u.sub, { termsVersion: (b.termsVersion as string) ?? null, supplied: (b.supplied ?? {}) as never, communications: (b.communications ?? null) as never, approvedProfile: (b.approvedProfile ?? {}) as never }); }
  @ApiOkResponse(OBJ) @Post('activation/decline') @HttpCode(200) @ApiOperation({ summary: 'Decline the marketplace terms; nothing else changes' })
  decline(@CurrentUser() u: AuthUser) { return this.act.decline(u.sub); }
  @ApiOkResponse(OBJ) @Post('activation/opt-out') @HttpCode(200) @ApiOperation({ summary: 'Leave the Marketplace; local care and existing bookings are untouched' })
  optOut(@CurrentUser() u: AuthUser) { return this.act.optOut(u.sub); }
  @ApiOkResponse(OBJ) @Put('activation/communications') @ApiOperation({ summary: 'Change transactional and promotional channels separately' })
  comms(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.act.setCommunications(u.sub, { transactional: (b.transactional ?? []) as never, promotional: (b.promotional ?? []) as never }); }

  // ── booking (s10) ──
  @ApiQuery({ name: 'orgId' }) @ApiOkResponse(OBJ) @Get('slots') @ApiOperation({ summary: 'Open capacity of one provider organisation (the one authoritative availability source)' })
  slots(@Query('orgId') orgId: string, @Query('from') from?: string, @Query('to') to?: string, @Query('resourceId') resourceId?: string) {
    const f = from ? new Date(from) : new Date(), t = to ? new Date(to) : new Date(Date.now() + 14 * 86_400_000);
    if (!orgId || Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t <= f) throw badRequest('INVALID_RANGE', 'orgId and a valid from/to range are required');
    return this.book.search({ orgId, from: f, to: t, resourceId });
  }
  @ApiOkResponse(OBJ) @Post('reservations') @HttpCode(201) @ApiOperation({ summary: 'Reserve one or more slots atomically; idempotent on idempotencyKey. Marketplace origin needs the marketplace flag and an active standing' })
  async reserve(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) {
    const origin = String(b.origin ?? 'PORTAL');
    if (!PATIENT_ORIGINS.includes(origin)) throw badRequest('ORIGIN_NOT_ALLOWED', 'This origin is set by the provider, not the patient app');
    if (origin === 'MARKETPLACE') {
      await this.flags.assertEnabled('kiorly.marketplace', { market: 'EG' }); // the launch-locked, MFA-gated flag stays the gate; never bypassed here
      if (!mayUseMarketplace(await this.act.standing(u.sub))) throw forbidden('NOT_OPTED_IN', 'Accept the current marketplace terms to book through the Marketplace');
    }
    return this.book.reserve(u.sub, { slotIds: b.slotIds as string[], idempotencyKey: b.idempotencyKey as string, origin, assistingChannel: b.assistingChannel as string | undefined, needsPayment: b.needsPayment === true, serviceCode: b.serviceCode as string | undefined, dependantId: b.dependantId as string | undefined });
  }
  @ApiOkResponse(OBJ) @Get('reservations') @ApiOperation({ summary: 'Own reservations' })
  mine(@CurrentUser() u: AuthUser) { return this.book.mine(u.sub); }
  @ApiOkResponse(OBJ) @Get('reservations/:id') @ApiOperation({ summary: 'One own reservation with its origin and commission basis (original and effective)' })
  one(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.book.get(u.sub, null, id); }
  @ApiOkResponse(OBJ) @Post('reservations/:id/confirm') @HttpCode(200) @ApiOperation({ summary: 'Confirm a hold that needs no payment' })
  confirm(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.book.confirm(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('reservations/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'Cancel (idempotent); the freed time is offered to the waitlist' })
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.book.cancel({ sub: u.sub }, id); }
  @ApiOkResponse(OBJ) @Post('reservations/:id/reschedule') @HttpCode(200) @ApiOperation({ summary: 'Move to other slots; the original stays until the new time commits; idempotent on idempotencyKey' })
  reschedule(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.book.reschedule({ sub: u.sub }, id, { slotIds: b.slotIds as string[], idempotencyKey: b.idempotencyKey as string }); }
  @ApiOkResponse(OBJ) @Post('waitlist') @HttpCode(201) @ApiOperation({ summary: 'Join the waitlist of a provider for a window' })
  join(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.book.joinWaitlist(u.sub, { orgId: b.orgId as string, resourceId: b.resourceId as string | undefined, windowFrom: b.windowFrom as string, windowTo: b.windowTo as string }); }
  @ApiOkResponse(OBJ) @Delete('waitlist/:id') @ApiOperation({ summary: 'Leave the waitlist' })
  leave(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.book.leaveWaitlist(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('waitlist/:id/accept') @HttpCode(200) @ApiOperation({ summary: 'Accept a waitlist offer before its hold expires' })
  accept(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.book.acceptOffer(u.sub, id); }

  // ── service requests (s13) ──
  @ApiOkResponse(OBJ) @Post('requests') @HttpCode(201) @ApiOperation({ summary: 'Create a service request with the minimum necessary information' })
  createReq(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.req.create(u.sub, b as never); }
  @ApiOkResponse(OBJ) @Get('requests') @ApiOperation({ summary: 'Own service requests' })
  listReq(@CurrentUser() u: AuthUser) { return this.req.list(u.sub); }
  @ApiOkResponse(OBJ) @Get('requests/:id') @ApiOperation({ summary: 'One request with its history' })
  getReq(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.req.get(u.sub, id); }
  @ApiOkResponse(OBJ) @Get('requests/:id/carried') @ApiOperation({ summary: 'Patient-carried route: download, scoped share, external fulfilment, upload' })
  carried(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.req.carried(u.sub, id); }
  @ApiQuery({ name: 'sortBy', enum: ['price', 'proximity', 'time'], required: false }) @ApiOkResponse(OBJ) @Get('requests/:id/options') @ApiOperation({ summary: 'Compare participating providers by price, proximity, time, insurance and home availability (your sort, no paid position)' })
  options(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('sortBy') sortBy?: string, @Query('insurer') insurer?: string, @Query('homeOnly') homeOnly?: string) {
    if (sortBy && !['price', 'proximity', 'time'].includes(sortBy)) throw badRequest('INVALID_SORT', 'sortBy must be price, proximity or time');
    return this.req.options(u.sub, id, { sortBy: (sortBy as SortKey) ?? 'price', insurer, homeOnly: homeOnly === 'true' });
  }
  @ApiOkResponse(OBJ) @Post('requests/:id/offer') @HttpCode(200) @ApiOperation({ summary: 'Send the request to the provider you chose (or reroute after a refusal)' })
  offer(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.req.offer(u.sub, id, b.recipientOrgId as string); }
  @ApiOkResponse(OBJ) @Post('requests/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'Cancel or revoke: the recipient loses access at once' })
  cancelReq(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.req.cancel(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('requests/:id/acknowledge') @HttpCode(200) @ApiOperation({ summary: 'Acknowledge the released result' })
  ack(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.req.acknowledge(u.sub, id); }

  // ── patient-led connection (s14) ──
  @ApiOkResponse(OBJ) @Post('invites') @HttpCode(201) @ApiOperation({ summary: 'Invite my doctor / suggest a provider / request results: one contact per call, you share the link and PIN yourself' })
  invite(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.inv.create(u.sub, b); }
  @ApiOkResponse(OBJ) @Get('invites') @ApiOperation({ summary: 'Own invitations (contacts masked)' })
  invites(@CurrentUser() u: AuthUser) { return this.inv.list(u.sub); }
  @ApiOkResponse(OBJ) @Post('invites/:id/shared') @HttpCode(200) @ApiOperation({ summary: 'Mark an invitation as shared by you' })
  shared(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.inv.markShared(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('invites/:id/revoke') @HttpCode(200) @ApiOperation({ summary: 'Revoke an invitation and its grant at once' })
  revokeInvite(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.inv.revoke(u.sub, id); }

  // ── reviews and feedback (s18) ──
  @ApiOkResponse(OBJ) @Post('reviews') @HttpCode(201) @ApiOperation({ summary: 'Private feedback or an explicitly public review for one verified completed visit (one per visit)' })
  review(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.trust.submitReview(u.sub, b as never); }
  @ApiOkResponse(OBJ) @Get('reviews') @ApiOperation({ summary: 'Own feedback and reviews' })
  myReviews(@CurrentUser() u: AuthUser) { return this.trust.mine(u.sub); }
  @ApiOkResponse(OBJ) @Post('reviews/:id/withdraw') @HttpCode(200) @ApiOperation({ summary: 'Withdraw feedback or a public review' })
  withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.trust.withdraw(u.sub, id); }
  @ApiOkResponse(OBJ) @Post('reviews/:id/appeal') @HttpCode(200) @ApiOperation({ summary: 'Appeal a moderation decision on your public review' })
  appeal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.trust.appeal(u.sub, id, String(b.note ?? '')); }
}

/** Unauthenticated reads and the recipient side of an invitation. Nothing here lists providers for outreach: a published listing is fetched by its own reference only. */
@ApiTags('passport-care')
@UseGuards(PassportCareGuard)
@Controller('passport-care')
export class PassportCarePublicController {
  constructor(private readonly listings: PassportListingService, private readonly trust: PassportTrustService, private readonly inv: PassportConnectionService) {}

  @Public() @RequiresFlag('kiorly.marketplace') @ApiOkResponse(OBJ) @Get('listings/:kind/:ref') @ApiOperation({ summary: 'A PUBLISHED listing projection (allow-listed fields only); draft, paused and unknown are the same 404' })
  listing(@Param('kind') kind: string, @Param('ref') ref: string) { return this.listings.publicGet(kind, ref); }
  @Public() @RequiresFlag('kiorly.marketplace') @ApiOkResponse(OBJ) @Get('trust/:orgId') @ApiOperation({ summary: 'Only the indicators this provider opted in, with numerator, denominator and window' })
  pubTrust(@Param('orgId') orgId: string) { return this.trust.publicView(orgId); }
  @Public() @RequiresFlag('kiorly.marketplace') @ApiOkResponse(OBJ) @Get('reviews/:orgId') @ApiOperation({ summary: 'Published reviews from verified completed visits' })
  pubReviews(@Param('orgId') orgId: string) { return this.trust.publicReviews(orgId); }

  @Public() @ApiOkResponse(OBJ) @Post('invites/verify') @HttpCode(200) @ApiOperation({ summary: 'Recipient: open an invitation with the PIN the patient gave you' })
  verify(@Body() b: Record<string, unknown>) { return this.inv.verify(String(b.token ?? ''), String(b.pin ?? '')); }
  @Public() @ApiOkResponse(OBJ) @Post('invites/view') @HttpCode(200) @ApiOperation({ summary: 'Recipient: view what the patient delivered; checked again on every call' })
  view(@Body() b: Record<string, unknown>) { return this.inv.view(String(b.token ?? ''), String(b.pin ?? '')); }
  @Public() @ApiOkResponse(OBJ) @Post('invites/claim') @HttpCode(200) @ApiOperation({ summary: 'Recipient: ask to claim a provider profile (goes to review, never automatic)' })
  claim(@Body() b: Record<string, unknown>) { return this.inv.claim(String(b.token ?? ''), String(b.pin ?? ''), { contact: String(b.contact ?? ''), orgDisplayName: String(b.orgDisplayName ?? '') }); }
}
