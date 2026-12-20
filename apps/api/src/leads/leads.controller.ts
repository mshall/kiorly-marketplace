import { Body, Controller, Get, Header, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, OpsOnly, Public, type AuthUser } from '@kiorly/platform/common/auth';
import { ApiError } from '@kiorly/platform/common/errors';
import { canAccessWorkspace } from '@kiorly/platform/auth/auth-public';
import { RESOURCE_PRODUCT, resolveResourceMarkets } from '@kiorly/platform/ops/ops-public';
import { LeadsService } from './leads.service';
import { LeadOnboardingService } from './lead-onboarding.service';
import { LeadRoutingService } from './lead-routing.service';
import { LeadRevealService } from './lead-reveal.service';
import { revealPageHtml } from './lead-reveal';
import { randomBytes } from 'node:crypto';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
export const LEADS_PUBLIC_MAX_BODY = 16 * 1024;
const superOnly = (u: AuthUser) => { if (!u.roles?.includes('super_admin')) throw new ApiError(403, 'SUPER_ADMIN_ONLY', 'Only a super admin can do this'); };

/** Public intake of the Kiorly site's "Join us" form. No credentials: abuse control is the honeypot, strict validation, a 16 KiB body bound, per-IP / per-phone / global rate limits and the idempotency key. */
@ApiTags('leads')
@Controller('public/leads')
export class LeadsPublicController {
  constructor(private readonly svc: LeadsService) {}

  @Public() @Get('config') @Header('Cache-Control', 'public, max-age=60') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Public: the join form picklists (provider types, specialties, markets and governorates, modules, ...), the required fields and the fields per provider type' })
  config() { return this.svc.publicConfig(); }

  @Public() @Post() @HttpCode(201) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Public: submit a join request. Requires Idempotency-Key (8-64 chars). 201 { reference }; a replay of the same key and body answers the same reference; 400 VALIDATION_FAILED { fields }; 429 RATE_LIMITED' })
  submit(@Body() body: Record<string, unknown>, @Headers('idempotency-key') key: string | undefined, @Req() req: { ip?: string }) { return this.svc.submit(body, { idempotencyKey: key, ip: req.ip }); }
}

/** Ops console and Kiorly admin: Join requests. Both editions call the same API with the same roles (ops_admin, super_admin). */
@ApiTags('ops-leads')
@OpsOnly()
@Controller('admin/leads')
export class LeadsAdminController {
  constructor(private readonly svc: LeadsService, private readonly routing: LeadRoutingService) {}

