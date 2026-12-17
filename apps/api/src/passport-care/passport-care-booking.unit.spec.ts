import {
  alternateOffers, applyOverride, decideCommissionBasis, decidePaymentCallback, effectiveBasis, generateSlots, holdExpiry, idempotency, initialStatus, isExternalStale, localToUtc, newBookingAllowed, nextWaiting,
  payloadHash, planExternalReconcile, canTransitionReservation, type WaitEntry,
} from './booking-core';

const T = (s: string) => new Date(s);

describe('s10 DST and time zones', () => {
  it('New York spring forward: 02:30 on 2027-03-14 does not exist and yields no slot; 03:00 is one hour after 01:00 local', () => {
    expect(localToUtc('America/New_York', 2027, 3, 14, 2, 30)).toBeNull();
    const a = localToUtc('America/New_York', 2027, 3, 14, 1, 0)!, b = localToUtc('America/New_York', 2027, 3, 14, 3, 0)!;
    expect(b - a).toBe(3_600_000); // 01:00 EST is 06:00Z, 03:00 EDT is 07:00Z
    expect(new Date(a).toISOString()).toBe('2027-03-14T06:00:00.000Z');
  });
  it('New York fall back: 01:30 on 2027-11-07 is ambiguous and resolves to the FIRST occurrence (EDT, 05:30Z)', () => {
    expect(new Date(localToUtc('America/New_York', 2027, 11, 7, 1, 30)!).toISOString()).toBe('2027-11-07T05:30:00.000Z');
  });
  it('hourly slots 00:00-04:00 on the spring-forward day are 3 real slots (02:00 hour is skipped); on the fall-back day 5 wall-clock hours exist but labels never repeat', () => {
    const spring = generateSlots({ zone: 'America/New_York', date: '2027-03-14', windows: [{ from: '00:00', to: '04:00' }], durationMin: 60 });
    expect(spring.map((s) => s.localStart)).toEqual(['00:00', '01:00', '03:00']);
    const fall = generateSlots({ zone: 'America/New_York', date: '2027-11-07', windows: [{ from: '00:00', to: '04:00' }], durationMin: 60 });
    expect(fall.map((s) => s.localStart)).toEqual(['00:00', '01:00', '02:00', '03:00']);
    expect(new Set(fall.map((s) => s.startsAt.getTime())).size).toBe(4);
  });
  it('Cairo: the same 09:00 local slot is at a different UTC instant in winter and summer (the offset follows DST, never a fixed number)', () => {
    const w = generateSlots({ zone: 'Africa/Cairo', date: '2027-01-12', windows: [{ from: '09:00', to: '10:00' }], durationMin: 30 })[0].startsAt;
    const s = generateSlots({ zone: 'Africa/Cairo', date: '2027-07-12', windows: [{ from: '09:00', to: '10:00' }], durationMin: 30 })[0].startsAt;
    expect(w.getUTCHours()).toBe(7);
    expect(s.getUTCHours()).toBe(6);
  });
  it('prep time, home-visit travel buffer, holidays and window end are respected', () => {
    const s = generateSlots({ zone: 'Africa/Cairo', date: '2027-01-12', windows: [{ from: '09:00', to: '11:00' }], durationMin: 30, prepMinutes: 10, travelBufferMinutes: 20 });
    expect(s.map((x) => x.localStart)).toEqual(['09:00', '10:00']); // step 60
    expect(generateSlots({ zone: 'Africa/Cairo', date: '2027-01-12', windows: [{ from: '09:00', to: '11:00' }], durationMin: 30, holidays: ['2027-01-12'] })).toEqual([]);
    expect(generateSlots({ zone: 'Africa/Cairo', date: '2027-01-12', windows: [{ from: '09:00', to: '09:45' }], durationMin: 30 }).map((x) => x.localStart)).toEqual(['09:00']);
  });
});

