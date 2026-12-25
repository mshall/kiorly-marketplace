import { Injectable } from '@nestjs/common';
import { badRequest } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { ReviewsPublicOrgFeedbackAnswer, ReviewsPublicOrgFeedbackInput, ReviewsPublicPort, ReviewsPublicSummaryAnswer, ReviewsPublicSummaryInput } from '@kiorly/platform/common/ports/reviews-public.port';
/** The seven product types of the contract enum (HOSPITAL and TRAVEL_AGENCY feedback is not part of reviews.public-summary.v1). */
const CONTRACT_PROVIDER_TYPES = ['CLINIC_DOCTOR', 'NURSE', 'PHYSIO', 'PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL'];

export const REVIEWS_PUBLIC_LIMIT = { providerIds: 50, recent: 20, orgFeedback: 100 } as const;
/** Comment states whose text may be shown publicly: no comment, published, or masked (personal data already stripped before storing). */
const RECENT_TEXT_STATES = ['NONE', 'PUBLISHED', 'MASKED'];
const ORG_SOURCES = ['KIORLY_BOOKING', 'KIORLY_ORDER', 'PRODUCT_INVITATION'];
const bad = (m: string) => badRequest('REVIEWS_INVALID_REQUEST', m);

/**
 * The MARKETPLACE side of SVC.reviewsPublic (contract `reviews.public-summary.v1`, @kiorly/contracts 2.2.0; provider handle-reads wave 2). The marketplace owns the patient feedback (Review)
 * rows; the provider practitioner profile and dental site read the PUBLIC summary through these two read methods over the signed port instead of through the table. Reads only; the input is
 * validated; the answer carries what the public profile already shows (rating, moderated comment, public author label, clinic reply) and never the reviewer account, booking, appointment,
 * moderation flags, report count or organisation reference. An owner error reaches the caller as a typed error (fail closed).
 */
@Injectable()
export class ReviewsPublicHandle implements ReviewsPublicPort {
  constructor(private readonly prisma: PrismaService) {}

  async publicSummary(input: ReviewsPublicSummaryInput): Promise<ReviewsPublicSummaryAnswer> {
    const i = input ?? ({} as ReviewsPublicSummaryInput);
    if (!Array.isArray(i.providerIds) || i.providerIds.length < 1 || i.providerIds.length > REVIEWS_PUBLIC_LIMIT.providerIds || i.providerIds.some((p) => typeof p !== 'string' || p.length < 1 || p.length > 64)) throw bad('Malformed providerIds');
    if (i.excludeSub !== undefined && (typeof i.excludeSub !== 'string' || i.excludeSub.length < 1 || i.excludeSub.length > 128)) throw bad('Malformed excludeSub');
    if (i.recentLimit !== undefined && (!Number.isInteger(i.recentLimit) || i.recentLimit < 0 || i.recentLimit > REVIEWS_PUBLIC_LIMIT.recent)) throw bad('Malformed recentLimit');
    const recentLimit = i.recentLimit ?? REVIEWS_PUBLIC_LIMIT.recent;
    const providerIds = [...new Set(i.providerIds)];
    // Counts only reviews that count in the public rating: not HIDDEN, countsInRating; a reviewer's own account never rates itself.
    const counted = { providerId: { in: providerIds }, status: { not: 'HIDDEN' }, countsInRating: true, ...(i.excludeSub ? { sub: { not: i.excludeSub } } : {}) };
    const [groups, rows] = await Promise.all([
      this.prisma.review.groupBy({ by: ['providerId'], where: counted, _count: { _all: true }, _sum: { rating: true } }),
      recentLimit === 0 ? Promise.resolve([]) : this.prisma.review.findMany({ where: { ...counted, status: 'VISIBLE', text: { not: null }, commentState: { in: RECENT_TEXT_STATES } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: recentLimit, select: { providerId: true, rating: true, text: true, authorLabel: true, createdAt: true, clinicReply: true } }),
    ]);
    const items = groups.filter((g) => g._count._all > 0 && (g._sum.rating ?? 0) > 0).map((g) => { const count = g._count._all; const ratingSum = g._sum.rating ?? 0; return { providerId: g.providerId, count, ratingSum, average: Math.round((ratingSum / count) * 10) / 10 }; }).sort((a, b) => a.providerId.localeCompare(b.providerId));
    const recent = rows.filter((r) => !!r.text).map((r) => ({ providerId: r.providerId, rating: r.rating, text: r.text as string, authorLabel: r.authorLabel ?? null, createdAt: r.createdAt.toISOString(), reply: r.clinicReply ?? null }));
    return { items, recent, asOf: new Date().toISOString() };
  }

  async orgFeedback(input: ReviewsPublicOrgFeedbackInput): Promise<ReviewsPublicOrgFeedbackAnswer> {
    const i = input ?? ({} as ReviewsPublicOrgFeedbackInput);
    if (typeof i.providerType !== 'string' || !CONTRACT_PROVIDER_TYPES.includes(i.providerType)) throw bad('Unknown providerType');
    if (typeof i.orgRef !== 'string' || i.orgRef.length < 1 || i.orgRef.length > 128) throw bad('Malformed orgRef');
    if (i.limit !== undefined && (!Number.isInteger(i.limit) || i.limit < 1 || i.limit > REVIEWS_PUBLIC_LIMIT.orgFeedback)) throw bad('Malformed limit');
    const rows = await this.prisma.review.findMany({ where: { providerType: i.providerType, orgRef: i.orgRef, status: 'VISIBLE', source: { in: ORG_SOURCES } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: i.limit ?? REVIEWS_PUBLIC_LIMIT.orgFeedback, select: { id: true, rating: true, text: true, commentState: true, authorLabel: true, createdAt: true } });
    return { items: rows.map((r) => ({ feedbackId: r.id, rating: r.rating, text: r.commentState === 'PUBLISHED' ? r.text : null, authorLabel: r.authorLabel ?? null, createdAt: r.createdAt.toISOString() })), asOf: new Date().toISOString() };
  }
}
