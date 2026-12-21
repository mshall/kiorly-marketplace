import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, OPS_ROLES, Public, Roles } from '@kiorly/platform/common/auth';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { isProviderType } from './feedback-config';
import { ipHashOf } from '@kiorly/platform/common/privacy-hash';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FeedbackService, SERVICE_KINDS, type ServiceKind } from './feedback.service';
import { IsApiLocale } from '@kiorly/platform/common/locales';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
/** Ops and marketing may edit the questions; moderation and the lexicon stay with operations. */
const CONFIG_ROLES = [...OPS_ROLES, 'marketing', 'growth_admin'];

export class FeedbackReviewBody {
  @IsInt() @Min(1) @Max(5) overall!: number;
  @IsOptional() @IsObject() dimensions?: Record<string, number>;
  @IsOptional() @IsArray() @ArrayMaxSize(8) @IsString({ each: true }) @MaxLength(40, { each: true }) tags?: string[];
  @IsOptional() @IsString() @MaxLength(1000) comment?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10) recommendNps?: number;
  @IsOptional() @IsApiLocale() locale?: string;
}
export class FeedbackCheckBody { @IsString() @MaxLength(1000) comment!: string }
export class ReviewAppealBody { @IsOptional() @IsIn(['NOT_OFFENSIVE', 'EDIT_CHANGED_MEANING', 'OTHER']) reason?: string }
export class FeedbackReportBody { @IsIn(['OFFENSIVE', 'PERSONAL_DATA', 'FAKE', 'NOT_A_PATIENT', 'OTHER']) reason!: string }
export class FeedbackDecideBody {
  @IsIn(['APPROVE', 'HIDE', 'MASK']) action!: 'APPROVE' | 'HIDE' | 'MASK';
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
  @IsOptional() @IsString() @MaxLength(1000) maskedText?: string;
}
export class FeedbackConfigBody { @IsArray() dimensions!: unknown[]; @IsArray() tags!: unknown[] }
export class FeedbackLexiconBody {
  @IsString() @MinLength(1) @MaxLength(60) term!: string;
  @IsIn(['EN', 'AR', 'ARABIZI']) lang!: string;
  @IsIn(['PROFANITY', 'SLUR', 'SEXUAL', 'THREAT', 'HEALTH_DETAIL']) category!: string;
  @IsBoolean() active!: boolean;
}
export class FeedbackReplyBody { @IsString() @MinLength(1) @MaxLength(1000) text!: string }

const kindOf = (k: string): ServiceKind => { if (!(SERVICE_KINDS as readonly string[]).includes(k)) throw badRequest('SERVICE_KIND_INVALID', 'kind must be booking, pharmacy, lab, imaging, surgery or travel'); return k as ServiceKind; };

/** Patient feedback engine (contracts 1.64.0, kiorly.patient_feedback): one review after any completed service, asked once, by Kiorly. */
@ApiTags('feedback')
@Controller('feedback')
export class FeedbackController {
  constructor(private readonly svc: FeedbackService, private readonly prisma: PrismaService) {}

  private async nameOf(sub: string, locale?: string) {
    const p = await this.prisma.patientProfile.findUnique({ where: { sub }, select: { nameEn: true, nameAr: true } });
    return locale === 'ar' ? p?.nameAr ?? p?.nameEn : p?.nameEn ?? p?.nameAr;
  }