describe('s10 holds, callbacks, idempotency', () => {
  const now = T('2026-12-17T10:00:00Z');
  it('hold expires after 10 minutes and never longer than 15', () => {
    expect(holdExpiry(now).toISOString()).toBe('2026-12-17T10:10:00.000Z');
    expect(holdExpiry(now, 3_600_000).toISOString()).toBe('2026-12-17T10:15:00.000Z');
  });
  it('payment callback: fresh hold confirms', () => {
    expect(decidePaymentCallback({ status: 'HELD', holdExpiresAt: T('2026-12-17T10:05:00Z'), now, capacityFree: false, alreadyAppliedCallback: false })).toEqual({ action: 'CONFIRM' });
  });
  it('expired hold during payment: reclaim if the capacity is still free, else refund due with alternates', () => {
    const base = { holdExpiresAt: T('2026-12-17T09:55:00Z'), now, alreadyAppliedCallback: false };
    expect(decidePaymentCallback({ ...base, status: 'HELD', capacityFree: true })).toEqual({ action: 'CONFIRM_RECLAIMED' });
    expect(decidePaymentCallback({ ...base, status: 'EXPIRED', capacityFree: true })).toEqual({ action: 'CONFIRM_RECLAIMED' });
    expect(decidePaymentCallback({ ...base, status: 'EXPIRED', capacityFree: false })).toMatchObject({ action: 'REFUND_DUE', reason: 'EXPIRED_SLOT_TAKEN', alternates: true });
  });
  it('late callback never resurrects a cancelled reservation and a replay is a no-op', () => {
    expect(decidePaymentCallback({ status: 'CANCELLED', holdExpiresAt: null, now, capacityFree: true, alreadyAppliedCallback: false })).toMatchObject({ action: 'REFUND_DUE', reason: 'RESERVATION_CANCELLED' });
    expect(decidePaymentCallback({ status: 'CONFIRMED', holdExpiresAt: null, now, capacityFree: false, alreadyAppliedCallback: true })).toEqual({ action: 'ALREADY_CONFIRMED' });
    expect(decidePaymentCallback({ status: 'EXPIRED', holdExpiresAt: null, now, capacityFree: true, alreadyAppliedCallback: true })).toEqual({ action: 'ALREADY_CONFIRMED' });
  });
  it('idempotency: same key and payload replays, same key with another payload conflicts, order of keys does not matter', () => {
    const h = payloadHash({ slotIds: ['a', 'b'], origin: 'PORTAL', nested: { x: 1, y: 2 } });
    expect(payloadHash({ nested: { y: 2, x: 1 }, origin: 'PORTAL', slotIds: ['a', 'b'] })).toBe(h);
    expect(idempotency(null, h)).toBe('NEW');
    expect(idempotency({ hash: h }, h)).toBe('REPLAY');
    expect(idempotency({ hash: h }, payloadHash({ slotIds: ['a'], origin: 'PORTAL' }))).toBe('CONFLICT');
  });
  it('state machine: terminal states have no exits; a confirmed visit can go back to PENDING for a conflict', () => {
    for (const t of ['CANCELLED', 'EXPIRED', 'COMPLETED', 'NO_SHOW'] as const) expect(canTransitionReservation(t, 'CONFIRMED')).toBe(false);
    expect(canTransitionReservation('CONFIRMED', 'PENDING')).toBe(true);
    expect(canTransitionReservation('HELD', 'COMPLETED')).toBe(false);
  });
});