  @Get() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: join requests, newest first, filters: status, type, market, mode, from, to (YYYY-MM-DD), q, owner, test (only|exclude), duplicates (only), sla (due|escalated: still NEW and past the reminder or escalation threshold), page, pageSize. Each row carries sla { state OK|REMIND|ESCALATED|OFF, since, remindAt, escalateAt }, assignedVia and routingFlag. Market filter is intersected with caller allowedMarkets (never expands).' })
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    await this.svc.registerStaff(u);
    if (!canAccessWorkspace(u.roles, RESOURCE_PRODUCT.leads)) return { total: 0, page: 1, pageSize: 25, items: [] };
    const markets = resolveResourceMarkets({ roles: u.roles, assignments: u.assignments, product: RESOURCE_PRODUCT.leads, requestedMarket: q.market });
    const { market: _ignored, ...rest } = q;
    return this.svc.list({ ...rest, markets });
  }

  @Get('summary') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: counts per status (test data excluded), new in the last 7 days, unassigned open requests, and the reminder counts (untouched NEW, reminder due, escalated, due on my own requests, no eligible owner)' })
  async summary(@CurrentUser() u: AuthUser) {
    await this.svc.registerStaff(u);
    if (!canAccessWorkspace(u.roles, RESOURCE_PRODUCT.leads)) {
      return { byStatus: {}, newLastSevenDays: 0, unassignedOpen: 0, testLeads: 0, reminders: {} };
    }
    return this.svc.summaryCounts(u.sub, resolveResourceMarkets({ roles: u.roles, assignments: u.assignments, product: RESOURCE_PRODUCT.leads }));
  }

  @Get('routing') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: round-robin owner and reminder settings (version), the console users who could own requests and why one is not eligible, the state of the rotation' })
  routingSettings() { return this.routing.view(); }

  @Put('routing') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP (super admin): save the routing settings { version, config { roundRobin { enabled, eligibleSubs, activeWithinDays }, reminders { enabled, remindAfterWorkingHours, escalateAfterWorkingHours }, workWeek } }. 409 ROUTING_CONFIG_STALE; audited (lead.routing_changed); no second approver by design' })
  saveRouting(@CurrentUser() u: AuthUser, @Body() b: { version?: number; config?: unknown }) { superOnly(u); if (typeof b?.version !== 'number') throw new ApiError(400, 'VERSION_REQUIRED', 'Send the version you loaded'); return this.routing.save(u.sub, b.config, b.version); }

  @Get('owners') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: team members a request can be assigned to' })
  owners(@CurrentUser() u: AuthUser) { return this.svc.owners(u); }

  @Get('settings') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: the join-flow configuration (picklists, required fields, test markers, notification switches) and its version' })
  settings() { return this.svc.adminConfig(); }

  @Put('settings') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP (super admin): save the configuration. Send { version, config }; 409 LEAD_CONFIG_STALE when someone saved first. Not a money, legal or safety setting: versioned and audited, no second approver' })
  saveSettings(@CurrentUser() u: AuthUser, @Body() b: { version?: number; config?: unknown }) { superOnly(u); return this.svc.saveConfig(u, b); }

  @Get('export.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Cache-Control', 'no-store') @ApiOkResponse({ description: 'UTF-8 CSV with a BOM, one row per request', content: { 'text/csv': { schema: { type: 'string' } } } }) @ApiOperation({ summary: 'OP: CSV export of the filtered requests (decrypted contact details; generation + download audited; artifact/signed re-download TTL 4h; max 5000 rows)' })
  async export(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: { setHeader(k: string, v: string): void }) {
    if (!canAccessWorkspace(u.roles, RESOURCE_PRODUCT.leads)) {
      res.setHeader('Content-Disposition', `attachment; filename="kiorly-join-requests-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.setHeader('X-Export-Rows', '0'); res.setHeader('X-Export-Truncated', 'false');
      return '';
    }
    const markets = resolveResourceMarkets({ roles: u.roles, assignments: u.assignments, product: RESOURCE_PRODUCT.leads, requestedMarket: q.market });
    const { market: _ignored, ...rest } = q;
    const r = await this.svc.exportCsv(u, { ...rest, markets });
    res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`);
    res.setHeader('X-Export-Rows', String(r.rows));
    res.setHeader('X-Export-Truncated', String(r.truncated));
    res.setHeader('X-Export-Id', r.exportId);
    res.setHeader('X-Export-Expires-At', r.expiresAt);
    res.setHeader('X-Export-Ttl-Hours', '4');
    res.setHeader('X-Export-Size-Class', r.sizeClass);
    res.setHeader('X-Export-Download-Token', r.downloadToken);
    return r.csv;
  }

  @Get('exports/download') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Cache-Control', 'no-store') @ApiOkResponse({ description: 'UTF-8 CSV re-download of a previously generated export (signed token; expires in hours)', content: { 'text/csv': { schema: { type: 'string' } } } }) @ApiOperation({ summary: 'OP: re-download a leads export via signed token (TTL hours; every attempt audited; actor-bound)' })
  async downloadExport(@CurrentUser() u: AuthUser, @Query('token') token: string | undefined, @Res({ passthrough: true }) res: { setHeader(k: string, v: string): void }) {
    if (!canAccessWorkspace(u.roles, RESOURCE_PRODUCT.leads)) throw new ApiError(403, 'FORBIDDEN_WORKSPACE', 'Leads workspace is not available for this account');
    const r = await this.svc.downloadExport(u, token);
    res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`);
    res.setHeader('X-Export-Rows', String(r.rows));
    res.setHeader('X-Export-Truncated', String(r.truncated));
    res.setHeader('X-Export-Id', r.exportId);
    res.setHeader('X-Export-Expires-At', r.expiresAt);
    res.setHeader('X-Export-Ttl-Hours', '4');
    res.setHeader('X-Export-Size-Class', r.sizeClass);
    return r.csv;
  }

  @Post('test/remove') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP (super admin): delete the requests tagged as test data. { confirm: false } (default) counts only' })
  removeTest(@CurrentUser() u: AuthUser, @Body() b: { confirm?: boolean }) { superOnly(u); return this.svc.removeTestLeads(u, b?.confirm === true); }

  @Get(':id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: one request with decrypted contact details, trail and possible duplicates (the read is audited)' })
  async detail(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.svc.registerStaff(u);
    if (!canAccessWorkspace(u.roles, RESOURCE_PRODUCT.leads)) return this.svc.detail(u, id, []);
    return this.svc.detail(u, id, resolveResourceMarkets({ roles: u.roles, assignments: u.assignments, product: RESOURCE_PRODUCT.leads }));
  }

  @Patch(':id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: change status (allowed transitions only), lost reason, owner, tags; isTest is super admin only' })
  patch(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { intent?: string; status?: string; lostReason?: string | null; ownerSub?: string | null; isTest?: boolean; addTags?: string[]; removeTags?: string[] }) { return this.svc.update(u, id, b ?? {}); }

  @Post(':id/notes') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: add an internal note' })
  note(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { text?: string }) { return this.svc.addNote(u, id, b?.text ?? ''); }
}

/**
 * DRAFT onboarding requests created by won join requests. ops_admin and super_admin review, edit and submit; ONLY a super_admin approves or rejects, and never the person who submitted it
 * (the same two-person rule as Partner onboarding, repeated by a database CHECK). Nothing here creates an organisation, an enrolment code or a Passport identity.
 */
@ApiTags('ops-leads')
@OpsOnly()
@Controller('admin/lead-onboarding')
export class LeadOnboardingController {
  constructor(private readonly svc: LeadOnboardingService) {}

  @Get() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: onboarding drafts, newest first; filters status, assignee (sub or none), mode, test (only|exclude), page, pageSize' })
  list(@Query() q: Record<string, string>) { return this.svc.list(q); }

  @Post('by-lead/:leadId') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: create the draft of a WON join request when it does not exist yet (idempotent: one per join request; 409 LEAD_NOT_READY for any other status)' })
  create(@CurrentUser() u: AuthUser, @Param('leadId') leadId: string) { return this.svc.createForLead(u, leadId); }

  @Get(':id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: one draft with its blockers; contact details are read through the join request (audited there)' })
  get(@Param('id') id: string) { return this.svc.get(id); }

  @Patch(':id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: edit a DRAFT: product kind, assignee (notified once, mock), note' })
  patch(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { kind?: string | null; assigneeSub?: string | null; note?: string | null }) { return this.svc.update(u, id, b ?? {}); }

  @Post(':id/submit') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: submit the draft for approval (needs a product kind and an active join request)' })
  submit(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.submit(u, id); }

  @Post(':id/approve') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'SA: approve a submitted draft (never the submitter). Records the decision only: nothing is activated or created' })
  approve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { note?: string }) { superOnly(u); return this.svc.approve(u, id, b?.note); }

  @Post(':id/reject') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'SA: reject a submitted draft with a reason (never the submitter)' })
  reject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { reason?: string }) { superOnly(u); return this.svc.reject(u, id, b?.reason ?? ''); }

  @Post(':id/cancel') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: cancel a draft or submitted request. The ONLY way a draft is cancelled (a lost join request never cancels it): a reason of 1 to 300 characters is required, the cancellation is audited and shown on the join request trail' })
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { reason?: string }) { return this.svc.cancel(u, id, b?.reason ?? ''); }

  @Post(':id/enrolment') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: issue a NEW one-time enrolment code for an APPROVED CONNECTED draft (revokes the unused one; the code is in this response only, never listed, logged or e-mailed). Creates no organisation and no money, price or commission record' })
  reissue(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.reissueEnrolment(u, id); }

  @Post(':id/send-secure') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'SA: "Send the code securely": issues a NEW one-time enrolment code for an APPROVED CONNECTED draft (revokes the unused one), seals it behind a single-use link that expires in 24 hours (only the hash of its token is stored) and sends the link to the join request contact through the messaging hub. The lead opens it, confirms the phone with a one-time code and sees the code once. The response never carries the code or the link; secureLinkSent=false means no channel accepted the message. At most 5 links per request in 24 hours' })
  sendSecure(@CurrentUser() u: AuthUser, @Param('id') id: string) { superOnly(u); return this.svc.sendSecureLink(u, id); }

  @Post(':id/reopen') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OP: back to DRAFT after a rejection or cancellation (the same single row)' })
  reopen(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.reopen(u, id); }
}

/**
 * The page behind the secure enrolment link and its three calls (no credentials). The token is only ever in a request BODY (the link carries it in the URL fragment, which no server or log sees);
 * every call is rate limited per address, a wrong token and wrong phone codes are counted, five wrong codes need a new one, eight close the link. Nothing here is cached or indexed.
 */
@ApiTags('lead-enrolment-reveal')
@Controller('public/lead-enrolment')
export class LeadRevealPublicController {
  constructor(private readonly svc: LeadRevealService) {}

  @Public() @Get() @ApiOkResponse({ description: 'One self-contained HTML document', content: { 'text/html': { schema: { type: 'string' } } } }) @ApiOperation({ summary: 'Public: the self-contained page behind the secure enrolment link (HTML, no-store, noindex, nonce CSP). The token stays in the URL fragment' })
  page(@Res() res: { setHeader(k: string, v: string): void; status(n: number): { send(b: string): void } }) {
    const nonce = randomBytes(16).toString('base64');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    res.status(200).send(revealPageHtml(nonce));
  }

  @Public() @Post('status') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Public: { token } -> is the link usable and which masked phone gets the code (no other data)' })
  status(@Body() b: { token?: unknown }, @Req() req: { ip?: string }) { return this.svc.status(b?.token, req.ip); }

  @Public() @Post('code') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Public: { token } -> sends a 6-digit code to the join request phone (at most 3 per link, 60 s apart; 429 OTP_TOO_SOON, OTP_LIMIT, RATE_LIMITED)' })
  code(@Body() b: { token?: unknown }, @Req() req: { ip?: string }) { return this.svc.sendOtp(b?.token, req.ip); }

  @Public() @Post('reveal') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Public: { token, otp } -> the enrolment code, ONCE; the sealed copy is erased by the same update (400 OTP_INVALID with attemptsLeft, 409 OTP_REQUIRED, 423 LINK_LOCKED, 404 LINK_UNAVAILABLE)' })
  reveal(@Body() b: { token?: unknown; otp?: unknown }, @Req() req: { ip?: string }) { return this.svc.reveal(b?.token, b?.otp, req.ip); }
}
