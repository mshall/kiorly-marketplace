import { ACTIONS, checkTransition, STATES } from '../passport-scale/passport-scale-public';
import {
  LiveGuard, MODES, MODE_TO_STATE, SHADOW_PREFIX, ShadowWorld, exerciseShadow, modeOf, modeTransition, modeTransitionTable, modeView, pauseMatrix, resolveMostRestrictive, rollbackPlan, type V2Scope,
} from './shadow-core';

const NOW = new Date('2026-12-18T10:00:00Z');
const R = { status: 'OK' as const, score: 95, evaluatedAt: new Date(NOW.getTime() - 1000) };
const sc = (id: string, scope: V2Scope['scope'], state: V2Scope['state'], shadow = false): V2Scope => ({ scopeId: id, scope, state, effectiveAt: new Date(0), shadowOverlay: shadow });

describe('s18 modes map onto the existing launch states', () => {
  it('all 8 modes, every mapped state is an existing launch state, reverse mapping is total', () => {
    expect(MODES).toHaveLength(8);
    for (const m of MODES) expect(STATES).toContain(MODE_TO_STATE[m]);
    for (const s of STATES) expect(MODES).toContain(modeOf(s, false));
    expect(modeOf('NOT_READY', true)).toBe('SHADOW'); expect(modeOf('NOT_READY', false)).toBe('DISABLED'); expect(modeOf('SCALE_READY', false)).toBe('PUBLIC'); expect(modeOf('LIMITED_PILOT', true)).toBe('CLOSED_BETA');
  });
  it('mode is separate from readiness: same state and overlay, any readiness, same mode', () => {
    const a = modeView('SOFT_LAUNCH', false, { score: 10, status: 'OK' }), b = modeView('SOFT_LAUNCH', false, { score: 99, status: 'OK' }), c = modeView('SOFT_LAUNCH', false, { score: null, status: 'NONE' });
    expect([a.mode, b.mode, c.mode]).toEqual(['SOFT_LAUNCH', 'SOFT_LAUNCH', 'SOFT_LAUNCH']); expect(a.readiness.score).toBe(10);
    expect(modeView('INTERNAL_TEST', true, { score: 1, status: 'OK' }).shadowOverlay).toBe(false); // overlay only exists on a closed state
  });
});

describe('s18 one authoritative transition table', () => {
  it('every mode pair equals launch-core checkTransition on the mapped states (no second rule set)', () => {
    for (const from of MODES) for (const to of MODES) {
      if (from === to) continue;
      const m = modeTransition(from, to, { readiness: R, now: NOW, shadowEnvAllowed: true, pausedFrom: 'PUBLIC_LAUNCH', pausedAt: new Date(NOW.getTime() - 60_000) });
      if (m.overlayOnly) continue;
      const kind = from === 'PAUSED' ? 'RESUME' : m.launch.to === 'PAUSED' ? 'TRANSITION' : 'ROLLBACK' === (m as never) ? 'ROLLBACK' : undefined;
      void kind;
      const direct = checkTransition({ from: m.launch.from, to: m.launch.to, kind: from === 'PAUSED' ? 'RESUME' : (['PAUSED'].includes(to) ? 'TRANSITION' : (MODES.indexOf(to) < MODES.indexOf(from) ? 'ROLLBACK' : 'TRANSITION')), readiness: R, now: NOW, pausedFrom: 'PUBLIC_LAUNCH', pausedAt: new Date(NOW.getTime() - 60_000) });
      expect(m.errors).toEqual(direct.errors); expect(m.needsTwoPerson).toBe(direct.needsTwoPerson);
    }
  });
  it('known edges: one stage at a time, floors, second person to open, none to step back; SHADOW is an overlay and needs isolated TEST', () => {
    const c = { readiness: R, now: NOW, shadowEnvAllowed: true };
    expect(modeTransition('DISABLED', 'SHADOW', c)).toMatchObject({ ok: true, overlayOnly: true, needsTwoPerson: false });
    expect(modeTransition('SHADOW', 'DISABLED', c).ok).toBe(true);
    expect(modeTransition('DISABLED', 'SHADOW', { ...c, shadowEnvAllowed: false })).toMatchObject({ ok: false, errors: ['SHADOW_ONLY_IN_ISOLATED_TEST'] });
    expect(modeTransition('SHADOW', 'INTERNAL', c)).toMatchObject({ ok: true, needsTwoPerson: false }); // below INVITE_ONLY: no second person
    expect(modeTransition('INTERNAL', 'INVITE_ONLY', c)).toMatchObject({ ok: true, needsTwoPerson: true });
    expect(modeTransition('INTERNAL', 'CLOSED_BETA', c).errors).toContain('ONE_STAGE_AT_A_TIME');
    expect(modeTransition('DISABLED', 'PUBLIC', c).ok).toBe(false);
    expect(modeTransition('SOFT_LAUNCH', 'INVITE_ONLY', c)).toMatchObject({ ok: true, needsTwoPerson: false });
    expect(modeTransition('PUBLIC', 'PAUSED', c).ok).toBe(true);
    expect(modeTransition('SHADOW', 'PAUSED', c).errors).toContain('PAUSE_ONLY_FROM_ACTIVE_STAGE');
    expect(modeTransition('INVITE_ONLY', 'SOFT_LAUNCH', { ...c, readiness: { ...R, score: 40 } }).errors).toEqual(expect.arrayContaining([expect.stringContaining('READINESS_BELOW_FLOOR')]));
  });
  it('requalification: resume needs a readiness run AFTER the pause and never above the pre-pause state', () => {
    const base = { now: NOW, shadowEnvAllowed: true, pausedFrom: 'SOFT_LAUNCH' as const, pausedAt: new Date(NOW.getTime() - 3_600_000) };
    expect(modeTransition('PAUSED', 'SOFT_LAUNCH', { ...base, readiness: R }).ok).toBe(true);
    expect(modeTransition('PAUSED', 'SOFT_LAUNCH', { ...base, readiness: { ...R, evaluatedAt: new Date(NOW.getTime() - 7_200_000) } }).errors).toContain('REQUALIFICATION_MUST_POST_DATE_THE_PAUSE');
    expect(modeTransition('PAUSED', 'PUBLIC', { ...base, readiness: R }).errors).toContain('RESUME_ABOVE_PRE_PAUSE_STATE:SOFT_LAUNCH');
    expect(modeTransition('PAUSED', 'INTERNAL', { ...base, readiness: null }).errors).toContain('REQUALIFICATION_REQUIRED_READINESS_NOT_OK');
  });
  it('the published table is generated: 56 ordered pairs', () => { expect(modeTransitionTable(NOW)).toHaveLength(56); });
  it('rollback is always allowed without a second person', () => {
    expect(rollbackPlan('PUBLIC', 'INVITE_ONLY', NOW)).toMatchObject({ thenRequalify: true });
  });
});