describe('s10 origin, commission basis and override audit', () => {
  it('direct visits carry zero commission by default, whatever the channel; marketplace defers to policy (no invented rate)', () => {
    for (const o of ['PROVIDER_DIRECT', 'WALK_IN', 'PROVIDER_WEBSITE', 'PORTAL', 'MOBILE', 'WHATSAPP', 'REFERRAL', 'EXTERNAL_INTEGRATION', 'FOLLOW_UP', 'CAMPAIGN'] as const) {
      expect(decideCommissionBasis(o, null)).toEqual({ basis: 'DIRECT_ZERO', bps: 0, agreementVersion: null });
    }
    expect(decideCommissionBasis('MARKETPLACE', null)).toEqual({ basis: 'MARKETPLACE_POLICY', bps: null, agreementVersion: null });
  });
  it('a direct rate applies only when explicitly contracted; a marketplace contract does not touch direct visits', () => {
    expect(decideCommissionBasis('PORTAL', { agreementVersion: 'c1', marketplaceBps: 1000 })).toMatchObject({ basis: 'DIRECT_ZERO', bps: 0 });
    expect(decideCommissionBasis('PORTAL', { agreementVersion: 'c1', directBps: 200 })).toEqual({ basis: 'DIRECT_CONTRACTED', bps: 200, agreementVersion: 'c1' });
    expect(decideCommissionBasis('MARKETPLACE', { agreementVersion: 'c1', marketplaceBps: 1000 })).toEqual({ basis: 'MARKETPLACE_CONTRACTED', bps: 1000, agreementVersion: 'c1' });
  });
  it('overrides need an actor and a reason, never move a direct visit into marketplace, and the original stays', () => {
    const orig = decideCommissionBasis('PORTAL', null);
    const at = new Date();
    expect(applyOverride(orig, 'PORTAL', { actor: '', reason: 'contract amendment 2026', to: { basis: 'DIRECT_CONTRACTED', bps: 100, agreementVersion: 'c2' }, at })).toEqual({ ok: false, code: 'ACTOR_REQUIRED' });
    expect(applyOverride(orig, 'PORTAL', { actor: 'ops1', reason: 'short', to: { basis: 'DIRECT_CONTRACTED', bps: 100, agreementVersion: 'c2' }, at })).toEqual({ ok: false, code: 'REASON_REQUIRED' });
    expect(applyOverride(orig, 'PORTAL', { actor: 'ops1', reason: 'enrolled in marketplace later', to: { basis: 'MARKETPLACE_POLICY', bps: null, agreementVersion: null }, at })).toEqual({ ok: false, code: 'DIRECT_VISIT_CANNOT_BECOME_MARKETPLACE' });
    const ok = applyOverride(orig, 'PORTAL', { actor: 'ops1', reason: 'contract amendment 2026', to: { basis: 'DIRECT_CONTRACTED', bps: 100, agreementVersion: 'c2' }, at });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(effectiveBasis(orig, [ok.audit])).toMatchObject({ bps: 100 });
      expect(effectiveBasis(orig, [])).toEqual(orig);
      expect(ok.audit).toMatchObject({ actor: 'ops1', from: orig });
    }
  });
});

