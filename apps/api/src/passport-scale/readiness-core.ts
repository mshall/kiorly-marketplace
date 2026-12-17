/**
 * PASSPORT_SCALE_01 s23: the market readiness index. PURE.
 * Weights 20 / 20 / 15 / 10 / 10 / 10 / 5 / 5 / 5 (sum 100). Each metric documents its normalization, minimum sample, lookback, freshness, owner and version.
 * Missing, too small or stale required evidence makes the whole index INSUFFICIENT_DATA (no partial score is presented as the index). The index never launches anything:
 * it is advice shown next to a human decision, and a scenario preview changes nothing.
 */
export const METRIC_IDS = ['SUPPLY_DENSITY', 'AVAILABILITY', 'GEOGRAPHIC_COVERAGE', 'COMPLETENESS_PRICING', 'AUTHORIZED_DEMAND', 'BOOKING_RELIABILITY', 'SUPPORT', 'PAYMENT_REFUND', 'COMPLAINT_HANDLING'] as const;
export type MetricId = (typeof METRIC_IDS)[number];
export const READINESS_INDEX_VERSION = 'readiness-index/1';

export interface MetricDef {
  id: MetricId; weight: number; label: string; unit: string;
  /** normalized = clamp((value - floor) / (target - floor), 0, 1); `lowerIsBetter` flips it. */
  normalization: { floor: number; target: number; lowerIsBetter?: boolean; method: 'LINEAR_CLAMPED' };
  minSample: number; lookbackDays: number; freshnessDays: number; owner: string; version: string; fix: string;
}
export const METRIC_DEFS: readonly MetricDef[] = [
  { id: 'SUPPLY_DENSITY', weight: 20, label: 'Qualified supply density', unit: 'verified bookable providers per district in scope (no population data exists, so density is per district)', normalization: { floor: 0, target: 5, method: 'LINEAR_CLAMPED' }, minSample: 5, lookbackDays: 30, freshnessDays: 14, owner: 'supply-ops', version: '1', fix: 'Recruit and verify more bookable providers in the scope' },
  { id: 'AVAILABILITY', weight: 20, label: 'Availability', unit: 'share of bookable providers with a confirmed slot in 7 days', normalization: { floor: 0.2, target: 0.9, method: 'LINEAR_CLAMPED' }, minSample: 5, lookbackDays: 14, freshnessDays: 3, owner: 'supply-ops', version: '1', fix: 'Ask providers to confirm calendars and open slots' },
  { id: 'GEOGRAPHIC_COVERAGE', weight: 15, label: 'Geographic coverage', unit: 'share of districts with at least one bookable provider', normalization: { floor: 0.2, target: 0.8, method: 'LINEAR_CLAMPED' }, minSample: 3, lookbackDays: 30, freshnessDays: 14, owner: 'supply-ops', version: '1', fix: 'Recruit in districts with zero bookable supply' },
  { id: 'COMPLETENESS_PRICING', weight: 10, label: 'Completeness and pricing', unit: 'share of listings with complete profile and a published price', normalization: { floor: 0.4, target: 0.95, method: 'LINEAR_CLAMPED' }, minSample: 5, lookbackDays: 30, freshnessDays: 14, owner: 'provider-success', version: '1', fix: 'Help providers complete profiles and publish price ranges' },
  { id: 'AUTHORIZED_DEMAND', weight: 10, label: 'Authorized demand', unit: 'voluntary waitlist interest per bookable provider', normalization: { floor: 0, target: 20, method: 'LINEAR_CLAMPED' }, minSample: 30, lookbackDays: 60, freshnessDays: 14, owner: 'growth', version: '1', fix: 'Grow voluntary waitlist interest through permitted channels' },
  { id: 'BOOKING_RELIABILITY', weight: 10, label: 'Booking reliability', unit: 'share of confirmed bookings honoured', normalization: { floor: 0.8, target: 0.98, method: 'LINEAR_CLAMPED' }, minSample: 30, lookbackDays: 60, freshnessDays: 7, owner: 'marketplace-ops', version: '1', fix: 'Reduce provider cancellations and no-shows' },
  { id: 'SUPPORT', weight: 5, label: 'Support', unit: 'share of tickets first-answered within target', normalization: { floor: 0.7, target: 0.95, method: 'LINEAR_CLAMPED' }, minSample: 20, lookbackDays: 30, freshnessDays: 14, owner: 'support', version: '1', fix: 'Staff the local support queue and clear the backlog' },
  { id: 'PAYMENT_REFUND', weight: 5, label: 'Payment and refund readiness', unit: 'share of test refunds settled correctly', normalization: { floor: 0.9, target: 1, method: 'LINEAR_CLAMPED' }, minSample: 10, lookbackDays: 60, freshnessDays: 14, owner: 'pay-infra', version: '1', fix: 'Fix refund reconciliation failures before opening' },
  { id: 'COMPLAINT_HANDLING', weight: 5, label: 'Complaint handling', unit: 'share of complaints resolved within target', normalization: { floor: 0.6, target: 0.95, method: 'LINEAR_CLAMPED' }, minSample: 10, lookbackDays: 60, freshnessDays: 14, owner: 'trust-safety', version: '1', fix: 'Resolve open complaints inside the target time' },
];
export const WEIGHT_SUM = METRIC_DEFS.reduce((s, m) => s + m.weight, 0);

