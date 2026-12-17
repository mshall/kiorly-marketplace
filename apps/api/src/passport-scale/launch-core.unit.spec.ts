import { checkTransition, decide, narrows, OBLIGATIONS, resolveState, scopeApplies, scopeKey, stateAt, truthTable, ACTIONS, AUDIENCES, STATES, type LaunchState, type Scope, type ScopedState } from './launch-core';

const NOW = new Date('2026-12-17T12:00:00Z'); const PAST = new Date('2026-12-01T00:00:00Z'); const FUTURE = new Date('2026-12-30T00:00:00Z');
const S = (id: string, scope: Scope, state: LaunchState, effectiveAt = PAST): ScopedState => ({ scopeId: id, scope, state, effectiveAt });
const ctx: Scope = { country: 'EG', governorate: 'cairo', city: 'cairo', area: 'maadi', specialty: 'dental', providerType: 'DOCTOR', service: 'CONSULTATION' };

describe('launch gate resolution (s23)', () => {
  it('no scope applies: UNMANAGED keeps today behaviour', () => {
    const r = resolveState([S('x', { country: 'SA' }, 'NOT_READY')], ctx, NOW);
    expect(r).toMatchObject({ managed: false, state: 'UNMANAGED' });
    expect(decide(r, 'NEW_MARKETPLACE_BOOKING', 'PUBLIC').allowed).toBe(true);
  });
  it('one synthetic district is piloted inside a closed country: the narrower scope overrides the broader one', () => {
    const scopes = [S('country', { country: 'EG' }, 'NOT_READY'), S('district', { country: 'EG', city: 'cairo', area: 'maadi' }, 'LIMITED_PILOT')];
    expect(resolveState(scopes, ctx, NOW)).toMatchObject({ state: 'LIMITED_PILOT', decidedBy: ['district'], overridden: ['country'] });
    expect(resolveState(scopes, { ...ctx, area: 'nasr-city' }, NOW).state).toBe('NOT_READY');
  });
  it('most restrictive wins between scopes that are not nested (area vs specialty)', () => {
    const scopes = [S('area', { country: 'EG', area: 'maadi' }, 'PUBLIC_LAUNCH'), S('spec', { country: 'EG', specialty: 'dental' }, 'INVITE_ONLY')];
    expect(resolveState(scopes, ctx, NOW)).toMatchObject({ state: 'INVITE_ONLY', decidedBy: ['spec'] });
  });
  it('PAUSED always wins, even over a narrower scope, and the kill switch (country "*") pauses everything', () => {
    const paused = [S('country', { country: 'EG' }, 'PAUSED'), S('district', { country: 'EG', area: 'maadi' }, 'PUBLIC_LAUNCH')];
    expect(resolveState(paused, ctx, NOW).state).toBe('PAUSED');
    const kill = [S('kill', { country: '*' }, 'PAUSED'), S('district', { country: 'EG', area: 'maadi' }, 'SCALE_READY')];
    expect(resolveState(kill, ctx, NOW)).toMatchObject({ state: 'PAUSED', decidedBy: ['kill'] });
    expect(resolveState(kill, { country: 'SA' }, NOW).state).toBe('PAUSED');
  });
  it('effective time: a state that starts in the future does not apply yet', () => {
    expect(resolveState([S('a', { country: 'EG' }, 'PUBLIC_LAUNCH', FUTURE)], ctx, NOW).managed).toBe(false);
    expect(stateAt([{ toState: 'INTERNAL_TEST', effectiveAt: PAST, seq: 1 }, { toState: 'INVITE_ONLY', effectiveAt: FUTURE, seq: 2 }], NOW)?.state).toBe('INTERNAL_TEST');
    expect(stateAt([{ toState: 'INTERNAL_TEST', effectiveAt: PAST, seq: 1 }, { toState: 'INVITE_ONLY', effectiveAt: FUTURE, seq: 2 }], new Date('2027-01-01'))?.state).toBe('INVITE_ONLY');
  });
  it('scope matching and nesting helpers', () => {
    expect(scopeApplies({ country: 'EG', city: 'cairo' }, ctx)).toBe(true); expect(scopeApplies({ country: 'EG', city: 'giza' }, ctx)).toBe(false);
    expect(narrows({ country: 'EG', city: 'cairo' }, { country: 'EG' })).toBe(true); expect(narrows({ country: 'EG' }, { country: 'EG', city: 'cairo' })).toBe(false);
    expect(narrows({ country: 'EG', city: 'giza' }, { country: 'EG', city: 'cairo' })).toBe(false);
    expect(scopeKey({ country: 'eg', city: ' Cairo ' })).toBe(scopeKey({ country: 'EG', city: 'cairo' }));
  });
});

