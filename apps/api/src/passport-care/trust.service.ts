import { Injectable } from '@nestjs/common';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  disclosureFlags, metricAllowed, moveReview, publicMetrics, responseViolations, reviewEligibility, summarize, type MetricValue, type Observation, type ReviewKind, type ReviewState, type TrustMetric,
} from './trust-core';

/** Operational trust indicators and verified-visit reviews (PASSPORT_SCALE_01 s18). */
@Injectable()
export class PassportTrustService {
  constructor(private readonly prisma: PrismaService) {}

  /** Idempotent on (metric, refId): the same fact is counted once however many times it is reported. */
  async observe(orgId: string, metric: string, ok: boolean, refId: string, occurredAt: Date) {
    if (!metricAllowed(metric)) throw badRequest('METRIC_NOT_ALLOWED', 'Unknown metric, or a clinical-quality inference, which is not supported');
    await this.prisma.passportTrustObservation.upsert({ where: { metric_refId: { metric, refId } }, create: { orgId, metric, ok, refId, occurredAt }, update: {} });
  }
  observeSafe(orgId: string, metric: TrustMetric, ok: boolean, refId: string, occurredAt: Date) { return this.observe(orgId, metric, ok, refId, occurredAt).catch(() => undefined); }

  private async metrics(orgId: string, now: Date, windowDays?: number): Promise<MetricValue[]> {
    const from = new Date(now.getTime() - (windowDays ?? 90) * 86_400_000);
    const rows = await this.prisma.passportTrustObservation.findMany({ where: { orgId, occurredAt: { gte: from, lte: now } }, take: 20000 });
    const opted = await this.prisma.kvState.findUnique({ where: { key: `passport-care:trust-public:${orgId}` } });
    const publicList = Array.isArray((opted?.value as { metrics?: unknown } | null)?.metrics) ? ((opted!.value as { metrics: TrustMetric[] }).metrics) : [];
    return summarize(rows.map((r): Observation => ({ metric: r.metric as TrustMetric, ok: r.ok, occurredAt: r.occurredAt })), now, { windowDays, publicMetrics: publicList });
  }
  /** The provider's own view: every indicator with numerator, denominator and window. */
  providerView(orgId: string, now = new Date()) { return this.metrics(orgId, now); }
  /** Public: only the indicators the provider explicitly opted in AND that have enough data. Internal indicators never leave. */
  async publicView(orgId: string, now = new Date()) { return publicMetrics(await this.metrics(orgId, now)).map(({ metric, rate, numerator, denominator, windowFrom, windowTo }) => ({ metric, rate, numerator, denominator, windowFrom, windowTo })); }
  async optIn(orgId: string, actor: string, metricsList: string[]) {
    const bad = metricsList.filter((m) => !metricAllowed(m));
    if (bad.length) throw badRequest('METRIC_NOT_ALLOWED', 'Unknown metric', { metrics: bad });
    await this.prisma.kvState.upsert({ where: { key: `passport-care:trust-public:${orgId}` }, create: { key: `passport-care:trust-public:${orgId}`, value: { metrics: metricsList, by: actor, at: new Date().toISOString() } as never }, update: { value: { metrics: metricsList, by: actor, at: new Date().toISOString() } as never } });
    return { metrics: metricsList };
  }

