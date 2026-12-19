import { COHORT_KINDS, computeGrowthReport, METRIC_DEFINITIONS, subjectKeyOf, validateEvent, type GrowthEvent, type EventName, type Outcome } from './growth-metrics-core';

/** T12: reconciliation of the growth aggregation against an independent, hand-counted SYNTHETIC fixture. No real people, no medical content. */
const NOW = new Date('2027-03-01T00:00:00Z');
const D = (iso: string) => new Date(iso);
let n = 0;
function ev(name: EventName, subject: string, at: string, o: Partial<GrowthEvent> = {}): GrowthEvent {
  return { eventId: `evt_${String(++n).padStart(6, '0')}`, name, subjectKey: subject, cohortKind: 'INDEPENDENT', surface: 'WEB', market: 'EG', isStaff: false, isSynthetic: false, outcome: 'SUCCESS' as Outcome, readBackOk: false, taskKind: null, connectedProviders: null, occurredAt: D(at), ...o };
}
const s = (i: number) => `s${String(i).padStart(2, '0')}`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

function fixture(): GrowthEvent[] {
  const E: GrowthEvent[] = [];
  for (const i of range(1, 20)) E.push(ev('signup_started', s(i), '2027-01-10T08:00:00Z'));
  for (const i of range(1, 17)) E.push(ev('signup_completed', s(i), '2027-01-10T09:00:00Z'));
  // first task: 14 confirmed (7 at +1h, 7 at +3h), one unconfirmed save, one failure, one denial
  for (const i of range(1, 7)) E.push(ev('first_task', s(i), '2027-01-10T10:00:00Z', { taskKind: 'SAVE_DOCTOR', readBackOk: true }));
  for (const i of range(8, 14)) E.push(ev('first_task', s(i), '2027-01-10T12:00:00Z', { taskKind: 'ORGANIZE_REPORT', readBackOk: true }));
  E.push(ev('first_task', s(15), '2027-01-10T10:00:00Z', { taskKind: 'SAVE_DOCTOR', readBackOk: false }));
  E.push(ev('first_task', s(16), '2027-01-10T10:00:00Z', { taskKind: 'SAVE_DOCTOR', outcome: 'FAILURE' }));
  E.push(ev('first_task', s(17), '2027-01-10T10:00:00Z', { taskKind: 'SAVE_DOCTOR', outcome: 'DENIED' }));
  // returns: s01-s10 day 5; s11-s12 day 15; s13 day 41; s14 same day (not a return); s01 again in the last 30 days on APP and WEB (one person)
  for (const i of range(1, 10)) E.push(ev('meaningful_return', s(i), '2027-01-15T10:00:00Z', { readBackOk: true, taskKind: 'OPEN_DOCUMENT' }));
  for (const i of range(11, 12)) E.push(ev('meaningful_return', s(i), '2027-01-25T10:00:00Z', { readBackOk: true, taskKind: 'OPEN_DOCUMENT' }));
  E.push(ev('meaningful_return', s(13), '2027-02-20T10:00:00Z', { readBackOk: true, taskKind: 'OPEN_DOCUMENT' }));
  E.push(ev('meaningful_return', s(14), '2027-01-10T15:00:00Z', { readBackOk: true, taskKind: 'OPEN_DOCUMENT' }));
  E.push(ev('meaningful_return', s(1), '2027-02-25T10:00:00Z', { readBackOk: true, surface: 'APP', taskKind: 'OPEN_DOCUMENT' }));
  E.push(ev('meaningful_return', s(1), '2027-02-26T10:00:00Z', { readBackOk: true, surface: 'WEB', taskKind: 'OPEN_DOCUMENT' }));
  // documents: 98 confirmed, 1 failure, 1 unconfirmed, 5 denied
  for (let k = 0; k < 98; k++) E.push(ev('document_retrieval', s(1 + (k % 14)), '2027-02-01T10:00:00Z', { readBackOk: true, taskKind: 'OPEN_DOCUMENT' }));
  E.push(ev('document_retrieval', s(1), '2027-02-01T10:00:00Z', { outcome: 'FAILURE' }));
  E.push(ev('document_retrieval', s(2), '2027-02-01T10:00:00Z', { readBackOk: false }));
  for (let k = 0; k < 5; k++) E.push(ev('document_retrieval', s(3), '2027-02-01T10:00:00Z', { outcome: 'DENIED' }));
  // passports and links
  for (const i of range(1, 14)) E.push(ev('passport_activated', s(i), '2027-01-11T10:00:00Z'));
  E.push(ev('provider_connected', s(1), '2027-01-20T10:00:00Z', { connectedProviders: 2 }), ev('provider_connected', s(2), '2027-01-20T10:00:00Z', { connectedProviders: 3 }), ev('provider_connected', s(3), '2027-01-20T10:00:00Z', { connectedProviders: 1 }));
  E.push(ev('direct_rebook', s(1), '2027-02-10T10:00:00Z', { readBackOk: true }), ev('direct_rebook', s(2), '2027-02-10T10:00:00Z', { readBackOk: true }), ev('direct_rebook', s(3), '2027-02-10T10:00:00Z', { readBackOk: false }));
  for (let k = 0; k < 7; k++) E.push(ev('support_contact', s(1 + k), '2027-02-05T10:00:00Z'));
  // observed need: n01-n04 on two days, n05 twice the same day, n06-n10 once
  for (const i of range(1, 4)) E.push(ev('observed_need', `n${i}`, '2027-01-05T10:00:00Z'), ev('observed_need', `n${i}`, '2027-01-06T10:00:00Z'));
  E.push(ev('observed_need', 'n5', '2027-01-05T10:00:00Z'), ev('observed_need', 'n5', '2027-01-05T18:00:00Z'));
  for (const i of range(6, 10)) E.push(ev('observed_need', `n${i}`, '2027-01-05T10:00:00Z'));
  // waitlist: 12 joined, 3 opted out
  for (const i of range(1, 12)) E.push(ev('waitlist_joined', `w${i}`, '2027-02-01T10:00:00Z'));
  for (const i of range(1, 3)) E.push(ev('waitlist_opt_out', `w${i}`, '2027-02-02T10:00:00Z'));
  // imported records are not users
  for (let k = 1; k <= 6; k++) E.push(ev('record_imported', `imp${k}`, '2027-02-01T10:00:00Z', { cohortKind: 'PROVIDER_INVITED' }));
  // provider invitations: 5 sent, 3 activated (small cell)
  for (const i of range(1, 5)) E.push(ev('invitation_sent', `i${i}`, '2027-01-01T10:00:00Z', { cohortKind: 'PROVIDER_INVITED' }));
  for (const i of range(1, 3)) E.push(ev('invitation_activated', `i${i}`, '2027-01-03T10:00:00Z', { cohortKind: 'PROVIDER_INVITED' }));
  // excluded: 3 staff, 4 synthetic, 2 duplicates of real events
  for (let k = 0; k < 3; k++) E.push(ev('signup_started', `staff${k}`, '2027-01-10T08:00:00Z', { isStaff: true }));
  for (let k = 0; k < 4; k++) E.push(ev('signup_started', `syn${k}`, '2027-01-10T08:00:00Z', { isSynthetic: true }));
  E.push({ ...E[0] }, { ...E[1] });
  return E;
}
const get = (r: ReturnType<typeof computeGrowthReport>, kind: string, key: string) => r.cohorts.find((c) => c.cohortKind === kind)!.metrics.find((m) => m.key === key)!;
const opts = { now: NOW, from: D('2026-12-01T00:00:00Z'), to: NOW, minCell: 10 };