describe('s18 most restrictive scope wins across market, district, specialty, product, branch', () => {
  const ctx = { country: 'EG', city: 'cairo', area: 'nasr-city', specialty: 'dental', providerType: 'clinic', service: 'cleaning', branch: 'br1', product: 'clinic' };
  it('unmanaged when nothing applies; scopes that do not match the context are ignored', () => {
    expect(resolveMostRestrictive([], ctx, NOW).state).toBe('UNMANAGED');
    expect(resolveMostRestrictive([sc('x', { country: 'SA' }, 'PAUSED')], ctx, NOW).state).toBe('UNMANAGED');
    expect(resolveMostRestrictive([sc('x', { country: 'EG', branch: 'br2' }, 'PAUSED')], ctx, NOW).state).toBe('UNMANAGED');
  });
  it('a paused branch beats a public country; a closed district beats an open market (no narrower override)', () => {
    expect(resolveMostRestrictive([sc('m', { country: 'EG' }, 'PUBLIC_LAUNCH'), sc('b', { country: 'EG', branch: 'br1' }, 'PAUSED')], ctx, NOW)).toMatchObject({ state: 'PAUSED', decidedBy: ['b'] });
    expect(resolveMostRestrictive([sc('m', { country: 'EG' }, 'SOFT_LAUNCH'), sc('d', { country: 'EG', city: 'cairo', area: 'nasr-city' }, 'NOT_READY')], ctx, NOW).state).toBe('NOT_READY');
    expect(resolveMostRestrictive([sc('m', { country: 'EG' }, 'PUBLIC_LAUNCH'), sc('s', { country: 'EG', specialty: 'dental' }, 'INVITE_ONLY'), sc('p', { country: 'EG', product: 'clinic' }, 'SOFT_LAUNCH')], ctx, NOW)).toMatchObject({ state: 'INVITE_ONLY', mode: 'INVITE_ONLY' });
  });
  it('kill switch applies everywhere; future-dated scopes are not yet in force; SHADOW needs every winner to carry the overlay', () => {
    expect(resolveMostRestrictive([sc('k', { country: '*' }, 'PAUSED'), sc('m', { country: 'EG' }, 'PUBLIC_LAUNCH')], ctx, NOW).state).toBe('PAUSED');
    expect(resolveMostRestrictive([{ ...sc('f', { country: 'EG' }, 'PAUSED'), effectiveAt: new Date(NOW.getTime() + 1000) }], ctx, NOW).state).toBe('UNMANAGED');
    expect(resolveMostRestrictive([sc('a', { country: 'EG' }, 'NOT_READY', true)], ctx, NOW)).toMatchObject({ mode: 'SHADOW', shadowActive: true });
    expect(resolveMostRestrictive([sc('a', { country: 'EG' }, 'NOT_READY', true), sc('b', { country: 'EG', branch: 'br1' }, 'NOT_READY', false)], ctx, NOW)).toMatchObject({ mode: 'DISABLED', shadowActive: false });
  });
});

