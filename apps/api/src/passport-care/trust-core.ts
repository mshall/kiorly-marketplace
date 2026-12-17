/**
 * Trust (PASSPORT_SCALE_01 s18). Operational indicators with timestamps and denominators, private by default, never a clinical-quality inference; public reviews only from
 * verified completed visits, with moderation, appeal and withdrawal. Pure rules.
 */
export const TRUST_METRICS = ['WAIT_ACCURACY', 'PROVIDER_CANCELLATION', 'TURNAROUND', 'RESPONSE', 'COMPLETENESS', 'CREDENTIALS', 'FRESHNESS', 'COMPLAINT_RESOLUTION', 'SLOT_RELIABILITY'] as const;
export type TrustMetric = (typeof TRUST_METRICS)[number];
/** For PROVIDER_CANCELLATION a "good" observation is a visit NOT cancelled by the provider; every metric reads "ok / total" so higher is better. */
export const MIN_DENOMINATOR = 10;
export const CLINICAL_INFERENCE = /(outcome|mortality|survival|complication|cure|diagnos|quality_?of_?care|clinical)/i;
export const metricAllowed = (m: string) => (TRUST_METRICS as readonly string[]).includes(m) && !CLINICAL_INFERENCE.test(m);

export type Observation = { metric: TrustMetric; ok: boolean; occurredAt: Date };
export type MetricValue = { metric: TrustMetric; numerator: number; denominator: number; rate: number | null; display: 'VALUE' | 'INSUFFICIENT_DATA'; windowFrom: string; windowTo: string; visibility: 'INTERNAL' | 'PUBLIC' };
/** Rate with its denominator and window. Below the minimum denominator the rate is NOT shown (a 1 of 1 is not 100 %). Visibility is INTERNAL unless the provider opted a metric in. */
export function summarize(obs: Observation[], now: Date, o: { windowDays?: number; publicMetrics?: TrustMetric[] } = {}): MetricValue[] {
  const to = now, from = new Date(now.getTime() - (o.windowDays ?? 90) * 86_400_000);
  return TRUST_METRICS.map((metric) => {
    const inWin = obs.filter((x) => x.metric === metric && x.occurredAt >= from && x.occurredAt <= to);
    const numerator = inWin.filter((x) => x.ok).length, denominator = inWin.length;
    const enough = denominator >= MIN_DENOMINATOR;
    return { metric, numerator, denominator, rate: enough ? Math.round((numerator / denominator) * 1000) / 10 : null, display: enough ? 'VALUE' : 'INSUFFICIENT_DATA', windowFrom: from.toISOString(), windowTo: to.toISOString(), visibility: o.publicMetrics?.includes(metric) && enough ? 'PUBLIC' : 'INTERNAL' } as MetricValue;
  });
}
export const publicMetrics = (m: MetricValue[]) => m.filter((x) => x.visibility === 'PUBLIC');

// ── reviews ──
export const REVIEW_WINDOW_DAYS = 30;
export type ReviewKind = 'PRIVATE' | 'PUBLIC';
export type ReviewState = 'PRIVATE' | 'PENDING_MODERATION' | 'PUBLISHED' | 'REJECTED' | 'WITHDRAWN' | 'APPEALED';
export type Eligibility = { ok: true } | { ok: false; code: 'NOT_YOUR_VISIT' | 'VISIT_NOT_COMPLETED' | 'VISIT_CANCELED' | 'REVIEW_WINDOW_CLOSED' | 'DUPLICATE_REVIEW' | 'PUBLIC_CONSENT_REQUIRED' };
export function reviewEligibility(o: { visitStatus: string; visitPatientSub: string; reviewerSub: string; completedAt: Date | null; now: Date; existingReviewOnVisit: boolean; kind: ReviewKind; explicitPublicConsent: boolean }): Eligibility {
  if (o.visitPatientSub !== o.reviewerSub) return { ok: false, code: 'NOT_YOUR_VISIT' };
  if (o.visitStatus === 'CANCELLED' || o.visitStatus === 'EXPIRED' || o.visitStatus === 'NO_SHOW') return { ok: false, code: 'VISIT_CANCELED' };
  if (o.visitStatus !== 'COMPLETED' || !o.completedAt) return { ok: false, code: 'VISIT_NOT_COMPLETED' };
  if (o.existingReviewOnVisit) return { ok: false, code: 'DUPLICATE_REVIEW' };
  if (o.kind === 'PUBLIC' && !o.explicitPublicConsent) return { ok: false, code: 'PUBLIC_CONSENT_REQUIRED' };
  if ((o.now.getTime() - o.completedAt.getTime()) / 86_400_000 > REVIEW_WINDOW_DAYS) return { ok: false, code: 'REVIEW_WINDOW_CLOSED' };
  return { ok: true };
}
const DISCLOSURE: [string, RegExp][] = [
  ['PHONE', /\+?\d[\d\s()-]{7,}\d/], ['EMAIL', /[^@\s]+@[^@\s]+\.[^@\s]+/], ['NATIONAL_ID', /\b\d{14}\b/],
  ['CLINICAL_DETAIL', /\b(diagnos(ed|is)|prescri(bed|ption)|biopsy|hiv|cancer|pregnan\w*|surgery|medication|lab result|scan result)\b/i],
  ['NAMED_PERSON', /\b(?:[Dd]r\.?|[Dd]octor|[Nn]urse)\s+[A-Z][a-z]+/],
];
/** Accidental disclosure screen: any hit holds the text for human moderation and tells the author; it is not a verdict on the review itself. */
export const disclosureFlags = (text: string): string[] => DISCLOSURE.filter(([, r]) => r.test(text)).map(([k]) => k);
/** Provider responses are safe-by-construction: no patient identity, no clinical detail, no confirmation that the author was a patient, a bounded length. */
export function responseViolations(text: string): string[] {
  const v = disclosureFlags(text).filter((f) => f !== 'NAMED_PERSON');
  if (text.length > 600) v.push('TOO_LONG');
  if (/\b(your (visit|appointment|treatment|surgery|test|scan)|when you came|as your (doctor|nurse))\b/i.test(text)) v.push('CONFIRMS_PATIENT_RELATIONSHIP');
  return v;
}
export type ReviewMove = { ok: true } | { ok: false; code: string };
const REVIEW_EDGES: Record<string, ReviewState[]> = {
  PENDING_MODERATION: ['PUBLISHED', 'REJECTED', 'WITHDRAWN'], PUBLISHED: ['WITHDRAWN', 'APPEALED'], REJECTED: ['APPEALED', 'WITHDRAWN'], APPEALED: ['PUBLISHED', 'REJECTED', 'WITHDRAWN'], WITHDRAWN: [], PRIVATE: [],
};
/** A PRIVATE feedback row has no way out: it is never published, not even retroactively and not by moderation. */
export function moveReview(from: ReviewState, to: ReviewState, kind: ReviewKind): ReviewMove {
  if (kind === 'PRIVATE') return { ok: false, code: 'PRIVATE_FEEDBACK_NEVER_PUBLISHED' };
  return REVIEW_EDGES[from]?.includes(to) ? { ok: true } : { ok: false, code: 'ILLEGAL_TRANSITION' };
}