describe('truth table: launch state x action x audience', () => {
  const allowed = (state: LaunchState, action: (typeof ACTIONS)[number], audience: (typeof AUDIENCES)[number]) => truthTable().find((r) => r.state === state && r.action === action && r.audience === audience)!.allowed;
  it('obligations stay open in every state including PAUSED', () => {
    for (const st of STATES) for (const a of OBLIGATIONS) for (const au of AUDIENCES) expect(allowed(st, a, au)).toBe(true);
    expect([...OBLIGATIONS].sort()).toEqual(['APPOINTMENT_RECOVERY', 'EXISTING_BOOKING_SERVICE', 'PROVIDER_DIRECT_OPERATION', 'RECORDS_ACCESS', 'REFUND', 'SUPPORT']);
  });
  it('NOT_READY and PAUSED close discovery, widgets and new marketplace bookings for everyone', () => {
    for (const st of ['NOT_READY', 'PAUSED'] as const) for (const a of ['LISTING_DISCOVERY', 'WIDGET_DISPLAY', 'NEW_MARKETPLACE_BOOKING'] as const) for (const au of AUDIENCES) expect(allowed(st, a, au)).toBe(false);
  });
  it('audience widens stage by stage', () => {
    expect(['INTERNAL', 'INVITED', 'PILOT', 'PUBLIC'].map((au) => allowed('INTERNAL_TEST', 'LISTING_DISCOVERY', au as never))).toEqual([true, false, false, false]);
    expect(['INTERNAL', 'INVITED', 'PILOT', 'PUBLIC'].map((au) => allowed('INVITE_ONLY', 'LISTING_DISCOVERY', au as never))).toEqual([true, true, false, false]);
    expect(['INTERNAL', 'INVITED', 'PILOT', 'PUBLIC'].map((au) => allowed('LIMITED_PILOT', 'NEW_MARKETPLACE_BOOKING', au as never))).toEqual([true, true, true, false]);
    for (const st of ['SOFT_LAUNCH', 'PUBLIC_LAUNCH', 'SCALE_READY'] as const) expect(allowed(st, 'NEW_MARKETPLACE_BOOKING', 'PUBLIC')).toBe(true);
    expect(decide({ managed: true, state: 'SOFT_LAUNCH', decidedBy: [], considered: [], overridden: [] }, 'NEW_MARKETPLACE_BOOKING', 'PUBLIC').capped).toBe(true);
  });
  it('waitlist signup stays open while paused but outreach does not', () => {
    expect(allowed('PAUSED', 'WAITLIST_SIGNUP', 'PUBLIC')).toBe(true); expect(allowed('PAUSED', 'WAITLIST_OUTREACH', 'PUBLIC')).toBe(false); expect(allowed('NOT_READY', 'WAITLIST_OUTREACH', 'PUBLIC')).toBe(false);
  });
});

