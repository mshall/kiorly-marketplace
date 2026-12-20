import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Query, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags, ApiParam } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, Public } from '@kiorly/platform/common/auth';
import { badRequest, forbidden, unavailable } from '@kiorly/platform/common/errors';
import { ProductKeyGuard, RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { RecordsService } from '../records/records-public';
import { DiagnosticsService } from './diagnostics.service';
import { ExternalOrderGuard } from './external-order.guard';
import { LabOrdersService } from './lab-orders.service';
import { WalletService } from './wallet.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const num = (v?: string) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

/**
 * Diagnostics and Diagnostic Wallet (ADR-076..079). Every route is behind a launch-locked flag (default OFF): compare behind kiorly.lab_bookings + kiorly.lab_compare,
 * wallet behind kiorly.diagnostic_wallet, orders behind kiorly.lab_orders, external intake behind kiorly.lab_order_intake, OCR behind kiorly.wallet_ocr.
 */
@ApiTags('diagnostics')
@Controller()
export class DiagnosticsController {
  constructor(private readonly diag: DiagnosticsService, private readonly wallet: WalletService, private readonly orders: LabOrdersService, private readonly records: RecordsService) {}

  // ── search and comparison across labs ──
  @Get('lab/compare') @RequiresFlag('kiorly.lab_bookings') @ApiOperation({ summary: 'Compare labs for a set of tests: complete coverage first, total transparent cost, TAT, distance, declared hours; accreditation ONLY from verified facility records. Never ranked by commission' }) @ApiOkResponse(OBJ)
  compare(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.diag.compare(u.sub, { tests: q.tests, orderId: q.orderId, home: q.home === '1' || q.home === 'true', lat: num(q.lat), lng: num(q.lng), maxKm: num(q.maxKm), preferredLabId: q.preferredLabId }); }

  // ── wallet ──
  @Get('me/wallet/reports') @ApiOperation({ summary: 'Diagnostic Wallet: reports (lab-released structured results, lab links, unverified uploads) for yourself, a dependant (dependantId) or a wallet you are a caregiver of (ownerSub)' }) @ApiOkResponse(OBJ)
  reports(@CurrentUser() u: AuthUser, @Query('dependantId') dependantId?: string, @Query('ownerSub') ownerSub?: string) { return this.wallet.reports(u.sub, { dependantId, ownerSub }); }
  @Get('me/wallet/reports/:id') @ApiOkResponse(OBJ) report(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('dependantId') dependantId?: string, @Query('ownerSub') ownerSub?: string) { return this.wallet.report(u.sub, id, { dependantId, ownerSub }); }
  @Get('me/wallet/reports/:id/pdf') @ApiOkResponse({ description: 'application/pdf', schema: { type: 'string', format: 'binary' } }) @ApiOperation({ summary: 'Download structured results as a PDF (EN or AR). A withdrawn report cannot be exported' })
  async pdf(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('lang') lang = 'en', @Query('dependantId') dependantId?: string, @Query('ownerSub') ownerSub?: string) {
    const bytes = await this.wallet.pdf(u.sub, id, lang === 'ar' ? 'ar' : 'en', { dependantId, ownerSub });
    return new StreamableFile(bytes, { type: 'application/pdf', disposition: `attachment; filename="kiorex-lab-results-${id.slice(-8)}.pdf"` });
  }
  @Get('me/wallet/trends') @ApiOperation({ summary: 'Trends per analyte. A trend joins results only when method and unit family match; the rest is listed separately with a reason' }) @ApiOkResponse(OBJ)
  trends(@CurrentUser() u: AuthUser, @Query('dependantId') dependantId?: string, @Query('ownerSub') ownerSub?: string, @Query('analyte') analyte?: string) { return this.wallet.trends(u.sub, { dependantId, ownerSub, analyte }); }
  @Post('me/wallet/records/:id/assign') @HttpCode(200) @ApiOperation({ summary: 'Move a record to a dependant profile (guardian) or back to yourself' }) @ApiOkResponse(OBJ)
  assign(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, any>) { return this.wallet.assign(u.sub, id, typeof b?.dependantId === 'string' ? b.dependantId : null); }

  // ── external reports (UNVERIFIED; OCR is never proof) ──
  @Post('me/wallet/external-reports') @HttpCode(201) @RequiresFlag('kiorly.diagnostic_wallet') @ApiOperation({ summary: 'Upload an outside report (PDF/JPEG/PNG). Always labelled UNVERIFIED' }) @ApiOkResponse(OBJ)
  async uploadExternal(@CurrentUser() u: AuthUser, @Body() b: Record<string, any>) {
    const r = await this.records.upload(u.sub, { fileName: String(b?.fileName ?? ''), mimeType: String(b?.mimeType ?? ''), contentBase64: String(b?.contentBase64 ?? ''), title: typeof b?.title === 'string' ? b.title : undefined });
    return { ...r, verifyStatus: 'UNVERIFIED', ocr: { enabled: false, notProof: true } };
  }
  @Post('me/wallet/external-reports/:id/ocr') @ApiParam({ name: 'id', type: String }) @HttpCode(200) @RequiresFlag('kiorly.wallet_ocr') @ApiOperation({ summary: 'OCR of an uploaded report (AI gateway, flag OFF). Output is a convenience, explicitly NOT proof' }) @ApiOkResponse(OBJ)
  ocr() { throw unavailable('OCR_NOT_CONFIGURED', 'OCR is not configured in this environment. OCR text would be shown as unverified and never as proof.', { notProof: true }); }

  // ── caregivers ──
  @Get('me/wallet/caregivers') @ApiOkResponse(OBJ) caregivers(@CurrentUser() u: AuthUser) { return this.wallet.caregivers(u.sub); }
  @Post('me/wallet/caregivers') @HttpCode(201) @RequiresFlag('kiorly.diagnostic_wallet') @ApiOperation({ summary: 'Give another Kiorly account read-only access to your wallet for N days (revocable)' }) @ApiOkResponse(OBJ)
  grant(@CurrentUser() u: AuthUser, @Body() b: Record<string, any>) { return this.wallet.grantCaregiver(u.sub, { caregiverSub: String(b?.caregiverSub ?? ''), days: typeof b?.days === 'number' ? b.days : undefined }); }
  @Delete('me/wallet/caregivers/:id') @ApiOkResponse(OBJ) revoke(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.wallet.revokeCaregiver(u.sub, id); }
  @Get('me/wallet/shared-with-me') @ApiOkResponse(OBJ) sharedWithMe(@CurrentUser() u: AuthUser) { return this.wallet.caregiverFor(u.sub); }

  // ── secure share ──
  @Post('me/wallet/shares') @HttpCode(201) @RequiresFlag('kiorly.diagnostic_wallet') @ApiOperation({ summary: 'Create an expiring share link for chosen records (1-168 hours). The token is returned once' }) @ApiOkResponse(OBJ)
  share(@CurrentUser() u: AuthUser, @Body() b: Record<string, any>) { if (!Array.isArray(b?.recordIds)) throw badRequest('INVALID_RECORDS', 'recordIds'); return this.wallet.createShare(u.sub, { recordIds: b.recordIds.map(String), hours: typeof b.hours === 'number' ? b.hours : undefined, label: typeof b.label === 'string' ? b.label : undefined, dependantId: typeof b.dependantId === 'string' ? b.dependantId : undefined }); }
  @Get('me/wallet/shares') @ApiOkResponse(OBJ) shares(@CurrentUser() u: AuthUser) { return this.wallet.shares(u.sub); }
  @Delete('me/wallet/shares/:id') @ApiOkResponse(OBJ) revokeShare(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.wallet.revokeShare(u.sub, id); }
  @Public() @Get('wallet/shared/:token') @ApiOperation({ summary: 'Open a share link (no login). Uniform 404 for unknown, expired, revoked or disabled; throttled' }) @ApiOkResponse(OBJ)
  async open(@Param('token') token: string, @Req() req: { ip?: string }) { await this.wallet.admitShare(req.ip); return this.wallet.openShare(token); }

  // ── electronic lab orders (patient) ──
  @Get('me/lab-orders') @RequiresFlag('kiorly.lab_orders') @ApiOkResponse(OBJ) listOrders(@CurrentUser() u: AuthUser) { return this.orders.list(u.sub); }
  @Get('me/lab-orders/:id') @RequiresFlag('kiorly.lab_orders') @ApiOkResponse(OBJ) getOrder(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.orders.get(u.sub, id); }
  @Post('me/lab-orders/claim-code') @HttpCode(200) @RequiresFlag('kiorly.lab_orders') @ApiOperation({ summary: 'A 24-hour code to show an external doctor so they can send you a lab order' }) @ApiOkResponse(OBJ)
  claim(@CurrentUser() u: AuthUser) { return this.orders.claimCode(u.sub); }

  // ── Clinic (Kiorly telemedicine doctor) and external doctors ──
  @Public() @UseGuards(ProductKeyGuard) @Post('telemedicine/clinician/bookings/:bookingId/lab-orders') @HttpCode(201)
  @ApiOperation({ summary: 'Kiorly Clinic (product-key HMAC): the video-visit doctor issues an electronic lab order (verified-licence gate, fail closed; flag kiorly.lab_orders)' }) @ApiOkResponse(OBJ)
  issue(@Req() req: { product?: string }, @Param('bookingId') bookingId: string, @Body() b: Record<string, any>) { if (req.product !== 'kiorly-clinic') throw forbidden('PRODUCT_NOT_ALLOWED', 'Only Kiorly Clinic may issue telemedicine lab orders'); return this.orders.issueFromTelemedicine(bookingId, b as never); }
  @Public() @UseGuards(ProductKeyGuard) @Post('telemedicine/clinician/lab-orders/:labOrderId/cancel') @HttpCode(200) @ApiOkResponse(OBJ)
  cancelTele(@Req() req: { product?: string }, @Param('labOrderId') id: string, @Body() b: Record<string, any>) { if (req.product !== 'kiorly-clinic') throw forbidden('PRODUCT_NOT_ALLOWED', 'Only Kiorly Clinic may cancel telemedicine lab orders'); return this.orders.cancelByIssuer({ kind: 'CLINIC', key: 'kiorly-clinic' }, id, b?.reasonCode); }
  @Public() @UseGuards(ExternalOrderGuard) @Post('lab-orders/intake') @HttpCode(201) @RequiresFlag('kiorly.lab_order_intake')
  @ApiOperation({ summary: 'External doctor intake (partner HMAC). Body maps to a FHIR R4 ServiceRequest (mapping only, not conformance tested; see Docs/DIAGNOSTICS_AND_WALLET.md)' }) @ApiOkResponse(OBJ)
  intake(@Req() req: { intakePartner?: string }, @Body() b: Record<string, any>) { return this.orders.intakeExternal(req.intakePartner!, b as never); }
  @Public() @UseGuards(ExternalOrderGuard) @Post('lab-orders/intake/:labOrderId/cancel') @HttpCode(200) @RequiresFlag('kiorly.lab_order_intake') @ApiOkResponse(OBJ)
  intakeCancel(@Req() req: { intakePartner?: string }, @Param('labOrderId') id: string, @Body() b: Record<string, any>) { return this.orders.cancelByIssuer({ kind: 'PARTNER', key: req.intakePartner! }, id, b?.reasonCode); }

  // ── facility records from the Lab verification state; ops read-only review queue ──
  @Public() @UseGuards(ProductKeyGuard) @Post('lab/facility-records') @HttpCode(200) @ApiOperation({ summary: 'Kiorly Lab (product-key HMAC): facility verification state (maker-checker happens in the Lab). Accreditation is shown to patients only from a VERIFIED, unexpired record' }) @ApiOkResponse(OBJ)
  facility(@Req() req: { product?: string }, @Body() b: Record<string, any>, @Headers('x-kiorly-event-id') eventId?: string) { if (req.product !== 'kiorly-lab') throw forbidden('PRODUCT_NOT_ALLOWED', 'Only Kiorly Lab may post facility records'); return this.diag.upsertFacility({ ...(b as Record<string, any>), eventId } as never); }
  @OpsOnly() @Get('admin/lab/facility-review') @ApiOperation({ summary: 'OP: read-only review queue of lab facilities that are not VERIFIED or whose accreditation is about to end' }) @ApiOkResponse(OBJ)
  queue() { return this.diag.reviewQueue(); }
}