describe('T12 growth metrics reconciliation (synthetic fixture)', () => {
  const r = computeGrowthReport(fixture(), opts);

  it('excludes staff, synthetic and duplicate events from real dashboards and counts them', () => {
    expect(r.excluded).toEqual({ staff: 3, synthetic: 4, duplicates: 2 });
    expect(computeGrowthReport(fixture(), { ...opts, includeSynthetic: true }).excluded.synthetic).toBe(0);
  });
  it('signup completion 17/20 and abandonment 3/20', () => {
    expect(get(r, 'INDEPENDENT', 'signup_completion')).toMatchObject({ numerator: 17, denominator: 20, value: 0.85, targetStatus: 'PLANNING_TARGET_MET' });
    expect(get(r, 'INDEPENDENT', 'signup_abandonment')).toMatchObject({ numerator: 3, denominator: 20, value: 0.15 });
  });
  it('first value needs a successful read-back: 14/17, unconfirmed, failure and denial do not count', () => {
    expect(get(r, 'INDEPENDENT', 'first_task_completion')).toMatchObject({ numerator: 14, denominator: 17, targetStatus: 'PLANNING_TARGET_MET' });
    expect(get(r, 'INDEPENDENT', 'first_task_completion').value).toBeCloseTo(14 / 17, 10);
    expect(get(r, 'INDEPENDENT', 'time_to_value_hours').value).toBe(2);
  });
  it('failures and denials are reported separately', () => {
    const c = r.cohorts.find((x) => x.cohortKind === 'INDEPENDENT')!;
    expect(c.failures).toEqual({ firstTaskFailures: 2, documentRetrievalFailures: 2 });
    expect(c.denials).toEqual({ documentRetrievalDenials: 5, firstTaskDenials: 1 });
  });
  it('document retrieval 98/100 excludes denials from the rate and misses the 99% planning target', () => {
    expect(get(r, 'INDEPENDENT', 'document_retrieval_success')).toMatchObject({ numerator: 98, denominator: 100, value: 0.98, targetStatus: 'PLANNING_TARGET_NOT_MET' });
  });
  it('D7/D30/D90 use matured cohorts and a later-day confirmed task; D90 is not fabricated', () => {
    expect(get(r, 'INDEPENDENT', 'return_d7')).toMatchObject({ numerator: 10, denominator: 14 });
    expect(get(r, 'INDEPENDENT', 'return_d30')).toMatchObject({ numerator: 12, denominator: 14 });
    expect(get(r, 'INDEPENDENT', 'return_d90')).toMatchObject({ value: null, denominator: 0, confidence: 'NONE' });
  });
  it('direct rebooking, repeat need, multi-institution, support burden', () => {
    expect(get(r, 'INDEPENDENT', 'direct_rebooking')).toMatchObject({ numerator: 2, denominator: 14 });
    expect(get(r, 'INDEPENDENT', 'repeat_observed_need')).toMatchObject({ numerator: 4, denominator: 10 });
    expect(get(r, 'INDEPENDENT', 'multi_institution')).toMatchObject({ numerator: 2, denominator: 14 });
    expect(get(r, 'INDEPENDENT', 'support_burden').value).toBe(50);
  });
  it('monthly active users count one person once across app and web', () => {
    expect(get(r, 'INDEPENDENT', 'monthly_active_users').value).toBe(2);
    expect(r.overall.find((m) => m.key === 'monthly_active_users')!.value).toBe(2);
  });
  it('waitlist interest and opt-out are separate from activation and bookings', () => {
    expect(get(r, 'INDEPENDENT', 'waitlist_interest').value).toBe(12);
    expect(get(r, 'INDEPENDENT', 'waitlist_opt_out_rate')).toMatchObject({ numerator: 3, denominator: 12, value: 0.25 });
    expect(get(r, 'INDEPENDENT', 'activated_passports').value).toBe(14);
  });
  it('imported records are never users; subjects count only real people', () => {
    expect(r.importedRecords).toBe(6);
    expect(r.distinctSubjects).toBe(20 + 12 + 10 + 5);
  });
  it('provider-invited cohort is separate and small cells are suppressed', () => {
    expect(get(r, 'PROVIDER_INVITED', 'invitation_activation')).toMatchObject({ suppressed: true, value: null, numerator: null });
    expect(get(r, 'HOUSEHOLD_DELEGATE', 'signup_completion').value).toBeNull();
    expect(r.cohorts.map((c) => c.cohortKind)).toEqual([...COHORT_KINDS]);
  });
  it('states what it does not compute and that targets are planning targets', () => {
    expect(r.notComputedHere).toEqual(['institutions_acquired_active']);
    expect(r.disclaimer).toMatch(/planning targets/);
  });
});

