import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PassportBookingService } from './booking.service';
import { PassportConnectionService } from './connection.service';
import { PassportListingService } from './listing.service';
import { PassportCareGuard } from './passport-care.guard';
import { PassportServiceRequestService } from './service-request.service';
import { PassportTrustService } from './trust.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/** Kiorly operations side: listing approval, alternate rubrics, safety holds, review moderation and appeals, claim review, audited commission override, sweeps. Ops roles only. */
@ApiTags('passport-care-ops')
@UseGuards(PassportCareGuard)
@OpsOnly()
@Controller('ops/passport-care')
export class PassportCareOpsController {
  constructor(private readonly listings: PassportListingService, private readonly trust: PassportTrustService, private readonly inv: PassportConnectionService, private readonly book: PassportBookingService, private readonly reqs: PassportServiceRequestService) {}

  @ApiOkResponse(OBJ) @Post('listings/:id/approve') @HttpCode(200) @ApiOperation({ summary: 'Approve a submitted listing (not the submitter)' })
  approve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.listings.approve(id, u.sub, typeof b.note === 'string' ? b.note : undefined); }
  @ApiOkResponse(OBJ) @Post('listings/:id/reject') @HttpCode(200) @ApiOperation({ summary: 'Send a submitted listing back to draft with a reason' })
  reject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.listings.reject(id, u.sub, String(b.reason ?? '')); }
  @ApiOkResponse(OBJ) @Post('listings/:id/rubric') @HttpCode(200) @ApiOperation({ summary: 'Approve an alternate readiness rubric for an incompatible vertical (never verification or policies)' })
  rubric(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.listings.setRubric(id, u.sub, { id: String(b.id ?? ''), notApplicable: (b.notApplicable ?? []) as never }); }
  @ApiOkResponse(OBJ) @Post('safety-holds') @HttpCode(201) @ApiOperation({ summary: 'Place an operational-safety hold (closes a hard gate)' })
  hold(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.listings.setSafetyHold(String(b.subjectKind), String(b.subjectRef), u.sub, String(b.reason ?? '')); }
  @ApiOkResponse(OBJ) @Post('safety-holds/:id/release') @HttpCode(200) @ApiOperation({ summary: 'Release a safety hold' })
  release(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.listings.releaseSafetyHold(id, u.sub); }
  @ApiOkResponse(OBJ) @Post('reviews/:id/moderate') @HttpCode(200) @ApiOperation({ summary: 'Publish or reject a public review; private feedback can never be published' })
  moderate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { if (b.decision !== 'PUBLISH' && b.decision !== 'REJECT') throw badRequest('INVALID_DECISION', 'decision must be PUBLISH or REJECT'); return this.trust.moderate(id, u.sub, b.decision, typeof b.note === 'string' ? b.note : undefined); }
  @ApiOkResponse(OBJ) @Post('invites/:id/claim-review') @HttpCode(200) @ApiOperation({ summary: 'Impersonation review of a provider-profile claim' })
  claim(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.inv.reviewClaim(id, u.sub, b.approve === true, typeof b.orgId === 'string' ? b.orgId : undefined); }
  @ApiOkResponse(OBJ) @Post('reservations/:id/commission-override') @HttpCode(200) @ApiOperation({ summary: 'Audited commission override: stored origin and basis stay, a reason-bearing row is added' })
  override(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.book.overrideCommission(u.sub, id, { reason: String(b.reason ?? ''), basis: b.basis as never, bps: typeof b.bps === 'number' ? b.bps : null, agreementVersion: typeof b.agreementVersion === 'string' ? b.agreementVersion : null }); }
  @ApiOkResponse(OBJ) @Post('sweep') @HttpCode(200) @ApiOperation({ summary: 'Run the hold-expiry and request-expiry sweeps now' })
  async sweep() { return { reservations: await this.book.expireDue(), requests: await this.reqs.expireDue() }; }
}
