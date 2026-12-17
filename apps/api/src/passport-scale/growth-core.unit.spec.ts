import { attributedActivations, computeCosts, computeMetrics, evaluateHypotheses, EVENT_DICTIONARY, payloadFingerprint, selectView, validateEvent, wilson, type StoredEvent } from './growth-core';

const NOW = new Date('2026-12-17T12:00:00Z');
const W = { from: new Date('2026-11-17T00:00:00Z'), to: new Date('2026-12-17T00:00:00Z') };
const d = (s: string) => new Date(`${s}T10:00:00Z`);
const ev = (type: string, subjectRef: string, at: string, props: Record<string, string | boolean> = {}, o: Partial<StoredEvent> = {}): StoredEvent => ({ type, subjectRef, occurredAt: d(at), channel: 'WEB', synthetic: false, staff: false, props, market: 'EG', ...o });
const raw = (o: Record<string, unknown> = {}) => ({ eventId: 'evt_000001', type: 'account.activated', version: 1, purpose: 'LAUNCH_MEASUREMENT', subject: { kind: 'ACCOUNT', id: 'acc_1' }, occurredAt: '2026-12-10T10:00:00Z', channel: 'WEB', market: 'EG', synthetic: true, staff: false, props: { source: 'PROVIDER_INVITE' }, ...o });

describe('event dictionary and validation (s27)', () => {
  it('every event is versioned, purpose-scoped and has a subject kind; ids are unique per version', () => {
    expect(new Set(EVENT_DICTIONARY.map((x) => `${x.type}@${x.version}`)).size).toBe(EVENT_DICTIONARY.length);
    for (const x of EVENT_DICTIONARY) { expect(x.version).toBeGreaterThanOrEqual(1); expect(x.purposes.length).toBeGreaterThan(0); expect(x.subjectKind).toBeTruthy(); }
  });
  it('accepts a valid event and returns only dictionary props', () => { expect(validateEvent(raw(), NOW)).toMatchObject({ ok: true, props: { source: 'PROVIDER_INVITE' } }); });
  it.each([
    [{ type: 'made.up' }, 'EVENT_NOT_IN_DICTIONARY'], [{ version: 2 }, 'EVENT_NOT_IN_DICTIONARY'], [{ purpose: 'ADVERTISING' }, 'PURPOSE_NOT_ALLOWED'], [{ subject: { kind: 'PERSON', id: 'x' } }, 'SUBJECT_INVALID'],
    [{ synthetic: undefined }, 'MARKERS_REQUIRED'], [{ occurredAt: '2027-01-01T00:00:00Z' }, 'OCCURRED_AT_IN_FUTURE'], [{ occurredAt: 'nope' }, 'OCCURRED_AT_INVALID'], [{ channel: 'FAX' }, 'CHANNEL_INVALID'],
    [{ props: { source: 'GOOGLE_ADS' } }, 'PROP_ENUM'], [{ props: { email: 'a@b.co' } }, 'PROP_BANNED'], [{ props: { searchQuery: 'diabetes clinic' } }, 'PROP_BANNED'], [{ props: { shareToken: 'abc' } }, 'PROP_BANNED'],
    [{ props: { documentName: 'x.pdf' } }, 'PROP_BANNED'], [{ props: { unknownKey: 'x' } }, 'PROP_NOT_IN_DICTIONARY'], [{ extra: 1 }, 'FIELD_NOT_ALLOWED'], [{ eventId: 'x' }, 'EVENT_ID_INVALID'],
  ])('rejects %j as %s', (patch, code) => { expect(validateEvent(raw(patch), NOW)).toMatchObject({ ok: false, code }); });
  it('opaque reference properties must not be contact data', () => {
    const rel = (p: Record<string, unknown>) => validateEvent(raw({ type: 'relationship.created', subject: { kind: 'RELATIONSHIP', id: 'r1' }, props: p }), NOW);
    expect(rel({ personRef: 'sara@example.com', orgRef: 'o1', origin: 'PROVIDER_ORIGINATED' })).toMatchObject({ ok: false, code: 'PROP_REF_INVALID' });
    expect(rel({ personRef: '+20 100 123 4567', orgRef: 'o1', origin: 'PROVIDER_ORIGINATED' })).toMatchObject({ ok: false, code: 'PROP_REF_INVALID' });
    expect(rel({ personRef: 'per_1', orgRef: 'org_1', origin: 'PROVIDER_ORIGINATED' })).toMatchObject({ ok: true });
  });
  it('a replay has the same fingerprint, a changed payload with the same id does not', () => {
    const base = { type: 'x', version: 1, subjectRef: 's', occurredAt: d('2026-12-01'), props: { a: 'b' } };
    expect(payloadFingerprint(base)).toBe(payloadFingerprint({ ...base, props: { a: 'b' } }));
    expect(payloadFingerprint(base)).not.toBe(payloadFingerprint({ ...base, props: { a: 'c' } }));
  });
});