  // ── patient, signed in: Kiorly bookings and orders ──
  @Get('services/:kind/:id') @ApiOperation({ summary: 'The review form of one completed Kiorly booking or order (kind booking | pharmacy | lab | imaging | surgery | travel): provider type and name, dimensions and tags, the existing review' }) @ApiOkResponse(OBJ)
  async form(@CurrentUser() u: AuthUser, @Param('kind') kind: string, @Param('id') id: string) { return this.svc.form(await this.svc.kiorexService(u.sub, kindOf(kind), id)); }
  @Post('services/:kind/:id') @HttpCode(200) @ApiOperation({ summary: 'Review the service (one per service; a second call inside the edit window changes it). 403 NOT_A_COMPLETED_SERVICE, REVIEW_EDIT_WINDOW_CLOSED' }) @ApiOkResponse(OBJ)
  async submit(@CurrentUser() u: AuthUser, @Param('kind') kind: string, @Param('id') id: string, @Body() b: FeedbackReviewBody) {
    const s = await this.svc.kiorexService(u.sub, kindOf(kind), id);
    return this.svc.submit(s, b, { name: await this.nameOf(u.sub, b.locale) });
  }
  @Post('reviews/:id/appeal') @HttpCode(200) @ApiOperation({ summary: 'Appeal a hidden or edited review of mine, once; a different moderator decides. 404 REVIEW_NOT_FOUND, 409 NOTHING_TO_APPEAL | ALREADY_APPEALED' }) @ApiOkResponse(OBJ)
  appeal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ReviewAppealBody) { return this.svc.appeal(u.sub, id, b.reason ?? 'OTHER'); }
  @Get('me') @ApiOperation({ summary: 'My reviews' }) @ApiOkResponse(OBJ)
  mine(@CurrentUser() u: AuthUser) { return this.svc.mine(u.sub); }

  // ── patient, from a product's signed invitation (no login; the link is the key) ──
  @Public() @Get('invite/:token') @ApiOperation({ summary: 'The review form behind a product review invitation (signed sv1 link). 404 SURVEY_INVALID, 410 SURVEY_EXPIRED' }) @ApiOkResponse(OBJ)
  async inviteForm(@Param('token') token: string) { return this.svc.form(await this.svc.invitedService(token)); }
  @Public() @Post('invite/:token') @HttpCode(200) @ApiOperation({ summary: 'Review from the invitation (once; inside the edit window the same link changes it). The 0-10 recommend answer also reaches the product survey' }) @ApiOkResponse(OBJ)
  async inviteSubmit(@Param('token') token: string, @Body() b: FeedbackReviewBody) { return this.svc.submit(await this.svc.invitedService(token), b, { name: null }); }

  // ── public ──
  @Public() @Post('check') @HttpCode(200) @ApiOperation({ summary: 'Live check of a comment before sending: OK or NEEDS_REPHRASE, with categories and stripped personal-data kinds (never the matched words)' }) @ApiOkResponse(OBJ)
  check(@Body() b: FeedbackCheckBody) { return this.svc.check(b.comment); }
  @Public() @Get('config/:type') @ApiOperation({ summary: 'Active dimensions and tags of a provider type (AR/EN)' }) @ApiOkResponse(OBJ)
  config(@Param('type') type: string) { if (!isProviderType(type)) throw notFound('PROVIDER_TYPE_UNKNOWN', 'Unknown provider type'); return this.svc.formConfig(type); }
  @Public() @Get('providers/:type/:ref/summary') @ApiOperation({ summary: 'Public rating of a provider: average, count, distribution, per-dimension averages, the "New" rule' }) @ApiOkResponse(OBJ)
  summary(@Param('type') type: string, @Param('ref') ref: string) { return this.svc.summary(type, ref); }
  @Public() @Get('providers/:type/:ref/reviews') @ApiOperation({ summary: 'Public verified reviews (first name and initial only, provider reply), sorted recent | highest | lowest, filtered by stars, comment or tag' }) @ApiOkResponse(OBJ)
  list(@Param('type') type: string, @Param('ref') ref: string, @Query('sort') sort?: string, @Query('stars') stars?: string, @Query('withComment') withComment?: string, @Query('tag') tag?: string, @Query('page') page?: string) {
    return this.svc.list(type, ref, { sort, stars: stars ? Number(stars) : undefined, withComment: withComment === 'true', tag: tag?.slice(0, 40), page: page ? Number(page) : undefined });
  }
  @Public() @Get('ratings') @ApiOperation({ summary: 'Listing cards: ratings of up to 50 providers (ids=TYPE:ref,TYPE:ref)' }) @ApiOkResponse(OBJ)
  ratings(@Query('ids') ids?: string) { return this.svc.batch((ids ?? '').split(',').map((x) => x.trim()).filter(Boolean)); }
  @Public() @Post('reviews/:id/report') @HttpCode(200) @ApiOperation({ summary: 'Report a review (one report per reporter); repeated reports send it back to moderation' }) @ApiOkResponse(OBJ)
  report(@Req() req: Request, @Param('id') id: string, @Body() b: FeedbackReportBody) { return this.svc.report(id, b.reason, ipHashOf(req.ip)); }
}