describe('event schema and privacy', () => {
  const ctx = { subjectId: 'person-123', isStaff: false, isSynthetic: true, salt: 'x'.repeat(24) };
  const base = { eventId: 'evt_abcdef01', name: 'signup_started', cohortKind: 'INDEPENDENT' };
  it('stores a pseudonymous key, never the raw subject id', () => {
    const e = validateEvent(base, ctx, NOW);
    expect(e.subjectKey).toBe(subjectKeyOf('person-123', ctx.salt));
    expect(JSON.stringify(e)).not.toContain('person-123');
    expect(e.isSynthetic).toBe(true);
  });
  it.each(['query', 'documentName', 'invitationToken', 'address', 'notes', 'email'])('rejects field %s', (k) => {
    expect(() => validateEvent({ ...base, [k]: 'x' }, ctx, NOW)).toThrow(/not allowed/);
  });
  it('rejects unknown events, bad task kinds, missing salt and future times', () => {
    expect(() => validateEvent({ ...base, name: 'symptom_search' }, ctx, NOW)).toThrow();
    expect(() => validateEvent({ ...base, name: 'first_task' }, ctx, NOW)).toThrow(/taskKind/);
    expect(() => validateEvent({ ...base, name: 'first_task', taskKind: 'diabetes_report' }, ctx, NOW)).toThrow(/closed task list/);
    expect(() => validateEvent(base, { ...ctx, salt: '' }, NOW)).toThrow(/salt/);
    expect(() => validateEvent({ ...base, occurredAt: '2030-01-01T00:00:00Z' }, ctx, NOW)).toThrow(/future/);
  });
});

describe('metric definitions', () => {
  it.each(METRIC_DEFINITIONS.map((d) => [d.key, d]))('%s defines source, denominator, window, exclusions, dedup, maturity, cost, owner, confidence', (_k, d) => {
    for (const f of ['source', 'denominator', 'exclusions', 'deduplication', 'cost', 'owner', 'confidenceRule'] as const) expect(String(d[f]).length).toBeGreaterThan(2);
    expect(Number.isInteger(d.cohortWindowDays) && Number.isInteger(d.maturityDays)).toBe(true);
  });
  it('carries the planning targets from V7 section 15 and nothing as an outcome', () => {
    const t = (k: string) => METRIC_DEFINITIONS.find((d) => d.key === k)!.target;
    expect(t('signup_completion')).toMatchObject({ value: 0.85 });
    expect(t('first_task_completion')).toMatchObject({ value: 0.8 });
    expect(t('document_retrieval_success')).toMatchObject({ value: 0.99 });
    expect(t('multi_institution')).toMatchObject({ value: 0.1 });
    expect(t('invitation_activation')).toMatchObject({ value: 0.4 });
    expect(t('activated_passports')).toMatchObject({ value: 15000, max: 25000 });
    expect(t('monthly_active_users')).toMatchObject({ value: 5000, max: 10000 });
    expect(t('waitlist_interest')).toMatchObject({ value: 3000, max: 5000 });
  });
});