export interface Evidence { value: number; sample: number; observedAt: Date; source?: string; synthetic?: boolean }
export type EvidenceSet = Partial<Record<MetricId, Evidence>>;
export type MetricStatus = 'OK' | 'MISSING' | 'INSUFFICIENT_SAMPLE' | 'STALE';
export interface MetricResult { id: MetricId; label: string; weight: number; status: MetricStatus; value: number | null; sample: number | null; normalized: number | null; points: number | null; owner: string; version: string; reason: string | null }
export interface NextFix { metric: MetricId; fix: string; owner: string; maxGainPoints: number; because: string }
export interface ReadinessResult {
  version: string; status: 'OK' | 'INSUFFICIENT_DATA'; score: number | null; metrics: MetricResult[]; reasons: string[]; nextFixes: NextFix[];
  advisoryStage: StageFloorName | null; automaticLaunch: false;
}

export const STAGE_FLOORS = { INTERNAL_TEST: 0, INVITE_ONLY: 50, LIMITED_PILOT: 60, SOFT_LAUNCH: 70, PUBLIC_LAUNCH: 80, SCALE_READY: 90 } as const;
export type StageFloorName = keyof typeof STAGE_FLOORS;

export function normalize(def: MetricDef, value: number): number {
  const { floor, target, lowerIsBetter } = def.normalization;
  const raw = (value - floor) / (target - floor);
  const n = Math.min(1, Math.max(0, raw));
  return lowerIsBetter ? 1 - n : n;
}

export function computeReadiness(evidence: EvidenceSet, now: Date): ReadinessResult {
  const metrics: MetricResult[] = METRIC_DEFS.map((d) => {
    const e = evidence[d.id];
    const base = { id: d.id, label: d.label, weight: d.weight, owner: d.owner, version: d.version };
    if (!e || !Number.isFinite(e.value)) return { ...base, status: 'MISSING' as const, value: null, sample: null, normalized: null, points: null, reason: `${d.label}: no evidence recorded (owner ${d.owner})` };
    const ageDays = (now.getTime() - e.observedAt.getTime()) / 86_400_000;
    if (e.sample < d.minSample) return { ...base, status: 'INSUFFICIENT_SAMPLE' as const, value: e.value, sample: e.sample, normalized: null, points: null, reason: `${d.label}: sample ${e.sample} is below the minimum ${d.minSample}` };
    if (ageDays > d.freshnessDays) return { ...base, status: 'STALE' as const, value: e.value, sample: e.sample, normalized: null, points: null, reason: `${d.label}: evidence is ${Math.floor(ageDays)} days old, freshness limit ${d.freshnessDays}` };
    if (ageDays > d.lookbackDays) return { ...base, status: 'STALE' as const, value: e.value, sample: e.sample, normalized: null, points: null, reason: `${d.label}: outside the ${d.lookbackDays} day lookback` };
    const normalized = normalize(d, e.value);
    return { ...base, status: 'OK' as const, value: e.value, sample: e.sample, normalized, points: Math.round(d.weight * normalized * 100) / 100, reason: null };
  });
  const bad = metrics.filter((m) => m.status !== 'OK');
  const reasons = bad.map((m) => m.reason!);
  const defOf = (id: MetricId) => METRIC_DEFS.find((d) => d.id === id)!;
  const nextFixes: NextFix[] = [
    ...bad.map((m) => ({ metric: m.id, fix: m.status === 'MISSING' ? `Record evidence for ${m.label}` : m.status === 'STALE' ? `Refresh evidence for ${m.label}` : `Collect a larger sample for ${m.label}`, owner: m.owner, maxGainPoints: m.weight, because: m.reason! })),
    ...metrics.filter((m) => m.status === 'OK' && (m.normalized ?? 1) < 1).map((m) => ({ metric: m.id, fix: defOf(m.id).fix, owner: m.owner, maxGainPoints: Math.round(m.weight * (1 - m.normalized!) * 100) / 100, because: `${m.label} is at ${Math.round(m.normalized! * 100)}% of its target` })),
  ].sort((a, b) => b.maxGainPoints - a.maxGainPoints);
  if (bad.length) return { version: READINESS_INDEX_VERSION, status: 'INSUFFICIENT_DATA', score: null, metrics, reasons, nextFixes, advisoryStage: null, automaticLaunch: false };
  const score = Math.round(metrics.reduce((s, m) => s + m.points!, 0) * 100) / 100;
  return { version: READINESS_INDEX_VERSION, status: 'OK', score, metrics, reasons: [], nextFixes, advisoryStage: advisoryStageFor(score), automaticLaunch: false };
}

export function advisoryStageFor(score: number): StageFloorName | null {
  let best: StageFloorName | null = null;
  for (const [name, floor] of Object.entries(STAGE_FLOORS) as [StageFloorName, number][]) if (score >= floor) best = name;
  return best;
}

/** What if: apply hypothetical values on top of the evidence. Nothing is stored, no state moves. */
export function previewScenario(evidence: EvidenceSet, overrides: Partial<Record<MetricId, { value: number; sample?: number }>>, now: Date) {
  const hypothetical: EvidenceSet = { ...evidence };
  for (const [id, o] of Object.entries(overrides) as [MetricId, { value: number; sample?: number }][]) {
    const def = METRIC_DEFS.find((d) => d.id === id);
    if (!def) continue;
    hypothetical[id] = { value: o.value, sample: o.sample ?? Math.max(def.minSample, evidence[id]?.sample ?? 0), observedAt: now, source: 'SCENARIO_PREVIEW', synthetic: true };
  }
  const current = computeReadiness(evidence, now); const scenario = computeReadiness(hypothetical, now);
  return { mode: 'PREVIEW_ONLY' as const, persisted: false as const, stateChanged: false as const, current, scenario, deltaPoints: current.score !== null && scenario.score !== null ? Math.round((scenario.score - current.score) * 100) / 100 : null };
}