describe('metric set (s27)', () => {
  // Hand-built: 4 records (r1..r4), r1+r2 linked to person p1, r3 linked to p2, r4 unlinked.
  // Accounts a1 (p1), a2 (p2) activated. p1 has relationships with orgs o1 and o2 (multi provider), p2 with o1 only.
  // p1: booking b1 confirmed 3 Dec (first), b2 confirmed 10 Dec (repeat, direct). p2: b3 confirmed 5 Dec. b1 completed MARKETPLACE 4 Dec, b3 completed DIRECT 6 Dec.
  const base: StoredEvent[] = [
    ev('local_record.created', 'r1', '2026-11-20'), ev('local_record.created', 'r2', '2026-11-20'), ev('local_record.created', 'r3', '2026-11-21'), ev('local_record.created', 'r4', '2026-11-22'),
    ev('person.linked', 'p1', '2026-11-25', { recordRef: 'r1' }), ev('person.linked', 'p1', '2026-11-25', { recordRef: 'r2' }), ev('person.linked', 'p2', '2026-11-26', { recordRef: 'r3' }),
    ev('account.activated', 'a1', '2026-11-28', { source: 'PROVIDER_INVITE' }), ev('account.activated', 'a2', '2026-11-29', { source: 'PROVIDER_INVITE' }),
    ev('identity.verified', 'p1', '2026-11-28'),
    ev('portal.session', 'a1', '2026-12-10'), ev('portal.session', 'a1', '2026-12-11'), ev('portal.session', 'a2', '2026-12-12'), ev('portal.session', 'a3', '2026-10-01'),
    ev('relationship.created', 'rel1', '2026-11-30', { personRef: 'p1', orgRef: 'o1', origin: 'PROVIDER_ORIGINATED' }), ev('relationship.created', 'rel2', '2026-12-02', { personRef: 'p1', orgRef: 'o2', origin: 'PATIENT_INITIATED' }), ev('relationship.created', 'rel3', '2026-11-30', { personRef: 'p2', orgRef: 'o1', origin: 'PROVIDER_ORIGINATED' }),
    ev('waitlist.joined', 'w1', '2026-11-18'), ev('waitlist.joined', 'w2', '2026-11-19'), ev('marketplace.opt_in', 'p1', '2026-12-01'), ev('marketplace.session', 'a1', '2026-12-05'),
    ev('booking.confirmed', 'b1', '2026-12-03', { personRef: 'p1', channel: 'MARKETPLACE', direct: false }), ev('booking.confirmed', 'b2', '2026-12-10', { personRef: 'p1', channel: 'DIRECT', direct: true }), ev('booking.confirmed', 'b3', '2026-12-05', { personRef: 'p2', channel: 'DIRECT', direct: true }),
    ev('booking.completed', 'b1', '2026-12-04', { personRef: 'p1', channel: 'MARKETPLACE' }), ev('booking.completed', 'b3', '2026-12-06', { personRef: 'p2', channel: 'DIRECT' }),
    ev('arrival.eligible', 'b1', '2026-12-04'), ev('arrival.eligible', 'b2', '2026-12-10'), ev('arrival.eligible', 'b3', '2026-12-06'), ev('arrival.eligible', 'b4', '2026-12-07'), ev('checkin.self', 'b1', '2026-12-04'),
    ev('consent.withdrawn', 'p2', '2026-12-08', { scope: 'MARKETPLACE' }), ev('share.attempted', 'p1', '2026-12-09'), ev('share.attempted', 'p1', '2026-12-09'), ev('share.succeeded', 'p1', '2026-12-09'),
    ev('invitation.sent', 'p1', '2026-11-26', { source: 'PROVIDER_INVITE', cohort: 'TREATED' }), ev('invitation.sent', 'p2', '2026-11-26', { source: 'PROVIDER_INVITE', cohort: 'TREATED' }), ev('invitation.sent', 'p9', '2026-11-26', { source: 'RECEPTION_QR' }),
  ];
  const m = (events: StoredEvent[], view: 'COMMERCIAL' | 'TEST_SYNTHETIC' = 'COMMERCIAL') => Object.fromEntries(computeMetrics(events, W, view).metrics.map((x) => [x.id, x]));
  it('counts people, accounts, records, bookings and relationships separately', () => {
    const r = m(base);
    expect(r.distinct_local_records).toMatchObject({ value: 4, unit: 'RECORDS' });
    expect(r.uniquely_linked_persons).toMatchObject({ value: 2, unit: 'PEOPLE' }); // 3 linked records -> 2 people
    expect(r.unlinked_records.value).toBe(1); // r4: never reported as a unique patient
    expect(r.activated_accounts).toMatchObject({ value: 2, unit: 'ACCOUNTS' });
    expect(r.verified_identities.value).toBe(1);
    expect(r.portal_mau.value).toBe(2); // a3 is older than 30 days
    expect(r.multi_provider_people.value).toBe(1);
    expect(r.waitlist_signups.value).toBe(2); expect(r.marketplace_opt_ins.value).toBe(1); expect(r.marketplace_mau.value).toBe(1);
    expect(r.first_confirmed_bookings.value).toBe(2); expect(r.first_completed_marketplace.value).toBe(1);
    expect(r.repeat_bookings.value).toBe(1); expect(r.direct_rebooking).toMatchObject({ value: 1, numerator: 1, denominator: 1 });
    expect(r.self_check_in).toMatchObject({ value: 0.25, numerator: 1, denominator: 4 });
    expect(r.consent_withdrawals.value).toBe(1); expect(r.sharing_success).toMatchObject({ value: 0.5, numerator: 1, denominator: 2 });
    expect(r.provider_to_patient_conversion).toMatchObject({ numerator: 2, denominator: 2, value: 1 });
    expect(r.patient_initiated_relationships.value).toBe(1); expect(r.provider_originated_relationships.value).toBe(2);
    expect(r.patient_to_provider_conversion).toMatchObject({ numerator: 1, denominator: 2, value: 0.5 });
    expect(computeMetrics(base, W, 'COMMERCIAL').invitationSources).toEqual({ PROVIDER_INVITE: 2, RECEPTION_QR: 1 });
  });
  it('out-of-order arrival does not change first/repeat: shuffling the events gives identical metrics', () => {
    const shuffled = [...base].reverse(); expect(m(shuffled)).toEqual(m(base));
  });
  it('replay of the same events does not inflate distinct counts', () => {
    const doubled = [...base, ...base]; const a = m(doubled); const b = m(base);
    for (const id of ['distinct_local_records', 'uniquely_linked_persons', 'activated_accounts', 'multi_provider_people', 'waitlist_signups', 'first_confirmed_bookings']) expect(a[id].value).toBe(b[id].value);
  });
  it('synthetic and staff traffic never reach commercial figures; the synthetic view shows only synthetic and is labelled', () => {
    const mixed = [...base, ...base.map((e) => ({ ...e, subjectRef: `syn_${e.subjectRef}`, synthetic: true })), ev('account.activated', 'staff1', '2026-12-01', { source: 'PROVIDER_INVITE' }, { staff: true })];
    expect(m(mixed).activated_accounts.value).toBe(2); expect(m(mixed, 'TEST_SYNTHETIC').activated_accounts.value).toBe(2);
    expect(selectView(mixed, 'COMMERCIAL').some((e) => e.synthetic || e.staff)).toBe(false);
    expect(computeMetrics(mixed, W, 'TEST_SYNTHETIC').label).toBe('TEST_SYNTHETIC_NOT_COMMERCIAL'); expect(computeMetrics(mixed, W, 'COMMERCIAL').excluded.staff).toBe(1);
  });
});