describe('s10 listing pause, stale external calendars, alternates, waitlist', () => {
  it('listing pause stops NEW marketplace bookings only', () => {
    expect(newBookingAllowed({ origin: 'MARKETPLACE', listing: 'PAUSED' })).toEqual({ ok: false, code: 'LISTING_PAUSED' });
    expect(newBookingAllowed({ origin: 'MARKETPLACE', listing: 'NONE' })).toEqual({ ok: false, code: 'LISTING_NOT_PUBLISHED' });
    expect(newBookingAllowed({ origin: 'MARKETPLACE', listing: 'PUBLISHED' })).toEqual({ ok: true });
    for (const o of ['PROVIDER_DIRECT', 'WALK_IN', 'PORTAL', 'WHATSAPP', 'REFERRAL', 'FOLLOW_UP'] as const) expect(newBookingAllowed({ origin: o, listing: 'PAUSED' })).toEqual({ ok: true });
  });
  it('stale external calendar: never synced or older than an hour is stale; stale means honest PENDING, except a desk walk-in', () => {
    const now = T('2026-12-17T10:00:00Z');
    expect(isExternalStale(null, now)).toBe(true);
    expect(isExternalStale(T('2026-12-17T08:59:00Z'), now)).toBe(true);
    expect(isExternalStale(T('2026-12-17T09:30:00Z'), now)).toBe(false);
    expect(initialStatus({ origin: 'PORTAL', externalStale: true, needsPayment: true })).toBe('PENDING');
    expect(initialStatus({ origin: 'PORTAL', externalStale: false, needsPayment: true })).toBe('HELD');
    expect(initialStatus({ origin: 'PORTAL', externalStale: false, needsPayment: false })).toBe('CONFIRMED');
    expect(initialStatus({ origin: 'WALK_IN', externalStale: true, needsPayment: false })).toBe('CONFIRMED');
  });
  it('fresh external sync: free overlapping slots are blocked, booked ones become conflicts, non-overlapping are untouched', () => {
    const slots = [
      { id: 's1', startsAt: T('2026-12-18T09:00:00Z'), endsAt: T('2026-12-18T09:30:00Z'), reserved: 0, reservationIds: [] },
      { id: 's2', startsAt: T('2026-12-18T09:30:00Z'), endsAt: T('2026-12-18T10:00:00Z'), reserved: 1, reservationIds: ['r2'] },
      { id: 's3', startsAt: T('2026-12-18T10:00:00Z'), endsAt: T('2026-12-18T10:30:00Z'), reserved: 0, reservationIds: [] },
    ];
    expect(planExternalReconcile(slots, [{ startsAt: T('2026-12-18T09:15:00Z'), endsAt: T('2026-12-18T09:45:00Z') }])).toEqual({ blockSlotIds: ['s1'], conflicts: [{ reservationId: 'r2', slotId: 's2' }] });
    expect(planExternalReconcile(slots, [{ startsAt: T('2026-12-18T09:30:00Z'), endsAt: T('2026-12-18T09:30:00Z') }])).toEqual({ blockSlotIds: [], conflicts: [] });
  });
  it('alternate offers: free, same organisation, same resource first, nearest in time, never the slot just lost', () => {
    const now = T('2026-12-17T00:00:00Z');
    const mk = (id: string, resourceId: string, at: string, reserved = 0, orgId = 'o1') => ({ id, resourceId, orgId, startsAt: T(at), capacity: 1, reserved });
    const slots = [mk('lost', 'r1', '2026-12-18T09:00:00Z', 1), mk('a', 'r1', '2026-12-18T11:00:00Z'), mk('b', 'r2', '2026-12-18T09:00:00Z'), mk('c', 'r1', '2026-12-19T09:00:00Z'), mk('d', 'r1', '2026-12-18T09:30:00Z', 0, 'other'), { ...mk('e', 'r1', '2026-12-18T10:00:00Z'), blocked: true }, mk('past', 'r1', '2026-12-16T09:00:00Z')];
    expect(alternateOffers(slots, { resourceId: 'r1', orgId: 'o1', startsAt: T('2026-12-18T09:00:00Z') }, now).map((s) => s.id)).toEqual(['a', 'c', 'b']);
  });
  it('waitlist: first come first served among entries whose window contains the slot and whose resource matches', () => {
    const e = (id: string, created: string, over: Partial<WaitEntry> = {}): WaitEntry => ({ id, patientSub: id, createdAt: T(created), windowFrom: T('2026-12-18T00:00:00Z'), windowTo: T('2026-12-18T23:59:00Z'), resourceId: null, status: 'WAITING', ...over });
    const slot = { resourceId: 'r1', startsAt: T('2026-12-18T09:00:00Z') };
    expect(nextWaiting([e('late', '2026-12-17T09:00:00Z'), e('first', '2026-12-17T08:00:00Z'), e('wrong', '2026-12-17T07:00:00Z', { resourceId: 'r2' }), e('offered', '2026-12-17T06:00:00Z', { status: 'OFFERED' }), e('outside', '2026-12-17T05:00:00Z', { windowTo: T('2026-12-18T08:00:00Z') })], slot)?.id).toBe('first');
    expect(nextWaiting([], slot)).toBeNull();
  });
});
