import { advisoryStageFor, computeReadiness, METRIC_DEFS, METRIC_IDS, previewScenario, WEIGHT_SUM, type EvidenceSet, type MetricId } from './readiness-core';

const NOW = new Date('2026-12-17T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
// Values chosen so each normalized figure is easy to calculate by hand.
// SUPPLY 5 per district (target 5) -> 1.0 -> 20 ; AVAILABILITY (0.9-0.2)/(0.9-0.2) wait: value 0.55 -> 0.5 -> 10 ; COVERAGE 0.5 -> (0.5-0.2)/0.6=0.5 -> 7.5 ; COMPLETENESS 0.675 -> (0.675-0.4)/0.55=0.5 -> 5
// DEMAND 10 -> 0.5 -> 5 ; RELIABILITY 0.89 -> 0.5 -> 5 ; SUPPORT 0.825 -> 0.5 -> 2.5 ; PAYMENT 0.95 -> 0.5 -> 2.5 ; COMPLAINTS 0.775 -> 0.5 -> 2.5
const full = (): EvidenceSet => ({
  SUPPLY_DENSITY: { value: 5, sample: 40, observedAt: day(1) }, AVAILABILITY: { value: 0.55, sample: 40, observedAt: day(1) }, GEOGRAPHIC_COVERAGE: { value: 0.5, sample: 12, observedAt: day(1) },
  COMPLETENESS_PRICING: { value: 0.675, sample: 40, observedAt: day(1) }, AUTHORIZED_DEMAND: { value: 10, sample: 300, observedAt: day(1) }, BOOKING_RELIABILITY: { value: 0.89, sample: 100, observedAt: day(1) },
  SUPPORT: { value: 0.825, sample: 50, observedAt: day(1) }, PAYMENT_REFUND: { value: 0.95, sample: 20, observedAt: day(1) }, COMPLAINT_HANDLING: { value: 0.775, sample: 20, observedAt: day(1) },
});

describe('market readiness index (s23)', () => {
  it('weights are exactly 20/20/15/10/10/10/5/5/5 and sum to 100; every metric documents owner, version, sample, lookback, freshness, normalization', () => {
    expect(METRIC_DEFS.map((d) => d.weight)).toEqual([20, 20, 15, 10, 10, 10, 5, 5, 5]);
    expect(WEIGHT_SUM).toBe(100); expect(METRIC_DEFS.map((d) => d.id)).toEqual([...METRIC_IDS]);
    for (const d of METRIC_DEFS) expect([d.owner, d.version, d.minSample, d.lookbackDays, d.freshnessDays, d.normalization.method]).not.toContain(undefined);
  });
  it('computes the index by hand: 20 + 10 + 7.5 + 5 + 5 + 5 + 2.5 + 2.5 + 2.5 = 60', () => {
    const r = computeReadiness(full(), NOW);
    expect(r.status).toBe('OK'); expect(r.score).toBe(60); expect(r.automaticLaunch).toBe(false);
    expect(r.advisoryStage).toBe('LIMITED_PILOT');
    expect(r.metrics.find((m) => m.id === 'SUPPLY_DENSITY')).toMatchObject({ normalized: 1, points: 20 });
  });
  it.each([['missing', (e: EvidenceSet, id: MetricId) => { delete e[id]; }, 'no evidence'], ['small sample', (e: EvidenceSet, id: MetricId) => { e[id]!.sample = 1; }, 'below the minimum'], ['stale', (e: EvidenceSet, id: MetricId) => { e[id]!.observedAt = day(400); }, 'old']])('%s required evidence gives INSUFFICIENT_DATA with a reason and no score', (_n, mutate, text) => {
    const e = full(); mutate(e, 'BOOKING_RELIABILITY');
    const r = computeReadiness(e, NOW);
    expect(r.status).toBe('INSUFFICIENT_DATA'); expect(r.score).toBeNull(); expect(r.advisoryStage).toBeNull();
    expect(r.reasons.join(' ')).toContain(text);
    expect(r.nextFixes[0].metric).toBe('BOOKING_RELIABILITY');
  });
  it('nothing recorded at all is INSUFFICIENT_DATA with nine reasons', () => {
    const r = computeReadiness({}, NOW); expect(r.status).toBe('INSUFFICIENT_DATA'); expect(r.reasons).toHaveLength(9);
  });
  it('next fixes are sorted by what they would add: raising availability from 0.55 to target adds 10 points', () => {
    const r = computeReadiness(full(), NOW);
    expect(r.nextFixes[0]).toMatchObject({ metric: 'AVAILABILITY', maxGainPoints: 10 });
    expect(r.nextFixes.map((f) => f.maxGainPoints)).toEqual([...r.nextFixes.map((f) => f.maxGainPoints)].sort((a, b) => b - a));
  });
  it('scenario preview shows the delta and changes nothing: availability to 0.9 adds 10 points to 70', () => {
    const e = full(); const before = JSON.stringify(e);
    const p = previewScenario(e, { AVAILABILITY: { value: 0.9 } }, NOW);
    expect(p).toMatchObject({ mode: 'PREVIEW_ONLY', persisted: false, stateChanged: false, deltaPoints: 10 });
    expect(p.scenario.score).toBe(70); expect(JSON.stringify(e)).toBe(before);
  });
  it('a scenario can fill missing evidence to show what would be needed, but the current result stays INSUFFICIENT_DATA', () => {
    const e = full(); delete e.SUPPORT;
    const p = previewScenario(e, { SUPPORT: { value: 0.95 } }, NOW);
    expect(p.current.status).toBe('INSUFFICIENT_DATA'); expect(p.scenario.status).toBe('OK'); expect(p.deltaPoints).toBeNull();
  });
  it('advisory stage floors', () => { expect(advisoryStageFor(49)).toBe('INTERNAL_TEST'); expect(advisoryStageFor(70)).toBe('SOFT_LAUNCH'); expect(advisoryStageFor(95)).toBe('SCALE_READY'); });
});