/** Ops: the moderation queue (approve, hide, edit-mask with a reason; audited), questions per provider type, lexicon and settings. */
@ApiTags('feedback-admin')
@Controller('admin/feedback')
export class FeedbackAdminController {
  constructor(private readonly svc: FeedbackService) {}
  @Roles(...OPS_ROLES) @Get('moderation') @ApiOperation({ summary: 'Review moderation queue (OPEN | RESOLVED)' }) @ApiOkResponse(OBJ)
  queue(@Query('status') status?: string) { return this.svc.queue(status); }
  @Roles(...OPS_ROLES) @Post('moderation/:id/decide') @HttpCode(200) @ApiOperation({ summary: 'APPROVE | HIDE | MASK (edited text) with a reason; audited' }) @ApiOkResponse(OBJ)
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: FeedbackDecideBody) { return this.svc.decide(u.sub, id, b); }
  @Roles(...CONFIG_ROLES) @Get('config/:type') @ApiOperation({ summary: 'Dimensions and tags of a provider type (all, with active flags)' }) @ApiOkResponse(OBJ)
  getConfig(@Param('type') type: string) { return this.svc.opsConfig(type); }
  @Roles(...CONFIG_ROLES) @Put('config/:type') @ApiOperation({ summary: 'Replace the dimensions and tags of a provider type (AR/EN labels; overall stays); new version; audited' }) @ApiOkResponse(OBJ)
  putConfig(@CurrentUser() u: AuthUser, @Param('type') type: string, @Body() b: FeedbackConfigBody) { return this.svc.saveConfig(u.sub, type, b); }
  @Roles(...OPS_ROLES) @Get('lexicon') @ApiOperation({ summary: 'Built-in and added lexicon terms' }) @ApiOkResponse(OBJ)
  lexicon() { return this.svc.lexiconList(); }
  @Roles(...OPS_ROLES) @Post('lexicon') @HttpCode(200) @ApiOperation({ summary: 'Add a term or switch one on/off; audited' }) @ApiOkResponse(OBJ)
  setTerm(@CurrentUser() u: AuthUser, @Body() b: FeedbackLexiconBody) { return this.svc.lexiconSet(u.sub, b); }
  @Roles(...OPS_ROLES) @Get('settings') @ApiOkResponse(OBJ) settings() { return this.svc.settings(); }
  @Roles(...OPS_ROLES) @Put('settings') @ApiOperation({ summary: 'Engine settings (stars while pending, New threshold, Bayesian prior, edit window, report threshold); audited' }) @ApiOkResponse(OBJ)
  putSettings(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.svc.saveSettings(u.sub, b); }
}

const SIGNED = () => applyDecorators(
  ApiHeader({ name: 'X-Kiorly-Client-Key', required: true }), ApiHeader({ name: 'X-Kiorly-Timestamp', required: true }), ApiHeader({ name: 'X-Kiorly-Nonce', required: true }),
  ApiHeader({ name: 'X-Kiorly-Signature', required: true }), ApiHeader({ name: 'X-Kiorly-Org-Ref', required: false, description: 'Clinic: the organisation (required). Radiology, Dental, Pharmacy, Lab: the centre the signed links name (scopes to that centre); omitted = every centre of the registration' }),
  ApiUnauthorizedResponse({ description: 'Unsigned, unknown key, wrong secret, stale or replayed signature' }),
);

/** Providers read their reviews and reply (once, editable) from their own product, through a signed call (the Kiorly provider console API). */
@ApiTags('partner')
@Controller('vertical/reviews')
export class FeedbackProviderController {
  constructor(private readonly svc: FeedbackService, private readonly auth: PassportPartnerAuthService) {}
  @Public() @SIGNED() @Get() @ApiOperation({ summary: 'The calling organisation\'s reviews (newest first, 20 per page; unreplied=true filters)' }) @ApiOkResponse(OBJ)
  async list(@Req() req: PassportPartnerReq, @Query('page') page?: string, @Query('unreplied') unreplied?: string) { const a = await this.auth.authenticate(req, { tenantOrgRef: true }); return this.svc.providerReviews(a, { page: Number(page) || 1, unreplied: unreplied === 'true' }); }
  @Public() @SIGNED() @Put(':id/reply') @ApiOperation({ summary: 'Public reply to one review (one per review, editable; 422 REPLY_NEEDS_REPHRASE)' }) @ApiOkResponse(OBJ)
  async reply(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: FeedbackReplyBody) { const a = await this.auth.authenticate(req, { tenantOrgRef: true }); return this.svc.reply(a, id, b.text); }
}

