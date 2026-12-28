import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads, PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { createHash } from 'node:crypto';
import { signKiorlyRequest, validateEvent } from '@kiorly/contracts';
import { Prisma, Review } from '@kiorly/prisma-client';
import { cfg } from '@kiorly/platform/common/config';
import { decryptField } from '@kiorly/platform/common/crypto';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { outboundFetch } from '@kiorly/platform/common/outbound-http';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { VERTICAL_API_PATH } from '@kiorly/platform/common/vertical-api-path';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { DEFAULT_CONFIG, DEFAULT_SETTINGS, FeedbackSettings, isProviderType, OVERALL, ProviderType, TypeConfig, validateTypeConfig } from './feedback-config';
import { buildLexicon, filterComment, LEXICON_CATEGORIES, LexiconCategory, LexiconLang, lexiconKey, Lexicon, SEED_LEXICON, stripPersonalData } from './review-filter';
import { REVIEW_AI_MODERATOR, type ReviewAiModerator } from './ai-moderation';
import { isApiLocale } from '@kiorly/platform/common/locales';

const MARKET = 'EG';
const FLAG = 'kiorly.patient_feedback';
const AI_FLAG = 'kiorly.review_ai_moderation';
const MAX_COMMENT = 1000;
const MAX_TAGS = 8;
export type ServiceKind = 'booking' | 'pharmacy' | 'lab' | 'imaging' | 'surgery' | 'travel';
/** Refuses a review by someone who works for, or is, the thing reviewed. Registered by the module that knows those relationships. */
export type ReviewGuard = (r: { sub: string; providerType: string; providerRef: string }) => Promise<void>;
export const SERVICE_KINDS: readonly ServiceKind[] = ['booking', 'pharmacy', 'lab', 'imaging', 'surgery', 'travel'];

/** A verified, completed service the patient may review (one review per service). */
interface Service {
  key: string; // Review.bookingId: the booking/order id, or sv1:<client>:<org>:<survey>
  sub: string;
  providerType: ProviderType;
  providerRef: string;
  orgRef: string | null;
  providerName: { en: string | null; ar: string | null };
  source: 'KIORLY_BOOKING' | 'KIORLY_ORDER' | 'PRODUCT_INVITATION';
  clinic?: { clinicId: string; clinicianId: string; kiorlyAppointmentId: string };
  surveyToken?: string;
  completed: boolean;
}
export interface ReviewInput { overall: number; dimensions?: Record<string, number>; tags?: string[]; comment?: string; recommendNps?: number; locale?: string }
type Rating = { average: number; count: number; distribution: Record<'1' | '2' | '3' | '4' | '5', number>; dimensions: Record<string, number>; bayesScore: number };

const round2 = (n: number) => Math.round(n * 100) / 100;
const PRODUCT_TYPE: Record<string, ProviderType> = { DENTAL: 'DENTAL', RADIOLOGY: 'RADIOLOGY', PHARMACY: 'PHARMACY', NURSE: 'NURSE', PHYSIO: 'PHYSIO', CLINIC: 'CLINIC_DOCTOR' };
const PROFESSION_TYPE: Record<string, ProviderType> = { PHYSICIAN: 'CLINIC_DOCTOR', DENTIST: 'DENTAL', NURSE: 'NURSE', PHYSIOTHERAPIST: 'PHYSIO' };
/** Provider types that are Kiorly Clinic marketplace listings (the Provider table and the legacy Kiorly review sync). */
const LISTING_TYPES: readonly ProviderType[] = ['CLINIC_DOCTOR', 'NURSE', 'PHYSIO', 'DENTAL'];

/** "Amira Samy" -> "Amira S."; "أميرة سامي" -> "أميرة س."; one name -> that name. Never more than a first name and an initial. */
export function authorLabelOf(name: string | null | undefined): string | null {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const first = parts[0].slice(0, 24);
  return parts.length > 1 ? `${first} ${[...parts[parts.length - 1]][0]}.` : first;
}

/** Aggregate of the counted reviews: overall average, distribution, per-dimension averages and the Bayesian sort score ((C*m + sum) / (C + n)). */
export function aggregate(rows: { rating: number; dimensions: unknown }[], prior: { count: number; mean: number }): Rating {
  const distribution = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 } as Rating['distribution'];
  const sums = new Map<string, [number, number]>();
  let sum = 0;
  for (const r of rows) {
    sum += r.rating; distribution[String(r.rating) as keyof Rating['distribution']]++;
    const d = (r.dimensions && typeof r.dimensions === 'object' ? r.dimensions : {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries({ ...d, overall: r.rating })) if (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 5) { const s = sums.get(k) ?? [0, 0]; sums.set(k, [s[0] + (v as number), s[1] + 1]); }
  }
  const n = rows.length;
  const dimensions = Object.fromEntries([...sums].map(([k, [s, c]]) => [k, round2(s / c)]));
  return { average: n ? round2(sum / n) : 0, count: n, distribution, dimensions, bayesScore: round2((prior.count * prior.mean + sum) / (prior.count + n)) };
}

@Injectable()
export class FeedbackService implements OnModuleInit {
  private readonly log = new Logger('feedback');
  private lex: { at: number; value: Lexicon } | null = null;
  /** Mock mode (VERTICALS_MODE != real): rating updates that would have been sent to a product (tests). */
  readonly delivered: { orgRef: string | null; body: Record<string, unknown> }[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FlagsService,
    @Inject(SVC.booking) private readonly booking: ServiceHandles['booking'],
    @Inject(SVC.catalog) private readonly catalog: ServiceHandles['catalog'],
    private readonly outbox: OutboxService,
    @Inject(SVC.surveys) private readonly survey: ServiceHandles['surveys'],
    @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads,
    @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads,
    @Optional() @Inject(REVIEW_AI_MODERATOR) private readonly ai?: ReviewAiModerator,
    /** DEFECT-23: the self-review rules read provider-owned rows (affiliations, practitioner links), so the provider serves the check; bound only when this process talks to a separate provider (fail closed: typed 503, never an allowed review). */
    @Optional() @Inject(SVC.reviewGuard) private readonly reviewGuard?: ServiceHandles['reviewGuard']
  ) {}

  onModuleInit() {
    this.outbox.register('feedback.rating_push', (e) => this.pushRating(e.payload));
  }

  // ───────────────────────── configuration ─────────────────────────