  // ── reviews ──
  async submitReview(sub: string, b: { reservationId: string; rating: number; text?: string; kind: ReviewKind; publicConsent?: boolean }, now = new Date()) {
    if (!Number.isInteger(b.rating) || b.rating < 1 || b.rating > 5) throw badRequest('INVALID_RATING', 'rating must be 1 to 5');
    if (b.kind !== 'PRIVATE' && b.kind !== 'PUBLIC') throw badRequest('INVALID_KIND', 'kind must be PRIVATE or PUBLIC');
    if ((b.text ?? '').length > 2000) throw badRequest('TEXT_TOO_LONG', 'text is limited to 2000 characters');
    const res = await this.prisma.passportReservation.findUnique({ where: { id: b.reservationId } });
    if (!res) throw notFound('VISIT_NOT_FOUND', 'Visit not found');
    const existing = await this.prisma.passportReview.count({ where: { reservationId: b.reservationId } });
    const el = reviewEligibility({ visitStatus: res.status, visitPatientSub: res.patientSub, reviewerSub: sub, completedAt: res.completedAt, now, existingReviewOnVisit: existing > 0, kind: b.kind, explicitPublicConsent: b.publicConsent === true });
    if (!el.ok) throw (el.code === 'NOT_YOUR_VISIT' ? notFound('VISIT_NOT_FOUND', 'Visit not found') : el.code === 'DUPLICATE_REVIEW' ? conflict(el.code, 'This visit already has feedback') : badRequest(el.code, `Not eligible: ${el.code}`));
    const flags = b.text ? disclosureFlags(b.text) : [];
    // A public review with a possible disclosure never goes live without a person looking; the author is told which kind of detail it was.
    const created = await this.prisma.passportReview.create({ data: { orgId: res.orgId, reservationId: res.id, patientSub: sub, kind: b.kind, state: b.kind === 'PRIVATE' ? 'PRIVATE' : 'PENDING_MODERATION', rating: b.rating, text: b.text ?? null, flags: flags as never } });
    return { id: created.id, kind: created.kind, state: created.state, disclosureFlags: flags, note: flags.length ? 'Your text may contain personal or clinical detail. A moderator will review it before anything is shown; you can withdraw it at any time.' : null };
  }
  async withdraw(sub: string, id: string) {
    const r = await this.prisma.passportReview.findUnique({ where: { id } });
    if (!r || r.patientSub !== sub) throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    if (r.kind === 'PRIVATE') { await this.prisma.passportReview.delete({ where: { id } }); return { id, state: 'WITHDRAWN' }; } // private feedback is simply removed
    const mv = moveReview(r.state as ReviewState, 'WITHDRAWN', 'PUBLIC');
    if (!mv.ok) throw conflict(mv.code, 'Cannot withdraw in this state');
    await this.prisma.passportReview.update({ where: { id }, data: { state: 'WITHDRAWN', text: null } });
    return { id, state: 'WITHDRAWN' };
  }
  mine(sub: string) { return this.prisma.passportReview.findMany({ where: { patientSub: sub }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, reservationId: true, kind: true, state: true, rating: true, createdAt: true } }); }
  async publicReviews(orgId: string) {
    const rows = await this.prisma.passportReview.findMany({ where: { orgId, kind: 'PUBLIC', state: 'PUBLISHED' }, orderBy: { publishedAt: 'desc' }, take: 100 });
    return rows.map((r) => ({ id: r.id, rating: r.rating, text: r.text, providerResponse: r.providerResponse, verifiedVisit: true, publishedAt: r.publishedAt })); // never the patient, the visit or the service
  }
  async moderate(id: string, moderator: string, decision: 'PUBLISH' | 'REJECT', note?: string) {
    const r = await this.prisma.passportReview.findUnique({ where: { id } });
    if (!r) throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    const to: ReviewState = decision === 'PUBLISH' ? 'PUBLISHED' : 'REJECTED';
    const mv = moveReview(r.state as ReviewState, to, r.kind as ReviewKind);
    if (!mv.ok) throw conflict(mv.code, 'Cannot moderate in this state');
    return this.prisma.passportReview.update({ where: { id }, data: { state: to, moderatedBy: moderator, moderationNote: note ?? null, publishedAt: to === 'PUBLISHED' ? new Date() : null } });
  }
  async appeal(actorSub: string, id: string, note: string) {
    const r = await this.prisma.passportReview.findUnique({ where: { id } });
    if (!r || r.patientSub !== actorSub) throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    const mv = moveReview(r.state as ReviewState, 'APPEALED', r.kind as ReviewKind);
    if (!mv.ok) throw conflict(mv.code, 'Cannot appeal in this state');
    return this.prisma.passportReview.update({ where: { id }, data: { state: 'APPEALED', appealNote: note.slice(0, 1000) } });
  }
  async respond(orgId: string, id: string, text: string) {
    const r = await this.prisma.passportReview.findUnique({ where: { id } });
    if (!r || r.orgId !== orgId || r.kind !== 'PUBLIC' || r.state !== 'PUBLISHED') throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    const v = responseViolations(text);
    if (v.length) throw badRequest('UNSAFE_RESPONSE', 'A response must not identify the patient, mention clinical detail or confirm a visit', { violations: v });
    return this.prisma.passportReview.update({ where: { id }, data: { providerResponse: text } });
  }
}