describe('hypotheses (s27)', () => {
  const people = (n: number, f: (i: number) => StoredEvent[]) => Array.from({ length: n }, (_, i) => f(i)).flat();
  it('reports raw counts, window and Wilson interval; 45 of 100 invitations activated is WITHIN 40 to 60 percent', () => {
    const events = people(100, (i) => [ev('invitation.sent', `p${i}`, '2026-11-20', { source: 'PROVIDER_INVITE', cohort: 'TREATED' }), ...(i < 45 ? [ev('account.activated', `p${i}`, '2026-11-25', { source: 'PROVIDER_INVITE' })] : [])]);
    const h = evaluateHypotheses(events, W, 'COMMERCIAL', NOW).hypotheses.find((x) => x.id === 'invitation_activation')!;
    expect(h).toMatchObject({ numerator: 45, denominator: 100, rate: 0.45, status: 'WITHIN', immature: false });
    expect(h.ci95!.low).toBeCloseTo(0.3561, 3); expect(h.ci95!.high).toBeCloseTo(0.5476, 3);
    expect(wilson(0, 0)).toBeNull();
  });
  it('a denominator under 30 is NOT_EVALUABLE with a reason, never a verdict', () => {
    const events = people(10, (i) => [ev('registration.started', `a${i}`, '2026-11-20'), ev('registration.completed', `a${i}`, '2026-11-20')]);
    expect(evaluateHypotheses(events, W, 'COMMERCIAL', NOW).hypotheses.find((x) => x.id === 'registration_completion')).toMatchObject({ status: 'NOT_EVALUABLE', immature: true, rate: 1 });
  });
  it('return within 90 days only counts mature cohorts; people whose first booking is younger than 90 days are listed as immature', () => {
    const events = [ev('booking.completed', 'b1', '2026-12-01', { personRef: 'p1', channel: 'DIRECT' }), ev('booking.completed', 'b2', '2026-12-05', { personRef: 'p1', channel: 'DIRECT' })];
    const r = evaluateHypotheses(events, W, 'COMMERCIAL', NOW);
    expect(r.immatureCohortPeople).toBe(1); expect(r.hypotheses.find((x) => x.id === 'return_within_90_days')).toMatchObject({ denominator: 0, status: 'NOT_EVALUABLE', immature: true });
  });
  it('zero false links and unauthorized disclosures are required: one of either marks the invariant violated', () => {
    expect(evaluateHypotheses([], W, 'COMMERCIAL', NOW).safety.status).toBe('OK');
    expect(evaluateHypotheses([ev('safety.false_link_confirmed', 'p1', '2026-12-01')], W, 'COMMERCIAL', NOW).safety).toMatchObject({ falseLinksConfirmed: 1, status: 'INVARIANT_VIOLATED' });
    expect(evaluateHypotheses([ev('safety.unauthorized_disclosure', 'p1', '2026-12-01')], W, 'COMMERCIAL', NOW).safety.status).toBe('INVARIANT_VIOLATED');
  });
});