  async settings(): Promise<FeedbackSettings> {
    const rows = await this.prisma.reviewSetting.findMany();
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) if (r.key in DEFAULT_SETTINGS && typeof r.value === typeof (DEFAULT_SETTINGS as Record<string, unknown>)[r.key]) out[r.key] = r.value;
    return out as FeedbackSettings;
  }
  async config(type: ProviderType): Promise<TypeConfig> {
    const row = await this.prisma.reviewTypeConfig.findUnique({ where: { providerType: type } });
    const base = row ? { version: row.version, dimensions: row.dimensions as unknown as TypeConfig['dimensions'], tags: row.tags as unknown as TypeConfig['tags'] } : DEFAULT_CONFIG[type];
    const dims = base.dimensions.some((d) => d.key === 'overall') ? base.dimensions : [OVERALL, ...base.dimensions];
    return { providerType: type, version: base.version, dimensions: [...dims].sort((a, b) => (a.key === 'overall' ? -1 : b.key === 'overall' ? 1 : a.order - b.order)), tags: base.tags };
  }
  /** Public form configuration: active dimensions and tags only. */
  async formConfig(type: ProviderType) {
    const c = await this.config(type);
    return { providerType: type, version: c.version, dimensions: c.dimensions.filter((d) => d.active).map(({ key, en, ar }) => ({ key, en, ar, required: key === 'overall' })), tags: c.tags.filter((t) => t.active).map(({ key, en, ar, tone }) => ({ key, en, ar, tone })), maxComment: MAX_COMMENT, maxTags: MAX_TAGS };
  }
  async lexicon(): Promise<Lexicon> {
    if (this.lex && Date.now() - this.lex.at < 30_000) return this.lex.value;
    const rows = await this.prisma.reviewLexiconTerm.findMany();
    const value = buildLexicon(SEED_LEXICON, rows.map((r) => ({ term: r.term, lang: r.lang as LexiconLang, category: r.category as LexiconCategory, active: r.active })));
    this.lex = { at: Date.now(), value };
    return value;
  }

  // ───────────────────────── verified services ─────────────────────────

  private async providerOfListing(providerId: string) {
    const p = await this.providerReads.findUnique({ where: { id: providerId }, select: { profession: true, nameEn: true, nameAr: true, tenantId: true } });
    return { type: PROFESSION_TYPE[p?.profession ?? 'PHYSICIAN'] ?? 'CLINIC_DOCTOR', name: { en: p?.nameEn ?? null, ar: p?.nameAr ?? null }, orgRef: p?.tenantId ?? null };
  }

  /** A Kiorly booking or order of this patient. Only COMPLETED / DISPENSED / RESULT_RELEASED / REPORT_RELEASED services can be reviewed. 404 for anyone else's. */
  async kiorexService(sub: string, kind: ServiceKind, id: string): Promise<Service> {
    if (kind === 'booking') {
      const b = await this.booking.completedForReview(sub, id); // 404 when not the owner
      const p = await this.providerOfListing(b.providerId);
      return { key: b.id, sub, providerType: p.type, providerRef: b.providerId, orgRef: p.orgRef, providerName: p.name, source: 'KIORLY_BOOKING', completed: b.status === 'COMPLETED' && !!b.kiorlyAppointmentId, clinic: { clinicId: b.clinicId, clinicianId: b.clinicianId, kiorlyAppointmentId: b.kiorlyAppointmentId ?? '' } };
    }
    if (kind === 'pharmacy') {
      const o = await this.providerOwned.pharmacyOrder.findUnique({ where: { id }, select: { sub: true, pharmacyId: true, registrationId: true, status: true } });
      if (!o || o.sub !== sub) throw notFound('SERVICE_NOT_FOUND', 'Order not found');
      return { key: id, sub, providerType: 'PHARMACY', providerRef: o.pharmacyId, orgRef: o.registrationId, providerName: { en: null, ar: null }, source: 'KIORLY_ORDER', completed: ['DISPENSED', 'PARTIALLY_FULFILLED'].includes(o.status) };
    }
    if (kind === 'lab') {
      const o = await this.providerOwned.labBooking.findUnique({ where: { id }, select: { sub: true, labId: true, registrationId: true, status: true } });
      if (!o || o.sub !== sub) throw notFound('SERVICE_NOT_FOUND', 'Lab booking not found');
      const f = await this.providerOwned.labFacilityRecord.findUnique({ where: { labId: o.labId }, select: { name: true } });
      return { key: id, sub, providerType: 'LAB', providerRef: o.labId, orgRef: o.registrationId, providerName: { en: f?.name ?? null, ar: f?.name ?? null }, source: 'KIORLY_ORDER', completed: ['COLLECTED', 'RESULT_RELEASED'].includes(o.status) };
    }
    if (kind === 'imaging') {
      const o = await this.providerOwned.imagingBooking.findUnique({ where: { id }, select: { sub: true, facilityId: true, status: true } });
      if (!o || o.sub !== sub) throw notFound('SERVICE_NOT_FOUND', 'Imaging booking not found');
      const f = await this.providerOwned.imagingFacilityRecord.findUnique({ where: { facilityId: o.facilityId }, select: { name: true, nameAr: true } });
      return { key: id, sub, providerType: 'RADIOLOGY', providerRef: o.facilityId, orgRef: null, providerName: { en: f?.name ?? null, ar: f?.nameAr ?? f?.name ?? null }, source: 'KIORLY_ORDER', completed: o.status === 'REPORT_RELEASED' };
    }
    if (kind === 'surgery') {
      const c = await this.prisma.surgicalCase.findUnique({ where: { id }, select: { patientSub: true, facilityRef: true, journeyStatus: true } });
      if (!c || c.patientSub !== sub || !c.facilityRef) throw notFound('SERVICE_NOT_FOUND', 'Surgical case not found');
      const f = await this.providerOwned.registryFacility.findUnique({ where: { id: c.facilityRef }, select: { nameEn: true, nameAr: true } });
      return { key: `surgery:${id}`, sub, providerType: 'HOSPITAL', providerRef: c.facilityRef, orgRef: c.facilityRef, providerName: { en: f?.nameEn ?? null, ar: f?.nameAr ?? null }, source: 'KIORLY_ORDER', completed: ['COMPLETED', 'CLOSED'].includes(c.journeyStatus) };
    }
    if (kind === 'travel') {
      const t = await this.prisma.travelTrip.findUnique({ where: { id }, select: { patientSub: true, agencyId: true, status: true } });
      if (!t || t.patientSub !== sub) throw notFound('SERVICE_NOT_FOUND', 'Trip not found');
      const a = await this.prisma.travelAgency.findUnique({ where: { id: t.agencyId }, select: { nameEn: true, nameAr: true, orgRef: true } });
      return { key: `travel:${id}`, sub, providerType: 'TRAVEL_AGENCY', providerRef: t.agencyId, orgRef: a?.orgRef ?? null, providerName: { en: a?.nameEn ?? null, ar: a?.nameAr ?? null }, source: 'KIORLY_ORDER', completed: ['COMPLETED', 'CLOSED'].includes(t.status) };
    }
    throw badRequest('SERVICE_KIND_INVALID', 'kind must be booking, pharmacy, lab, imaging, surgery or travel');
  }

  /** A product's signed review invitation (sv1, contracts 1.63.0/1.64.0): the link itself proves a completed visit at that organisation. Works without a Kiorly login. */
  async invitedService(token: string): Promise<Service> {
    const { c } = await this.survey.verify(token);
    const type = PRODUCT_TYPE[c.product] ?? 'CLINIC_DOCTOR';
    const key = `sv1:${c.clientKey}:${c.orgRef}:${c.surveyRef}`;
    const pseudo = `invite:${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
    let providerRef = c.providerRef ?? c.orgRef;
    let providerType: ProviderType = type;
    let providerName = await this.survey.displayName(c); // 1.68.0: orgName may be absent
    // a Clinic-family link may name the marketplace listing: the listing's own profession decides the questions (one provider, one rating); otherwise the organisation is the provider
    if (c.providerRef && LISTING_TYPES.includes(type)) {
      const p = await this.providerReads.findUnique({ where: { id: c.providerRef }, select: { id: true } });
      if (p) { const l = await this.providerOfListing(p.id); providerType = l.type; providerName = { en: l.name.en ?? providerName.en, ar: l.name.ar ?? l.name.en ?? providerName.ar }; } else providerRef = c.orgRef;
    }
    return { key, sub: pseudo, providerType, providerRef, orgRef: c.orgRef, providerName, source: 'PRODUCT_INVITATION', completed: true, surveyToken: token };
  }

  // ───────────────────────── patient: form, submit, edit ─────────────────────────

  private readonly guards: ReviewGuard[] = [];
  registerGuard(guard: ReviewGuard) { this.guards.push(guard); }
  async assertMayReview(r: { sub: string; providerType: string; providerRef: string }) { if (this.reviewGuard) await this.reviewGuard.check(r); for (const g of this.guards) await g(r); }

  async assertOn() { await this.flags.assertEnabled(FLAG, { market: MARKET }); }

  private async existing(key: string) { return this.prisma.review.findUnique({ where: { bookingId: key } }); }

  async form(s: Service) {
    await this.assertOn();
    const r = await this.existing(s.key);
    const now = new Date();
    return {
      providerType: s.providerType, providerName: s.providerName, source: s.source, completed: s.completed,
      config: await this.formConfig(s.providerType),
      askRecommend: s.source === 'PRODUCT_INVITATION', // product links also feed the product's own 0-10 survey; Kiorly bookings use the "would recommend" stars
      review: r ? this.presentOwn(r) : null,
      editable: r ? r.editableUntil > now : s.completed,
    };
  }

  /** Create the one review of this service, or change it inside the edit window. */
  async submit(s: Service, i: ReviewInput, actor: { name?: string | null }) {
    await this.assertOn();
    if (!s.completed) throw forbidden('NOT_A_COMPLETED_SERVICE', 'Only a completed visit or order can be reviewed');
    await this.assertMayReview(s);
    const cfgT = await this.config(s.providerType);
    const set = await this.settings();
    const v = this.validate(i, cfgT);
    const lex = await this.lexicon();
    const f = v.comment ? filterComment(v.comment, lex) : null;
    let hold = f?.outcome === 'HOLD';
    const categories: string[] = [...(f?.categories ?? [])];
    if (f && !hold && this.ai && process.env.REVIEW_AI_MODERATION === 'on' && (await this.flags.isEnabled(AI_FLAG, { market: MARKET }).catch(() => false))) {
      const a = await this.ai.check(f.text).catch(() => null); // a second opinion can only hold, never publish
      if (a?.hold) { hold = true; categories.push('AI'); }
    }
    const comment = f?.text ?? null;
    const commentState = !comment ? 'NONE' : hold ? 'PENDING_MODERATION' : 'PUBLISHED';
    const status = hold ? 'PENDING_MODERATION' : 'VISIBLE';
    const countsInRating = hold ? set.starsCountWhilePending : true;
    const prev = await this.existing(s.key);
    if (prev && prev.sub !== s.sub) throw notFound('SERVICE_NOT_FOUND', 'Not found');
    let r: Review;
    let isNew = false;
    if (prev) {
      if (prev.editableUntil < new Date()) throw forbidden('REVIEW_EDIT_WINDOW_CLOSED', `Reviews are editable for ${set.editWindowDays} days`);
      const opsHidden = prev.status === 'HIDDEN';
      r = await this.prisma.review.update({ where: { id: prev.id }, data: {
        rating: v.overall, dimensions: v.dimensions as Prisma.InputJsonValue, configVersion: cfgT.version, tags: v.tags, text: comment, recommendNps: v.recommendNps ?? prev.recommendNps, locale: v.locale ?? prev.locale,
        status: opsHidden ? 'HIDDEN' : status, commentState: opsHidden ? 'HIDDEN' : commentState, countsInRating: opsHidden ? false : countsInRating, syncStatus: 'PENDING',
      } });
      if (opsHidden) await this.openCase(r.id, 'EDIT', { categories, stripped: f?.stripped ?? [] });
    } else {
      try {
        r = await this.prisma.review.create({ data: {
          bookingId: s.key, sub: s.sub, providerId: s.providerRef, providerType: s.providerType, source: s.source, orgRef: s.orgRef,
          clinicId: s.clinic?.clinicId ?? '', clinicianId: s.clinic?.clinicianId ?? '', kiorlyAppointmentId: s.clinic?.kiorlyAppointmentId ?? '',
          rating: v.overall, dimensions: v.dimensions as Prisma.InputJsonValue, configVersion: cfgT.version, tags: v.tags, text: comment, recommendNps: v.recommendNps ?? null,
          authorLabel: authorLabelOf(actor.name), locale: v.locale ?? null, status, commentState, countsInRating,
          editableUntil: new Date(Date.now() + set.editWindowDays * 86_400_000),
        } });
        isNew = true;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('REVIEW_EXISTS', 'This visit was already reviewed');
        throw e;
      }
    }
    if (hold && !(await this.prisma.moderationCase.findFirst({ where: { reviewId: r.id, status: 'OPEN', kind: { in: ['FILTER', 'AI'] } } }))) await this.openCase(r.id, categories.includes('AI') ? 'AI' : 'FILTER', { categories, stripped: f?.stripped ?? [] });
    if (!hold && !prev?.status.startsWith('HIDDEN')) await this.prisma.moderationCase.updateMany({ where: { reviewId: r.id, status: 'OPEN', kind: { in: ['FILTER', 'AI'] } }, data: { status: 'RESOLVED', resolution: 'REPHRASED', resolvedBy: 'patient', resolvedAt: new Date() } });
    // product links: the 0-10 answer and the published comment reach the product's own survey (asked once)
    if (s.surveyToken && v.recommendNps !== undefined && !r.surveyResponseId) {
      const sr = await this.survey.recordFromReview(s.surveyToken, v.recommendNps, commentState === 'PUBLISHED' ? comment ?? undefined : undefined).catch((e: unknown) => { this.log.warn(`survey forward: ${(e as Error).message}`); return null; });
      if (sr) r = await this.prisma.review.update({ where: { id: r.id }, data: { surveyResponseId: sr } });
    }
    await this.afterChange(r, isNew && r.rating <= 2 ? r.id : undefined);
    return { review: this.presentOwn(r), outcome: commentState === 'PENDING_MODERATION' ? 'PENDING_MODERATION' : comment ? 'PUBLISHED' : 'NO_COMMENT', stripped: f?.stripped ?? [] };
  }

  private validate(i: ReviewInput, c: TypeConfig) {
    if (!Number.isInteger(i.overall) || i.overall < 1 || i.overall > 5) throw badRequest('INVALID_RATING', 'overall must be 1..5');
    const active = new Map(c.dimensions.filter((d) => d.active).map((d) => [d.key, d]));
    const dimensions: Record<string, number> = { overall: i.overall };
    for (const [k, val] of Object.entries(i.dimensions ?? {})) {
      if (k === 'overall') continue;
      if (!active.has(k)) throw badRequest('UNKNOWN_DIMENSION', `Unknown rating dimension ${k}`);
      if (!Number.isInteger(val) || val < 1 || val > 5) throw badRequest('INVALID_RATING', `${k} must be 1..5`);
      dimensions[k] = val;
    }
    const tagKeys = new Set(c.tags.filter((t) => t.active).map((t) => t.key));
    const tags = [...new Set(i.tags ?? [])];
    if (tags.length > MAX_TAGS) throw badRequest('TOO_MANY_TAGS', `At most ${MAX_TAGS} tags`);
    for (const t of tags) if (!tagKeys.has(t)) throw badRequest('UNKNOWN_TAG', `Unknown tag ${t}`);
    const comment = typeof i.comment === 'string' ? i.comment.trim() : '';
    if (comment.length > MAX_COMMENT) throw badRequest('COMMENT_TOO_LONG', `At most ${MAX_COMMENT} characters`);
    if (i.recommendNps !== undefined && i.recommendNps !== null && (!Number.isInteger(i.recommendNps) || i.recommendNps < 0 || i.recommendNps > 10)) throw badRequest('NPS_INVALID', 'recommendNps must be 0..10');
    const locale = isApiLocale(i.locale) ? i.locale : undefined;
    return { overall: i.overall, dimensions, tags, comment: comment || null, recommendNps: i.recommendNps ?? undefined, locale };
  }

  /** The form's live check: would this comment publish? Categories and stripped kinds only (no matched words). */
  async check(comment: string) {
    const f = filterComment(String(comment ?? '').slice(0, MAX_COMMENT), await this.lexicon());
    return { outcome: f.outcome === 'HOLD' ? 'NEEDS_REPHRASE' : 'OK', categories: f.categories, stripped: f.stripped };
  }

  private async openCase(reviewId: string, kind: string, matches: object) {
    await this.prisma.moderationCase.create({ data: { reviewId, kind, reason: kind === 'REPORT' ? 'REPORTED' : (matches as { categories?: string[] }).categories?.join(',') || kind, matches: matches as Prisma.InputJsonValue } });
  }

  /** The author appeals a hidden or masked review, once. It goes to the moderation queue as an APPEAL case; the person who hid it cannot decide it (see decide). */
  async appeal(sub: string, reviewId: string, reason: string) {
    await this.assertOn();
    const r = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!r || r.sub !== sub) throw notFound('REVIEW_NOT_FOUND', 'Review not found'); // never confirm that someone else's review exists
    if (r.status !== 'HIDDEN' && r.commentState !== 'MASKED' && r.commentState !== 'HIDDEN') throw conflict('NOTHING_TO_APPEAL', 'Only a hidden or edited review can be appealed');
    if (await this.prisma.moderationCase.findFirst({ where: { reviewId, kind: 'APPEAL' } })) throw conflict('ALREADY_APPEALED', 'This review was already appealed');
    const why = ['NOT_OFFENSIVE', 'EDIT_CHANGED_MEANING', 'OTHER'].includes(reason) ? reason : 'OTHER';
    await this.openCase(reviewId, 'APPEAL', { categories: [why] });
    return { status: 'APPEAL_OPEN' as const };
  }

  async mine(sub: string) {
    const rows = await this.prisma.review.findMany({ where: { sub }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((r) => this.presentOwn(r));
  }

  presentOwn(r: Review) {
    return {
      id: r.id, serviceKey: r.bookingId.startsWith('sv1:') ? null : r.bookingId, providerType: r.providerType, providerRef: r.providerId, overall: r.rating, dimensions: (r.dimensions ?? { overall: r.rating }) as Record<string, number>,
      tags: r.tags, comment: r.text, commentState: r.commentState, status: r.status, recommendNps: r.recommendNps, reply: r.clinicReply ? { text: r.clinicReply, at: r.replyAt } : null,
      editableUntil: r.editableUntil, createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }

  // ───────────────────────── aggregates and the ProviderRatingUpdated event ─────────────────────────

  private async afterChange(r: Review, lowScoreReviewRef?: string) {
    await this.recompute(r.providerType as ProviderType, r.providerId, r.orgRef, lowScoreReviewRef);
    if (r.source === 'KIORLY_BOOKING' && r.kiorlyAppointmentId) await this.outbox.enqueue(this.prisma, { type: 'kiorly.reviews_sync', target: 'KIORLY', aggregateType: 'Provider', aggregateId: r.providerId, payload: { providerId: r.providerId } });
  }

  /** Legacy single-star reviews (POST bookings/:id/review) keep the same aggregate: recompute a Clinic listing by its profession's provider type. */
  async recomputeListing(providerId: string) { const p = await this.providerOfListing(providerId); return this.recompute(p.type, providerId, p.orgRef); }

  /** Recompute one provider's public rating, store it, mirror it on the Clinic listing and tell the product (ProviderRatingUpdated). */
  async recompute(type: ProviderType, providerRef: string, orgRef?: string | null, lowScoreReviewRef?: string) {
    const set = await this.settings();
    const rows = await this.prisma.review.findMany({ where: { providerId: providerRef, countsInRating: true, status: { in: ['VISIBLE', 'PENDING_MODERATION'] } }, select: { rating: true, dimensions: true } });
    const a = aggregate(rows, { count: set.bayesPriorCount, mean: set.bayesPriorMean });
    const id = `${type}:${providerRef}`;
    const data = { average: a.average, count: a.count, distribution: a.distribution as Prisma.InputJsonValue, dimensions: a.dimensions as Prisma.InputJsonValue, bayesScore: a.bayesScore, ...(orgRef ? { orgRef } : {}) };
    const row = await this.prisma.providerRating.upsert({ where: { id }, create: { id, providerType: type, providerRef, ...data }, update: data });
    if (LISTING_TYPES.includes(type)) await this.catalog.updateRating(providerRef, a.average, a.count);
    const event = { ratingId: id, providerType: type, providerRef, ...(row.orgRef ? { orgRef: row.orgRef } : {}), average: a.average, count: a.count, distribution: a.distribution, dimensions: a.dimensions, ...(lowScoreReviewRef ? { lowScoreReviewRef } : {}), updatedAt: row.updatedAt.toISOString() };
    const ok = validateEvent('ProviderRatingUpdated', { eventId: `chk_${id}`.slice(0, 120), type: 'ProviderRatingUpdated', aggregateType: 'ProviderRating', aggregateId: id, occurredAt: row.updatedAt.toISOString(), data: event });
    if (!ok.valid) { this.log.error(`ProviderRatingUpdated invalid: ${ok.errors.join('; ').slice(0, 300)}`); return a; }
    await this.outbox.enqueue(this.prisma, { type: 'feedback.rating_push', target: 'PRODUCT', aggregateType: 'ProviderRating', aggregateId: id, payload: event });
    return a;
  }

  /** Outbox handler: POST {product}/vertical/v1/ratings, signed like every verticals call (contracts 1.64.0). The organisation's registration decides the target. */
  async pushRating(event: Record<string, any>) {
    const body = { eventId: createHash('sha256').update(`${event.ratingId}|${event.updatedAt}|${event.count}|${event.average}`).digest('hex').slice(0, 40), ...event };
    if (process.env.VERTICALS_MODE !== 'real') { this.delivered.push({ orgRef: event.orgRef ?? null, body }); return; }
    const t = await this.targetOf(event.providerType as ProviderType, event.orgRef ?? null, event.providerRef);
    if (!t) return; // no product to tell (a Kiorex-only listing, or an organisation without a registration): nothing to retry
    const url = `${t.base}/ratings`; const raw = JSON.stringify(body);
    const sig = signKiorlyRequest({ clientKey: t.clientKey, clientSecret: t.clientSecret, method: 'POST', path: new URL(url).pathname, body: raw });
    const res = await outboundFetch(url, { method: 'POST', headers: { ...sig.headers, 'content-type': 'application/json', 'x-kiorly-org-ref': t.orgRef, 'idempotency-key': body.eventId }, body: raw, signal: AbortSignal.timeout(8000) });
    if (res.status >= 500 || res.status === 429) throw new Error(`rating push HTTP ${res.status}`); // retried by the outbox; 4xx (feature off, unknown org) is final
  }
  private async targetOf(type: ProviderType, orgRef: string | null, providerRef?: string): Promise<{ base: string; clientKey: string; clientSecret: string; orgRef: string } | null> {
    if (!orgRef) return null;
    if (['PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL'].includes(type)) {
      // the registration: by id (Kiorly orders carry it), else by the client key of this provider's product-link reviews (sv1:<clientKey>:<orgRef>:<surveyRef>)
      let reg = await this.providerOwned.partnerRegistration.findUnique({ where: { id: orgRef } });
      if (!reg && providerRef) {
        const r = await this.prisma.review.findFirst({ where: { providerId: providerRef, orgRef, bookingId: { startsWith: 'sv1:' } }, select: { bookingId: true }, orderBy: { createdAt: 'desc' } });
        const key = r?.bookingId.split(':')[1];
        if (key) reg = await this.providerOwned.partnerRegistration.findFirst({ where: { clientKey: key } });
      }
      if (reg?.active) return { base: `${reg.baseUrl.replace(/\/+$/, '')}${VERTICAL_API_PATH}`, clientKey: reg.clientKey, clientSecret: decryptField(reg.clientSecretEnc), orgRef };
    }
    const k = cfg();
    const origin = (() => { try { return new URL(k.kiorlyBaseUrl).origin; } catch { return ''; } })();
    return origin ? { base: `${origin}${VERTICAL_API_PATH}`, clientKey: k.kiorlyClientKey, clientSecret: k.kiorlyClientSecret, orgRef } : null;
  }

  // ───────────────────────── public display ─────────────────────────

  private parseType(type: string): ProviderType { if (!isProviderType(type)) throw notFound('PROVIDER_TYPE_UNKNOWN', 'Unknown provider type'); return type; }

  async summary(typeIn: string, ref: string) {
    let type = this.parseType(typeIn);
    let row = await this.prisma.providerRating.findUnique({ where: { id: `${type}:${ref}` } });
    // a Clinic listing is one provider whatever the caller guessed (doctor, dentist, nurse, physio): use the stored type
    if (!row && LISTING_TYPES.includes(type)) { row = await this.prisma.providerRating.findFirst({ where: { providerRef: ref, providerType: { in: [...LISTING_TYPES] } } }); if (row) type = row.providerType as ProviderType; }
    const [c, set] = await Promise.all([this.config(type), this.settings()]);
    const avgs = (row?.dimensions ?? {}) as Record<string, number>;
    return {
      providerType: type, providerRef: ref, average: row?.average ?? 0, count: row?.count ?? 0,
      distribution: (row?.distribution ?? { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 }) as Record<string, number>,
      dimensions: c.dimensions.filter((d) => d.active && d.key !== 'overall' && avgs[d.key] !== undefined).map((d) => ({ key: d.key, en: d.en, ar: d.ar, average: avgs[d.key] })),
      isNew: (row?.count ?? 0) < set.newBelowCount, newBelowCount: set.newBelowCount,
      tags: c.tags.filter((t) => t.active).map(({ key, en, ar, tone }) => ({ key, en, ar, tone })),
    };
  }

  /** Listing cards: average, count and the small-sample "New" rule for up to 50 providers at once. */
  async batch(ids: string[]) {
    const set = await this.settings();
    const want = [...new Set(ids)].slice(0, 50).filter((i) => /^[A-Z_]+:[\w.:~-]{1,128}$/.test(i));
    const rows = await this.prisma.providerRating.findMany({ where: { id: { in: want } } });
    const by = new Map(rows.map((r) => [r.id, r]));
    return want.map((id) => { const r = by.get(id); const count = r?.count ?? 0; return { id, average: r?.average ?? 0, count, isNew: count < set.newBelowCount, bayesScore: r?.bayesScore ?? null }; });
  }

  /** Public reviews of one provider: verified only, first name and initial, no service detail beyond the provider type. */
  async list(typeIn: string, ref: string, q: { sort?: string; stars?: number; withComment?: boolean; tag?: string; page?: number }) {
    const type = this.parseType(typeIn);
    const set = await this.settings();
    const take = set.pageSize; const page = Math.max(1, Math.min(200, Number(q.page) || 1));
    const where: Prisma.ReviewWhereInput = {
      providerId: ref, status: 'VISIBLE',
      ...(q.stars && q.stars >= 1 && q.stars <= 5 ? { rating: q.stars } : {}),
      ...(q.withComment ? { commentState: { in: ['PUBLISHED', 'MASKED'] } } : {}),
      ...(q.tag ? { tags: { has: q.tag } } : {}),
    };
    const orderBy: Prisma.ReviewOrderByWithRelationInput[] = q.sort === 'highest' ? [{ rating: 'desc' }, { createdAt: 'desc' }] : q.sort === 'lowest' ? [{ rating: 'asc' }, { createdAt: 'desc' }] : [{ createdAt: 'desc' }];
    const [rows, total] = await Promise.all([this.prisma.review.findMany({ where, orderBy, take, skip: (page - 1) * take }), this.prisma.review.count({ where })]);
    const c = await this.config(type);
    const tagLabel = new Map(c.tags.map((t) => [t.key, t]));
    return { providerType: type, page, pageSize: take, total, items: rows.map((r) => this.presentPublic(r, tagLabel)) };
  }
  private presentPublic(r: Review, tagLabel: Map<string, { en: string; ar: string; tone: string }>) {
    const showText = r.commentState === 'PUBLISHED' || r.commentState === 'MASKED';
    return {
      id: r.id, overall: r.rating, dimensions: (r.dimensions ?? {}) as Record<string, number>,
      tags: r.tags.filter((t) => tagLabel.has(t)).map((t) => ({ key: t, ...tagLabel.get(t)! })),
      comment: showText ? r.text : null, author: r.authorLabel, verified: true, providerType: r.providerType,
      reply: r.clinicReply ? { text: r.clinicReply, at: r.replyAt } : null,
      createdAt: r.createdAt, edited: r.updatedAt.getTime() - r.createdAt.getTime() > 60_000 && r.commentState !== 'MASKED',
    };
  }

  /** Report-abuse button: one report per reporter per review; at the threshold the review waits for re-moderation. */
  async report(reviewId: string, reason: string, reporterKey: string) {
    await this.assertOn();
    const r = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!r || r.status !== 'VISIBLE') throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    const why = ['OFFENSIVE', 'PERSONAL_DATA', 'FAKE', 'NOT_A_PATIENT', 'OTHER'].includes(reason) ? reason : 'OTHER';
    try { await this.prisma.reviewReport.create({ data: { reviewId, reason: why, reporterKey } }); } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { status: 'ALREADY_REPORTED' };
      throw e;
    }
    const set = await this.settings();
    const upd = await this.prisma.review.update({ where: { id: reviewId }, data: { reportCount: { increment: 1 } } });
    if (!(await this.prisma.moderationCase.findFirst({ where: { reviewId, status: 'OPEN' } }))) await this.openCase(reviewId, 'REPORT', { reasons: [why] });
    if (upd.reportCount >= set.reportHoldThreshold) {
      const held = await this.prisma.review.update({ where: { id: reviewId }, data: { status: 'PENDING_MODERATION', countsInRating: set.starsCountWhilePending } });
      await this.afterChange(held);
    }
    return { status: 'REPORTED' };
  }

  // ───────────────────────── ops: moderation, configuration, lexicon, settings ─────────────────────────

  async queue(status = 'OPEN') {
    const cases = await this.prisma.moderationCase.findMany({ where: { status: status === 'RESOLVED' ? 'RESOLVED' : 'OPEN' }, orderBy: { createdAt: 'asc' }, take: 200 });
    const reviews = await this.prisma.review.findMany({ where: { id: { in: cases.map((c) => c.reviewId) } } });
    const by = new Map(reviews.map((r) => [r.id, r]));
    return cases.map((c) => {
      const r = by.get(c.reviewId);
      return { id: c.id, kind: c.kind, reason: c.reason, matches: c.matches, status: c.status, resolution: c.resolution, note: c.note, createdAt: c.createdAt, resolvedAt: c.resolvedAt,
        review: r ? { id: r.id, providerType: r.providerType, providerRef: r.providerId, overall: r.rating, dimensions: r.dimensions, tags: r.tags, comment: r.text, commentState: r.commentState, status: r.status, reportCount: r.reportCount, createdAt: r.createdAt } : null };
    });
  }

  /** Approve, hide or edit-mask with a reason; audited. A mask must itself pass the filter. */
  async decide(actor: string, caseId: string, b: { action: 'APPROVE' | 'HIDE' | 'MASK'; reason: string; maskedText?: string }) {
    const c = await this.prisma.moderationCase.findUnique({ where: { id: caseId } });
    if (!c || c.status !== 'OPEN') throw notFound('CASE_NOT_FOUND', 'No open case');
    if (c.kind === 'APPEAL') { // anti-manipulation: an appeal is decided by someone other than the person who made the first decision
      const first = await this.prisma.moderationCase.findFirst({ where: { reviewId: c.reviewId, status: 'RESOLVED', kind: { not: 'APPEAL' } }, orderBy: { resolvedAt: 'desc' }, select: { resolvedBy: true } });
      if (first?.resolvedBy && first.resolvedBy === actor) throw forbidden('SECOND_REVIEWER_REQUIRED', 'An appeal must be decided by a different moderator');
    }
    const reason = (b.reason ?? '').trim();
    if (reason.length < 3) throw badRequest('REASON_REQUIRED', 'A reason is required');
    const r = await this.prisma.review.findUnique({ where: { id: c.reviewId } });
    if (!r) throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    let data: Prisma.ReviewUpdateInput;
    if (b.action === 'APPROVE') data = { status: 'VISIBLE', commentState: r.text ? 'PUBLISHED' : 'NONE', countsInRating: true };
    else if (b.action === 'HIDE') data = { status: 'HIDDEN', commentState: r.text ? 'HIDDEN' : 'NONE', countsInRating: false };
    else {
      const masked = stripPersonalData((b.maskedText ?? '').trim().slice(0, MAX_COMMENT)).text;
      if (!masked) throw badRequest('MASKED_TEXT_REQUIRED', 'Give the edited text');
      if (filterComment(masked, await this.lexicon()).outcome === 'HOLD') throw unprocessable('MASK_STILL_OFFENSIVE', 'The edited text still contains words the filter holds');
      data = { status: 'VISIBLE', commentState: 'MASKED', text: masked, countsInRating: true };
    }
    const resolution = b.action === 'APPROVE' ? 'APPROVED' : b.action === 'HIDE' ? 'HIDDEN' : 'MASKED';
    const upd = await this.prisma.$transaction(async (tx) => {
      const u = await tx.review.update({ where: { id: r.id }, data: { ...data, syncStatus: 'PENDING' } });
      await tx.moderationCase.updateMany({ where: { reviewId: r.id, status: 'OPEN' }, data: { status: 'RESOLVED', resolution, resolvedBy: actor, resolvedAt: new Date(), note: reason.slice(0, 500) } });
      await tx.auditLog.create({ data: { actor, action: `feedback.moderation.${resolution.toLowerCase()}`, resource: 'Review', resourceId: r.id, metadata: { caseId, kind: c.kind, reason: reason.slice(0, 500), providerType: r.providerType } as Prisma.InputJsonValue } });
      return u;
    });
    await this.afterChange(upd);
    return { ok: true, status: upd.status, commentState: upd.commentState };
  }

  async opsConfig(typeIn: string) { return this.config(this.parseType(typeIn)); }
  async saveConfig(actor: string, typeIn: string, b: { dimensions: unknown; tags: unknown }) {
    const type = this.parseType(typeIn);
    const errs = validateTypeConfig(b);
    if (errs.length) throw badRequest('CONFIG_INVALID', errs.slice(0, 5).join('; '), { errors: errs });
    const cur = await this.config(type);
    const dims = (b.dimensions as TypeConfig['dimensions']).map((d, i) => ({ key: d.key, en: d.en.trim(), ar: d.ar.trim(), active: d.key === 'overall' ? true : d.active !== false, order: Number.isInteger(d.order) ? d.order : i }));
    const tags = (b.tags as TypeConfig['tags']).map((t) => ({ key: t.key, en: t.en.trim(), ar: t.ar.trim(), tone: t.tone, active: t.active !== false }));
    const version = cur.version + 1;
    // Interactive form: the audit-outbox extension (P12-19) joins the caller's transaction only in this form; the array form is rejected by Prisma and by the CI guard.
    await this.prisma.$transaction(async (tx) => {
      await tx.reviewTypeConfig.upsert({ where: { providerType: type }, create: { providerType: type, version, dimensions: dims, tags, updatedBy: actor }, update: { version, dimensions: dims, tags, updatedBy: actor } });
      await tx.auditLog.create({ data: { actor, action: 'feedback.config.update', resource: 'ReviewTypeConfig', resourceId: type, metadata: { version, dimensions: dims.map((d) => `${d.key}:${d.active ? 'on' : 'off'}`), tags: tags.length } } });
    });
    return this.config(type);
  }

  async lexiconList() {
    const rows = await this.prisma.reviewLexiconTerm.findMany({ orderBy: { createdAt: 'desc' } });
    const off = new Set(rows.filter((r) => !r.active).map((r) => lexiconKey({ term: r.term, lang: r.lang as LexiconLang })));
    return {
      builtIn: SEED_LEXICON.map((e) => ({ term: e.term, lang: e.lang, category: e.category, active: !off.has(lexiconKey(e)) })),
      custom: rows.map((r) => ({ id: r.id, term: r.term, lang: r.lang, category: r.category, active: r.active, createdBy: r.createdBy, createdAt: r.createdAt })),
      categories: LEXICON_CATEGORIES,
    };
  }
  /** Add a term, or switch a built-in or added term on/off (same term + language). Audited; the cache refreshes at once. */
  async lexiconSet(actor: string, b: { term: string; lang: string; category: string; active: boolean }) {
    const term = (b.term ?? '').trim().slice(0, 60);
    if (!term) throw badRequest('TERM_REQUIRED', 'term is required');
    if (!['EN', 'AR', 'ARABIZI'].includes(b.lang)) throw badRequest('LANG_INVALID', 'lang must be EN, AR or ARABIZI');
    if (!(LEXICON_CATEGORIES as readonly string[]).includes(b.category)) throw badRequest('CATEGORY_INVALID', `category must be one of ${LEXICON_CATEGORIES.join(', ')}`);
    const row = await this.prisma.reviewLexiconTerm.upsert({ where: { term_lang: { term, lang: b.lang } }, create: { term, lang: b.lang, category: b.category, active: b.active !== false, createdBy: actor }, update: { category: b.category, active: b.active !== false } });
    await this.prisma.auditLog.create({ data: { actor, action: `feedback.lexicon.${row.active ? 'on' : 'off'}`, resource: 'ReviewLexiconTerm', resourceId: row.id, metadata: { lang: row.lang, category: row.category } } }); // the term itself is not copied into the audit trail
    this.lex = null;
    return { id: row.id, term: row.term, lang: row.lang, category: row.category, active: row.active };
  }

  async saveSettings(actor: string, b: Record<string, unknown>) {
    const ch: [string, unknown][] = [];
    for (const [k, v] of Object.entries(b ?? {})) {
      if (!(k in DEFAULT_SETTINGS)) throw badRequest('SETTING_UNKNOWN', `Unknown setting ${k}`);
      const d = (DEFAULT_SETTINGS as Record<string, unknown>)[k];
      if (typeof d === 'boolean' ? typeof v !== 'boolean' : !(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000)) throw badRequest('SETTING_INVALID', `${k} has the wrong type or range`);
      if (k === 'bayesPriorMean' && ((v as number) < 1 || (v as number) > 5)) throw badRequest('SETTING_INVALID', 'bayesPriorMean must be 1..5');
      if (['editWindowDays', 'newBelowCount', 'reportHoldThreshold', 'pageSize', 'bayesPriorCount'].includes(k) && !Number.isInteger(v)) throw badRequest('SETTING_INVALID', `${k} must be a whole number`);
      if (k === 'pageSize' && ((v as number) < 1 || (v as number) > 50)) throw badRequest('SETTING_INVALID', 'pageSize must be 1..50');
      ch.push([k, v]);
    }
    for (const [k, v] of ch) await this.prisma.reviewSetting.upsert({ where: { key: k }, create: { key: k, value: v as Prisma.InputJsonValue, updatedBy: actor }, update: { value: v as Prisma.InputJsonValue, updatedBy: actor } });
    if (ch.length) await this.prisma.auditLog.create({ data: { actor, action: 'feedback.settings.update', resource: 'ReviewSetting', resourceId: ch.map(([k]) => k).join(',').slice(0, 190), metadata: Object.fromEntries(ch) as Prisma.InputJsonValue } });
    return this.settings();
  }

  // ───────────────────────── providers (signed product API) ─────────────────────────

  /** The calling organisation's providers: its partner registration (Pharmacy, Lab, Radiology, Dental) or its Clinic listings (tenantId). */
  /**
   * Which reviews a signed provider call may read and answer. Clinic: its listings and organisation. A partner registration: reviews from Kiorly orders bound to the
   * registration, and reviews from sv1 links it signed (the review key is sv1:<clientKey>:<orgRef>:<surveyRef>). A multi-centre product names the centre in
   * X-Kiorly-Org-Ref (tenantOrgRef): then only that centre's links count, so one centre's staff never see another centre's reviews.
   */
  private async orgScope(a: { product: string; orgRef: string; clientKey?: string; tenantOrgRef?: string }): Promise<Prisma.ReviewWhereInput> {
    if (a.product === 'CLINIC') {
      const ids = (await this.providerReads.findMany({ where: { tenantId: a.orgRef }, select: { id: true } })).map((p) => p.id);
      return { OR: [{ orgRef: a.orgRef }, { providerId: { in: ids } }] };
    }
    if (!a.clientKey) return { orgRef: a.orgRef };
    if (a.tenantOrgRef) return { bookingId: { startsWith: `sv1:${a.clientKey}:${a.tenantOrgRef}:` } };
    return { OR: [{ orgRef: a.orgRef }, { bookingId: { startsWith: `sv1:${a.clientKey}:` } }] };
  }

  async providerReviews(a: { product: string; orgRef: string; clientKey?: string; tenantOrgRef?: string }, q: { page?: number; unreplied?: boolean }) {
    const scope = await this.orgScope(a);
    const page = Math.max(1, Number(q.page) || 1);
    const where: Prisma.ReviewWhereInput = { AND: [scope, { status: { in: ['VISIBLE', 'PENDING_MODERATION'] } }, ...(q.unreplied ? [{ clinicReply: null }] : [])] };
    const [rows, total] = await Promise.all([this.prisma.review.findMany({ where, orderBy: { createdAt: 'desc' }, take: 20, skip: (page - 1) * 20 }), this.prisma.review.count({ where })]);
    return {
      page, total,
      items: rows.map((r) => ({ id: r.id, providerType: r.providerType, providerRef: r.providerId, overall: r.rating, dimensions: r.dimensions, tags: r.tags, comment: r.commentState === 'PUBLISHED' || r.commentState === 'MASKED' ? r.text : null, commentPending: r.commentState === 'PENDING_MODERATION', author: r.authorLabel, createdAt: r.createdAt, reply: r.clinicReply ? { text: r.clinicReply, at: r.replyAt } : null })),
    };
  }

  /** Reviews of one provider for a signed-in member of it; the caller checks the membership first. */
  async receivedFor(providerType: string, providerRef: string) {
    await this.assertOn();
    const rows = await this.prisma.review.findMany({ where: { providerType, providerId: providerRef, status: { in: ['VISIBLE', 'PENDING_MODERATION'] } }, orderBy: { createdAt: 'desc' }, take: 50 });
    return { items: rows.map((r) => ({ id: r.id, overall: r.rating, comment: r.commentState === 'PUBLISHED' || r.commentState === 'MASKED' ? r.text : null, author: r.authorLabel, createdAt: r.createdAt, reply: r.clinicReply ? { text: r.clinicReply, at: r.replyAt } : null })) };
  }

  /** The same public reply for a provider that has no product of its own (hospital, travel agency); the caller checks the membership first. */
  async replyFor(providerType: string, providerRef: string, reviewId: string, text: string, actor: string) {
    await this.assertOn();
    return this.publishReply({ providerType, providerId: providerRef }, reviewId, text, actor);
  }

  /** One public reply per review (editable). Personal data is stripped; offensive wording is refused (422) so the provider rephrases. */
  async reply(a: { product: string; orgRef: string; clientKey?: string; tenantOrgRef?: string }, reviewId: string, text: string) {
    await this.assertOn();
    return this.publishReply(await this.orgScope(a), reviewId, text, `${a.product}:${a.orgRef}`);
  }

  private async publishReply(scope: Prisma.ReviewWhereInput, reviewId: string, text: string, actor: string) {
    const r = await this.prisma.review.findFirst({ where: { AND: [scope, { id: reviewId }] } });
    if (!r) throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    const t = String(text ?? '').trim().slice(0, MAX_COMMENT);
    if (!t) throw badRequest('REPLY_REQUIRED', 'Reply text is required');
    const f = filterComment(t, await this.lexicon());
    if (f.outcome === 'HOLD') throw unprocessable('REPLY_NEEDS_REPHRASE', 'Please rephrase the reply; it contains words we do not publish', { categories: f.categories });
    const first = !r.clinicReply;
    const upd = await this.prisma.review.update({ where: { id: r.id }, data: { clinicReply: f.text, replyAt: new Date() } });
    await this.prisma.auditLog.create({ data: { actor, action: first ? 'feedback.reply.create' : 'feedback.reply.edit', resource: 'Review', resourceId: r.id, metadata: { stripped: f.stripped } } });
    return { id: upd.id, reply: { text: upd.clinicReply, at: upd.replyAt } };
  }
}