describe('transition rules (s23)', () => {
  const ok = { status: 'OK' as const, score: 75, evaluatedAt: new Date('2026-12-16T00:00:00Z') };
  const t = (from: LaunchState, to: LaunchState, extra: Partial<Parameters<typeof checkTransition>[0]> = {}) => checkTransition({ from, to, kind: 'TRANSITION', now: NOW, ...extra });
  it('one stage at a time; INTERNAL_TEST needs no readiness and no second person; INVITE_ONLY needs both', () => {
    expect(t('NOT_READY', 'INTERNAL_TEST')).toMatchObject({ ok: true, needsTwoPerson: false });
    expect(t('NOT_READY', 'INVITE_ONLY')).toMatchObject({ ok: false, errors: expect.arrayContaining(['ONE_STAGE_AT_A_TIME']) });
    expect(t('INTERNAL_TEST', 'INVITE_ONLY')).toMatchObject({ ok: false, errors: ['READINESS_RUN_REQUIRED'], needsTwoPerson: true });
    expect(t('INTERNAL_TEST', 'INVITE_ONLY', { readiness: ok })).toMatchObject({ ok: true, needsTwoPerson: true, requires: ['READINESS_RUN', 'SECOND_REVIEWER'] });
  });
  it('INSUFFICIENT_DATA, a stale run or a score under the floor all block a step up', () => {
    expect(t('INTERNAL_TEST', 'INVITE_ONLY', { readiness: { status: 'INSUFFICIENT_DATA', score: null, evaluatedAt: NOW } }).errors).toEqual(['READINESS_INSUFFICIENT_DATA']);
    expect(t('INTERNAL_TEST', 'INVITE_ONLY', { readiness: { ...ok, evaluatedAt: new Date('2026-12-01T00:00:00Z') } }).errors).toEqual(['READINESS_RUN_OLDER_THAN_7_DAYS']);
    expect(t('INVITE_ONLY', 'LIMITED_PILOT', { readiness: { ...ok, score: 55 } }).errors).toEqual(['READINESS_BELOW_FLOOR:60']);
    expect(t('SOFT_LAUNCH', 'PUBLIC_LAUNCH', { readiness: { ...ok, score: 79.99 } }).errors).toEqual(['READINESS_BELOW_FLOOR:80']);
  });
  it('pause is allowed from any active stage, one person, and not from NOT_READY', () => {
    for (const s of ['INTERNAL_TEST', 'INVITE_ONLY', 'LIMITED_PILOT', 'SOFT_LAUNCH', 'PUBLIC_LAUNCH', 'SCALE_READY'] as const) expect(t(s, 'PAUSED')).toMatchObject({ ok: true, needsTwoPerson: false });
    expect(t('NOT_READY', 'PAUSED').errors).toEqual(['PAUSE_ONLY_FROM_ACTIVE_STAGE']);
  });
  it('stepping back is more restrictive and needs no second person; leaving PAUSED needs requalification after the pause, two people and not above the pre-pause stage', () => {
    expect(t('PUBLIC_LAUNCH', 'LIMITED_PILOT')).toMatchObject({ ok: true, needsTwoPerson: false });
    expect(t('PAUSED', 'INVITE_ONLY').errors).toEqual(['USE_RESUME_AFTER_REQUALIFICATION']);
    const r = (extra: Partial<Parameters<typeof checkTransition>[0]>) => checkTransition({ from: 'PAUSED', to: 'INVITE_ONLY', kind: 'RESUME', now: NOW, pausedFrom: 'LIMITED_PILOT', pausedAt: new Date('2026-12-10T00:00:00Z'), ...extra });
    expect(r({}).errors).toContain('REQUALIFICATION_REQUIRED_READINESS_NOT_OK');
    expect(r({ readiness: { ...ok, evaluatedAt: new Date('2026-12-09T00:00:00Z') } }).errors).toContain('REQUALIFICATION_MUST_POST_DATE_THE_PAUSE');
    expect(r({ readiness: ok })).toMatchObject({ ok: true, needsTwoPerson: true });
    expect(r({ readiness: ok, to: 'SOFT_LAUNCH' as never }).errors.join()).toContain('RESUME_ABOVE_PRE_PAUSE_STATE');
  });
  it('the kill switch pauses at once with one person; releasing it needs requalification and two people', () => {
    expect(checkTransition({ from: 'PUBLIC_LAUNCH', to: 'PAUSED', kind: 'KILL', now: NOW })).toMatchObject({ ok: true, needsTwoPerson: false });
    expect(checkTransition({ from: 'PAUSED', to: 'INTERNAL_TEST', kind: 'KILL_RELEASE', now: NOW, readiness: { status: 'INSUFFICIENT_DATA', score: null, evaluatedAt: NOW } }).errors).toContain('REQUALIFICATION_REQUIRED_READINESS_NOT_OK');
    expect(checkTransition({ from: 'PAUSED', to: 'INTERNAL_TEST', kind: 'KILL_RELEASE', now: NOW, readiness: ok, pausedAt: new Date('2026-12-10') })).toMatchObject({ ok: true, needsTwoPerson: true });
  });
});