describe('cost and attribution (s27)', () => {
  // 100 eligible: 50 treated (20 activated), 50 holdout (10 activated). Holdout rate 0.2. Incremental = 20 - 0.2 x 50 = 10.
  const cohort = [...Array.from({ length: 50 }, (_, i) => ev('cohort.eligible', `t${i}`, '2026-11-18', { cohort: 'TREATED' })), ...Array.from({ length: 50 }, (_, i) => ev('cohort.eligible', `h${i}`, '2026-11-18', { cohort: 'HOLDOUT' }))];
  const acts = [...Array.from({ length: 20 }, (_, i) => ev('account.activated', `t${i}`, '2026-11-25', { source: 'PROVIDER_INVITE', cohort: 'TREATED' })), ...Array.from({ length: 10 }, (_, i) => ev('account.activated', `h${i}`, '2026-11-25', { source: 'PATIENT_SEARCH', cohort: 'HOLDOUT' }))];
  const costs = [{ category: 'MESSAGING', amountMinor: 30000, occurredAt: d('2026-11-20'), synthetic: false }, { category: 'INCENTIVE', amountMinor: 20000, occurredAt: d('2026-11-22'), synthetic: false }, { category: 'SUPPORT', amountMinor: 10000, occurredAt: d('2026-11-23'), synthetic: false }, { category: 'ATTRIBUTED_ACQUISITION', amountMinor: 40000, occurredAt: d('2026-11-24'), synthetic: false }];
  it('cost per incremental activation = total cost / incremental activations = 100000 / 10 = 10000', () => {
    const c = computeCosts([...cohort, ...acts], costs, W, 'COMMERCIAL');
    expect(c).toMatchObject({ totalCostMinor: 100000, incrementalActivations: 10, costPerIncrementalActivationMinor: 10000, cohorts: { treatedEligible: 50, holdoutEligible: 50, treatedActivated: 20, holdoutActivated: 10, treatedRate: 0.4, holdoutRate: 0.2 } });
    expect(c.costByCategory).toEqual({ MESSAGING: 30000, INCENTIVE: 20000, SUPPORT: 10000, ATTRIBUTED_ACQUISITION: 40000 });
  });
  it('first completed Marketplace patient cost: 100000 / 4 = 25000', () => {
    const bk = Array.from({ length: 4 }, (_, i) => ev('booking.completed', `bk${i}`, '2026-12-01', { personRef: `pp${i}`, channel: 'MARKETPLACE' }));
    expect(computeCosts([...cohort, ...acts, ...bk], costs, W, 'COMMERCIAL')).toMatchObject({ firstCompletedMarketplacePatients: 4, costPerFirstCompletedMarketplacePatientMinor: 25000 });
  });
  it('no holdout means no incremental figure, not a guess', () => {
    const c = computeCosts([...cohort.slice(0, 50), ...acts], costs, W, 'COMMERCIAL');
    expect(c.incrementalActivations).toBeNull(); expect(c.costPerIncrementalActivationMinor).toBeNull();
  });
  it('synthetic costs never reach the commercial view', () => {
    expect(computeCosts([], [...costs, { category: 'MESSAGING', amountMinor: 999999, occurredAt: d('2026-11-20'), synthetic: true }], W, 'COMMERCIAL').totalCostMinor).toBe(100000);
  });
  it('attribution window: an activation 20 days after the invitation is outside a 14 day window and inside a 30 day window', () => {
    const e = [ev('invitation.sent', 'p1', '2026-11-01', {}), ev('account.activated', 'p1', '2026-11-21', {}), ev('account.activated', 'p2', '2026-11-21', {})];
    expect(attributedActivations(e, 14)).toEqual({ attributed: new Set(), unattributed: new Set(['p1', 'p2']) });
    expect(attributedActivations(e, 30).attributed).toEqual(new Set(['p1']));
  });
});