describe('s18 pause stops acquisition only', () => {
  it('discovery, widget, new marketplace booking and outreach closed; direct care, prior bookings, recovery, records, support, refunds stay open', () => {
    const m = pauseMatrix(); expect(m.map((x) => x.action).sort()).toEqual([...ACTIONS].sort());
    for (const x of m.filter((y) => y.kind === 'ACQUISITION')) expect(x.allowed).toBe(false);
    for (const x of m.filter((y) => y.kind === 'OBLIGATION')) expect(x.allowed).toBe(true);
    expect(m.filter((y) => y.kind === 'OBLIGATION').map((y) => y.action)).toEqual(expect.arrayContaining(['PROVIDER_DIRECT_OPERATION', 'EXISTING_BOOKING_SERVICE', 'RECORDS_ACCESS', 'SUPPORT', 'REFUND']));
  });
});

describe('s18 shadow isolation and zero live mutations', () => {
  const liveRows = { reservations: 12, ledger: 40, index: 5, outbox: 3, reviews: 9, metrics: { bookings: 100, revenue: 5_000_000 } };
  it('full exercise leaves live fixtures, metrics and the guard untouched; every id is shadow-prefixed; the sink is synthetic only', () => {
    const live = JSON.parse(JSON.stringify(liveRows)); const metrics = { gmv: 7_000_000 };
    const r = exerciseShadow({ seed: 11, providers: 60, load: 300, maxBookings: 200, liveBefore: liveRows, liveAfter: () => live, commercialBefore: metrics, commercialAfter: () => metrics });
    expect(r.proof).toMatchObject({ liveCalls: 0, liveFixtureUnchanged: true, externalDeliveries: 0, sinkOnlySynthetic: true, publicIndexDocs: 0, publicReviews: 0, commercialMetricsUnchanged: true, ledgerBalanced: true, ids: 'ALL_SHADOW_PREFIXED', zeroLiveMutations: true });
    expect(r.steps.discovery).toBeGreaterThan(0); expect(r.steps.rankedByPrice).toBe(true); expect(r.steps.filtered).toBe(true); expect(r.steps.refundNetZero).toBe(true);
    expect(r.world.sink.length).toBeGreaterThan(0); expect(r.world.counters.refunds).toBe(1);
  });
  it('bounded load: stops at the limit and counts what it refused', () => {
    const r = exerciseShadow({ seed: 3, providers: 80, load: 1000, maxBookings: 50, liveBefore: 1, liveAfter: () => 1, commercialBefore: 1, commercialAfter: () => 1 });
    expect(r.world.bookings.filter((b) => b.status === 'CONFIRMED').length).toBeLessThanOrEqual(50); expect(r.world.counters.rejectedOverLimit).toBeGreaterThan(0);
  });
  it('the proof FAILS if anything live is touched or live data changes (negative control)', () => {
    const g = new LiveGuard(); expect(() => g.writeReservation()).toThrow('SHADOW_LIVE_MUTATION_BLOCKED:writeReservation'); expect(g.calls).toBe(1);
    const changing = { n: 0 }; const r = exerciseShadow({ providers: 5, liveBefore: 0, liveAfter: () => ++changing.n, commercialBefore: 1, commercialAfter: () => 1 });
    expect(r.proof.liveFixtureUnchanged).toBe(false); expect(r.proof.zeroLiveMutations).toBe(false);
  });
  it('refuses a real recipient, a non-shadow provider, and compares only the same panel', () => {
    const w = new ShadowWorld(new LiveGuard(), { seed: 5, providers: 30 });
    expect(w.book('prov-live-1', 'x')).toEqual({ error: 'NOT_SHADOW' });
    expect(w.providers.every((p) => p.id.startsWith(SHADOW_PREFIX))).toBe(true);
    const lab = w.providers.filter((p) => p.concept === 'concept:cbc'); const panels = new Set(lab.map((p) => p.unitPanel));
    expect(w.compare('concept:cbc').comparable).toBe(panels.size <= 1);
    if (panels.size > 1) expect(w.compare('concept:cbc').rows).toEqual([]);
  });
  it('last capacity in shadow: only capacity-many bookings win; cancel frees; refund once', () => {
    const w = new ShadowWorld(new LiveGuard(), { seed: 9, providers: 3 }); const p = w.providers[0]; p.capacity = 1; p.reserved = 0;
    const a = w.book(p.id, 'a'); const b = w.book(p.id, 'b'); expect('error' in a).toBe(false); expect(b).toEqual({ error: 'SLOT_TAKEN' });
    if ('error' in a) return; w.pay(a.id); w.pay(a.id); w.cancel(a.id); w.refund(a.id); w.refund(a.id);
    expect(w.ledgerNetByBooking()[a.id]).toBe(0); expect(w.counters.refunds).toBe(1); expect('error' in w.book(p.id, 'c')).toBe(false);
  });
});
