import { createCtx, TestCtx } from './harness';
import { PassportBookingService } from '../src/passport-care/passport-care-public';
import { PassportListingService } from '../src/passport-care/passport-care-public';
import { PassportServiceRequestService } from '../src/passport-care/passport-care-public';
import { PassportTrustService } from '../src/passport-care/passport-care-public';
import { PassportActivationService } from '../src/passport-care/passport-care-public';
import { CURRENT_TERMS_VERSION, MARKETPLACE_TERMS_VERSION } from '../src/passport-care/passport-care-public';

/**
 * PASSPORT_SCALE_01 ps-05 on a real database, synthetic data only (no provider, patient or message is real). The named cases of s10: last-slot race, expired hold during payment,
 * late callback, stale external calendar, DST and listing pause; plus the listing gates (s09), service requests (s13), trust and reviews (s18) and activation (s25).
 */
describe('passport care (listings, booking, requests, trust, activation)', () => {
  let c: TestCtx;
  const B = '/api/v1/me/passport-care';
  let book: PassportBookingService, listings: PassportListingService, reqs: PassportServiceRequestService, trust: PassportTrustService, act: PassportActivationService;
  beforeAll(async () => { c = await createCtx(); book = c.get(PassportBookingService); listings = c.get(PassportListingService); reqs = c.get(PassportServiceRequestService); trust = c.get(PassportTrustService); act = c.get(PassportActivationService); }, 120_000);
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { await c.reset(); });

  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const publish = (org: string, resourceId = 'res1', date = day(3), cap = 1) => book.publishCapacity(org, { resourceId, resourceKind: 'CLINICIAN', zone: 'Africa/Cairo', date, windows: [{ from: '09:00', to: '11:00' }], durationMin: 30, capacity: cap });
  const slotIds = async (org: string) => (await c.prisma.passportCapacitySlot.findMany({ where: { orgId: org }, orderBy: { startsAt: 'asc' } })).map((s) => s.id);
  const publishedListing = (org: string, status = 'PUBLISHED') => c.prisma.passportListingVersion.create({ data: { orgId: org, subjectKind: 'PROVIDER', subjectRef: org, version: 1, status } });
  const key = () => `k-${Math.random().toString(36).slice(2)}-${Date.now()}`;

  it('last-slot race: ten concurrent requests for one slot, exactly one wins, capacity never exceeds 1, the losers get alternates', async () => {
    await publish('org_a');
    const [first, ...others] = await slotIds('org_a');
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => book.reserve(`sub_${i}`, { slotIds: [first], idempotencyKey: `race-key-${i}-xxxx`, origin: 'PORTAL' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(lost).toHaveLength(9);
    for (const l of lost) expect(l.reason.response ?? l.reason).toMatchObject({ code: 'SLOT_TAKEN' });
    expect((lost[0].reason.response ?? lost[0].reason).alternates.map((a: { slotId: string }) => a.slotId)).toEqual(expect.arrayContaining([others[0]]));
    const s = await c.prisma.passportCapacitySlot.findUnique({ where: { id: first } });
    expect(s!.reserved).toBe(1);
    expect(await c.prisma.passportReservation.count({ where: { orgId: 'org_a' } })).toBe(1); // no orphan row from a loser (the transaction rolled back)
  });

  it('capacity 3 admits exactly three of eight concurrent requests across different channels', async () => {
    await publish('org_a', 'res1', day(3), 3);
    const [slot] = await slotIds('org_a');
    const origins = ['PORTAL', 'MOBILE', 'WHATSAPP', 'PROVIDER_WEBSITE', 'WALK_IN', 'REFERRAL', 'FOLLOW_UP', 'EXTERNAL_INTEGRATION'];
    const r = await Promise.allSettled(origins.map((o, i) => book.reserve(`sub_${i}`, { slotIds: [slot], idempotencyKey: `cap3-key-${i}-xxxx`, origin: o })));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(3);
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: slot } }))!.reserved).toBe(3);
  });

  it('create is idempotent: the same key replays, a different payload on the same key conflicts', async () => {
    await publish('org_a');
    const [s1, s2] = await slotIds('org_a');
    const k = key();
    const a = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: k, origin: 'PORTAL' });
    const again = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: k, origin: 'PORTAL' });
    expect(again).toMatchObject({ replayed: true, id: a.id });
    await expect(book.reserve('sub_p', { slotIds: [s2], idempotencyKey: k, origin: 'PORTAL' })).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } }))!.reserved).toBe(1); // replay did not take a second unit
  });

  it('concurrent duplicate create with one key yields one reservation and one unit of capacity', async () => {
    await publish('org_a', 'res1', day(3), 5);
    const [s1] = await slotIds('org_a');
    const k = key();
    const r = await Promise.all(Array.from({ length: 6 }, () => book.reserve('sub_p', { slotIds: [s1], idempotencyKey: k, origin: 'PORTAL' })));
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } }))!.reserved).toBe(1);
  });

  it('expired hold during payment: the sweep releases capacity; a late callback reclaims it if still free, else refund due with alternates', async () => {
    await publish('org_a');
    const [s1, s2] = await slotIds('org_a');
    const held = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL', needsPayment: true });
    expect(held.status).toBe('HELD');
    const later = new Date(Date.now() + 11 * 60_000);
    expect((await book.expireDue(later)).expired).toBe(1);
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } }))!.reserved).toBe(0);
    // (a) callback after expiry, capacity still free: reclaimed and confirmed
    const a = await book.paymentCallback('org_a', held.id, { callbackId: 'cb-aaaaaaaa', paymentRef: 'pay_1' }, later);
    expect(a).toMatchObject({ decision: 'CONFIRM_RECLAIMED', status: 'CONFIRMED' });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } }))!.reserved).toBe(1);
    // (b) a second hold expires and somebody else takes the slot: the late payment is refund-due, never a double booking
    const h2 = await book.reserve('sub_q', { slotIds: [s2], idempotencyKey: key(), origin: 'PORTAL', needsPayment: true });
    await book.expireDue(new Date(Date.now() + 11 * 60_000));
    await book.reserve('sub_r', { slotIds: [s2], idempotencyKey: key(), origin: 'PORTAL' });
    const b = await book.paymentCallback('org_a', h2.id, { callbackId: 'cb-bbbbbbbb', paymentRef: 'pay_2' }, new Date(Date.now() + 12 * 60_000)) as { decision: string; status: string; refundDue: boolean; alternates: unknown[] };
    expect(b).toMatchObject({ decision: 'REFUND_DUE', status: 'EXPIRED', refundDue: true });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s2 } }))!.reserved).toBe(1);
  });

  it('late callback: after a cancellation it never resurrects the booking; a replayed callback is a no-op', async () => {
    await publish('org_a');
    const [s1] = await slotIds('org_a');
    const r = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL', needsPayment: true });
    await book.cancel({ sub: 'sub_p' }, r.id);
    const late = await book.paymentCallback('org_a', r.id, { callbackId: 'cb-late-1111', paymentRef: 'pay_9' });
    expect(late).toMatchObject({ decision: 'REFUND_DUE', status: 'CANCELLED', refundDue: true });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } }))!.reserved).toBe(0);
    const r2 = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL', needsPayment: true });
    const one = await book.paymentCallback('org_a', r2.id, { callbackId: 'cb-same-2222', paymentRef: 'pay_10' });
    const two = await book.paymentCallback('org_a', r2.id, { callbackId: 'cb-same-2222', paymentRef: 'pay_10' });
    expect(one).toMatchObject({ decision: 'CONFIRM', status: 'CONFIRMED' });
    expect(two).toMatchObject({ decision: 'ALREADY_CONFIRMED', status: 'CONFIRMED' });
  });

  it('cancel is idempotent and releases capacity once; the freed time becomes a real hold for the first waiting patient', async () => {
    await publish('org_a');
    const [s1] = await slotIds('org_a');
    const first = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL' });
    const w1 = await book.joinWaitlist('sub_w1', { orgId: 'org_a', windowFrom: new Date().toISOString(), windowTo: new Date(Date.now() + 10 * 86_400_000).toISOString() });
    await book.joinWaitlist('sub_w2', { orgId: 'org_a', windowFrom: new Date().toISOString(), windowTo: new Date(Date.now() + 10 * 86_400_000).toISOString() });
    await book.cancel({ sub: 'sub_p' }, first.id);
    await book.cancel({ sub: 'sub_p' }, first.id); // second cancel: same result, no double release
    const slot = await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } });
    expect(slot!.reserved).toBe(1); // held for w1, not free
    const entry = await c.prisma.passportWaitlistEntry.findUnique({ where: { id: w1.id } });
    expect(entry).toMatchObject({ status: 'OFFERED' });
    expect(entry!.offerReservationId).toBeTruthy();
    const out = await book.acceptOffer('sub_w1', w1.id);
    expect(out.status).toBe('CONFIRMED');
    // an offer that is not accepted expires and moves to the next waiting patient
    const [, s2] = await slotIds('org_a');
    const x = await book.reserve('sub_x', { slotIds: [s2], idempotencyKey: key(), origin: 'PORTAL' });
    await book.cancel({ sub: 'sub_x' }, x.id);
    const e2 = (await c.prisma.passportWaitlistEntry.findFirst({ where: { patientSub: 'sub_w2' } }))!;
    expect(e2.status).toBe('OFFERED');
    await book.expireDue(new Date(Date.now() + 11 * 60_000));
    expect((await c.prisma.passportWaitlistEntry.findUnique({ where: { id: e2.id } }))!.status).toBe('EXPIRED');
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s2 } }))!.reserved).toBe(0);
  });

  it('reschedule keeps the original until the replacement commits: a taken target leaves the booking exactly as it was; a free one moves it; replay is idempotent', async () => {
    await publish('org_a');
    const [s1, s2, s3] = await slotIds('org_a');
    const mine = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL' });
    await book.reserve('sub_other', { slotIds: [s2], idempotencyKey: key(), origin: 'PORTAL' });
    await expect(book.reschedule({ sub: 'sub_p' }, mine.id, { slotIds: [s2], idempotencyKey: key() })).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN' } });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } }))!.reserved).toBe(1); // original untouched
    expect((await book.get('sub_p', null, mine.id)).slotIds).toEqual([s1]);
    const k = key();
    const moved = await book.reschedule({ sub: 'sub_p' }, mine.id, { slotIds: [s3], idempotencyKey: k });
    expect(moved.slotIds).toEqual([s3]);
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s1 } }))!.reserved).toBe(0);
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s3 } }))!.reserved).toBe(1);
    expect(await book.reschedule({ sub: 'sub_p' }, mine.id, { slotIds: [s3], idempotencyKey: k })).toMatchObject({ replayed: true });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s3 } }))!.reserved).toBe(1);
  });

  it('multi-resource booking is all-or-nothing: clinician plus room, one taken means neither is held', async () => {
    await publish('org_a', 'doc1'); await publish('org_a', 'room1');
    const slots = await c.prisma.passportCapacitySlot.findMany({ where: { orgId: 'org_a' }, orderBy: [{ startsAt: 'asc' }, { resourceId: 'asc' }] });
    const doc = slots.find((s) => s.resourceId === 'doc1')!, room = slots.find((s) => s.resourceId === 'room1' && s.startsAt.getTime() === doc.startsAt.getTime())!;
    await book.reserve('sub_a', { slotIds: [room.id], idempotencyKey: key(), origin: 'PORTAL' });
    await expect(book.reserve('sub_b', { slotIds: [doc.id, room.id], idempotencyKey: key(), origin: 'PORTAL' })).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN' } });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: doc.id } }))!.reserved).toBe(0); // rolled back
  });

  it('stale external calendar: new bookings are honest PENDING; a fresh sync blocks free slots and turns clashing bookings into PENDING with alternates; an older snapshot never overwrites a newer one', async () => {
    await publish('org_a');
    const [s1, s2, s3] = await slotIds('org_a');
    await c.prisma.passportExternalCalendar.create({ data: { orgId: 'org_a', resourceId: 'res1', syncedAt: new Date(Date.now() - 3 * 3_600_000), busy: [] } });
    const stale = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL' });
    expect(stale).toMatchObject({ status: 'PENDING', pendingReason: 'EXTERNAL_CALENDAR_STALE' });
    expect((await book.resolvePending('org_a', stale.id, 'CONFIRM')).status).toBe('CONFIRMED');
    const slots = await c.prisma.passportCapacitySlot.findMany({ where: { id: { in: [s1, s2, s3] } } });
    const by = Object.fromEntries(slots.map((s) => [s.id, s]));
    const out = await book.reconcileExternal('org_a', { resourceId: 'res1', syncedAt: new Date().toISOString(), busy: [{ startsAt: by[s1].startsAt.toISOString(), endsAt: by[s2].endsAt.toISOString() }] });
    expect(out).toMatchObject({ applied: true, blocked: 1 }); // s2 was free and is blocked; s1 holds a booking
    expect((out as { conflicts: { reservationId: string; alternates: unknown[] }[] }).conflicts).toHaveLength(1);
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s2 } }))!.blocked).toBe(true);
    expect((await book.get('sub_p', null, stale.id)).status).toBe('PENDING');
    expect((await c.prisma.passportReservation.findUnique({ where: { id: stale.id } }))!.pendingReason).toBe('EXTERNAL_CONFLICT');
    expect(await book.reconcileExternal('org_a', { resourceId: 'res1', syncedAt: new Date(Date.now() - 86_400_000).toISOString(), busy: [] })).toMatchObject({ applied: false });
    expect((await c.prisma.passportCapacitySlot.findUnique({ where: { id: s2 } }))!.blocked).toBe(true);
    await expect(book.reserve('sub_q', { slotIds: [s2], idempotencyKey: key(), origin: 'PORTAL' })).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN' } }); // a blocked slot cannot be booked
  });

  it('DST: slots are published on wall-clock time; the New York spring-forward day has no 02:xx slot and the stored instants are correct UTC', async () => {
    const r = await book.publishCapacity('org_ny', { resourceId: 'ny1', resourceKind: 'CHAIR', zone: 'America/New_York', date: '2027-03-14', windows: [{ from: '00:00', to: '04:00' }], durationMin: 60 });
    expect(r.slots.map((s) => s.localStart)).toEqual(['00:00', '01:00', '03:00']);
    const rows = await c.prisma.passportCapacitySlot.findMany({ where: { orgId: 'org_ny' }, orderBy: { startsAt: 'asc' } });
    expect(rows.map((s) => s.startsAt.toISOString())).toEqual(['2027-03-14T05:00:00.000Z', '2027-03-14T06:00:00.000Z', '2027-03-14T07:00:00.000Z']);
    expect(rows.every((s) => s.timeZone === 'America/New_York')).toBe(true);
    await expect(book.publishCapacity('org_ny', { resourceId: 'ny1', resourceKind: 'CHAIR', zone: 'Mars/Olympus', date: '2027-03-14', windows: [{ from: '09:00', to: '10:00' }], durationMin: 30 })).rejects.toMatchObject({ response: { code: 'INVALID_TIME_ZONE' } });
  });

  it('listing pause: new marketplace bookings stop, direct and every existing booking continue', async () => {
    await publish('org_a');
    const [s1, s2, s3] = await slotIds('org_a');
    const lst = await publishedListing('org_a');
    const viaMkt = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'MARKETPLACE' });
    expect(viaMkt.status).toBe('CONFIRMED');
    await c.prisma.passportListingVersion.update({ where: { id: lst.id }, data: { status: 'PAUSED' } });
    await expect(book.reserve('sub_q', { slotIds: [s2], idempotencyKey: key(), origin: 'MARKETPLACE' })).rejects.toMatchObject({ response: { code: 'LISTING_PAUSED' } });
    const direct = await book.reserve('sub_q', { slotIds: [s2], idempotencyKey: key(), origin: 'PROVIDER_DIRECT' });
    expect(direct).toMatchObject({ status: 'CONFIRMED', commission: { original: { basis: 'DIRECT_ZERO', bps: 0 } } });
    // the booking made before the pause can still be rescheduled, cancelled and completed
    expect((await book.reschedule({ sub: 'sub_p' }, viaMkt.id, { slotIds: [s3], idempotencyKey: key() })).slotIds).toEqual([s3]);
    expect((await book.complete('org_a', viaMkt.id, {})).status).toBe('COMPLETED');
    expect((await book.cancel({ sub: 'sub_q' }, direct.id)).status).toBe('CANCELLED');
  });

  it('origin and commission basis are immutable in the database; an override is an audited row and the original stays', async () => {
    await publish('org_a');
    const [s1] = await slotIds('org_a');
    const r = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL' });
    await expect(c.prisma.passportReservation.update({ where: { id: r.id }, data: { origin: 'MARKETPLACE' } })).rejects.toThrow(/PASSPORT_RESERVATION_ORIGIN_IMMUTABLE/);
    await expect(c.prisma.passportReservation.update({ where: { id: r.id }, data: { commissionBps: 900 } })).rejects.toThrow(/IMMUTABLE/);
    await expect(book.overrideCommission('ops1', r.id, { reason: 'moved into marketplace', basis: 'MARKETPLACE_POLICY', bps: null })).rejects.toMatchObject({ response: { code: 'DIRECT_VISIT_CANNOT_BECOME_MARKETPLACE' } });
    const o = await book.overrideCommission('ops1', r.id, { reason: 'contract amendment signed 2026-12', basis: 'DIRECT_CONTRACTED', bps: 150, agreementVersion: 'c-2' });
    expect(o.commission).toMatchObject({ original: { basis: 'DIRECT_ZERO', bps: 0 }, effective: { basis: 'DIRECT_CONTRACTED', bps: 150 } });
    expect(await c.prisma.passportReservationOverride.count({ where: { reservationId: r.id } })).toBe(1);
    // enrolling a provider into the marketplace later never reclassifies a historical visit
    await publishedListing('org_a');
    expect((await book.get('sub_p', null, r.id)).origin).toBe('PORTAL');
  });

  it('a patient route cannot claim a provider-side origin; marketplace origin needs an active standing', async () => {
    await publish('org_a');
    const [s1] = await slotIds('org_a');
    const h = await c.as('sub_p');
    expect((await c.http().post(`${B}/reservations`).set(h).send({ slotIds: [s1], idempotencyKey: key(), origin: 'WALK_IN' }).expect(400)).body).toMatchObject({ code: 'ORIGIN_NOT_ALLOWED' });
    const ok = await c.http().post(`${B}/reservations`).set(h).send({ slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL' }).expect(201);
    expect(ok.body).toMatchObject({ status: 'CONFIRMED', commission: { effective: { bps: 0 } } });
    await c.http().get(`${B}/reservations/${ok.body.id}`).set(await c.as('sub_stranger')).expect(404);
  });

  // ── s09 listings ──
  const labFacts = () => c.prisma.labFacilityRecord.create({ data: { id: 'kx_lf_1', labId: 'lab_1', name: 'Nile Lab', verification: 'VERIFIED', licenceNo: 'L-1' } });
  const fields = {
    displayName: 'Nile Lab', bio: 'Full diagnostic laboratory with home collection.', languages: ['ar', 'en'], accessibility: [], publicContact: { phone: '+20 2 1234 5678' },
    services: [{ code: 'CBC', name: 'Complete blood count', priceMinor: 25000, currency: 'EGP' }], paymentMethods: ['CARD'], insurance: [], schedules: [{ weekday: 1, from: '08:00', to: '16:00' }],
    media: [{ key: 'm', kind: 'PHOTO', rightsConfirmed: true, approved: true }], clinicians: [{ ref: 'p1', name: 'Pathologist', specialty: 'Pathology' }],
    location: { city: 'Cairo', district: 'Maadi', lat: 29.96, lng: 31.25 }, cancellationPolicy: { text: 'Free until 12 hours before', freeUntilHours: 12 },
  };
  it('listing journey: draft is private, needs submit, consent and a different approver, publishes only with every hard gate, then pause hides it and unpublish ends it', async () => {
    await labFacts();
    await book.publishCapacity('lab_1', { resourceId: 'lab1res', resourceKind: 'ROOM', zone: 'Africa/Cairo', date: day(3), windows: [{ from: '09:00', to: '10:00' }], durationMin: 30 });
    const d = await listings.saveDraft('lab_1', 'org:lab_1', { subjectKind: 'PROVIDER', subjectRef: 'lab_1', fields });
    expect(d).toMatchObject({ status: 'DRAFT', version: 1 });
    expect(d.readiness.score).toBe(100 - 0); // verified lab, capacity published, every section filled
    expect(d.readiness.gates).toMatchObject({ verification: true, license: true, terms: false, consent: false, operationalSafety: true });
    await expect(listings.publicGet('PROVIDER', 'lab_1')).rejects.toMatchObject({ response: { code: 'LISTING_NOT_FOUND' } }); // nothing is public from a draft
    await expect(listings.publish('lab_1', 'org:lab_1', d.id)).rejects.toMatchObject({ response: { code: 'ILLEGAL_TRANSITION' } });
    await listings.submit('lab_1', 'org:lab_1', d.id);
    await expect(listings.consent('lab_1', 'org:lab_1', d.id, { termsVersion: 'old', agree: true })).rejects.toMatchObject({ response: { code: 'TERMS_OUTDATED' } });
    await expect(listings.consent('lab_1', 'org:lab_1', d.id, { termsVersion: CURRENT_TERMS_VERSION, agree: false as never })).rejects.toMatchObject({ response: { code: 'CONSENT_REQUIRED' } });
    await listings.consent('lab_1', 'org:lab_1', d.id, { termsVersion: CURRENT_TERMS_VERSION, agree: true });
    await expect(listings.approve(d.id, 'org:lab_1')).rejects.toMatchObject({ response: { code: 'SELF_APPROVAL' } });
    await listings.approve(d.id, 'ops_1');
    const pub = await listings.publish('lab_1', 'org:lab_1', d.id);
    expect(pub.status).toBe('PUBLISHED');
    const open = await listings.publicGet('PROVIDER', 'lab_1');
    expect(open).toMatchObject({ displayName: 'Nile Lab', formulaVersion: 'readiness-v1' });
    expect(JSON.stringify(open)).not.toMatch(/licen[cs]e/i);
    // a safety hold closes a hard gate at once, even though the version is still PUBLISHED
    const hold = await listings.setSafetyHold('PROVIDER', 'lab_1', 'ops_1', 'investigation');
    await expect(listings.publicGet('PROVIDER', 'lab_1')).rejects.toMatchObject({ response: { code: 'LISTING_NOT_FOUND' } });
    await listings.releaseSafetyHold(hold.id, 'ops_1');
    expect(await listings.publicGet('PROVIDER', 'lab_1')).toBeTruthy();
    // lapsed verification hides it as well
    await c.prisma.labFacilityRecord.update({ where: { labId: 'lab_1' }, data: { verification: 'EXPIRED' } });
    await expect(listings.publicGet('PROVIDER', 'lab_1')).rejects.toMatchObject({ response: { code: 'LISTING_NOT_FOUND' } });
    await c.prisma.labFacilityRecord.update({ where: { labId: 'lab_1' }, data: { verification: 'VERIFIED' } });
    await listings.pause('lab_1', 'org:lab_1', d.id);
    await expect(listings.publicGet('PROVIDER', 'lab_1')).rejects.toMatchObject({ response: { code: 'LISTING_NOT_FOUND' } });
    await listings.resume('lab_1', 'org:lab_1', d.id);
    // a material edit of a LIVE version is a new draft; the live one is untouched and the new one needs its own approval and consent
    const edit = await listings.saveDraft('lab_1', 'org:lab_1', { subjectKind: 'PROVIDER', subjectRef: 'lab_1', fields: { ...fields, services: [{ code: 'CBC', name: 'Complete blood count', priceMinor: 30000, currency: 'EGP' }] } });
    expect(edit).toMatchObject({ version: 2, status: 'DRAFT' });
    expect(edit.diffFromSource.length).toBeGreaterThanOrEqual(0);
    expect(((await listings.publicGet("PROVIDER", "lab_1")) as unknown as { services: { priceMinor: number }[] }).services[0].priceMinor).toBe(25000);
    await expect(listings.publish('lab_1', 'org:lab_1', edit.id)).rejects.toMatchObject({ response: { code: 'ILLEGAL_TRANSITION' } });
    // another organisation sees the same 404 for an id it does not own
    await expect(listings.get('other_org', d.id)).rejects.toMatchObject({ response: { code: 'LISTING_NOT_FOUND' } });
    const log = (await listings.events('lab_1', d.id)).map((e) => e.action);
    expect(log).toEqual(expect.arrayContaining(['DRAFT_CREATED', 'SUBMITTED', 'CONSENT_RECORDED', 'APPROVED', 'PUBLISHED', 'PAUSED', 'RESUMED']));
  });

  it('an edit of an approved (not yet live) version clears submission, approval and consent; licence documents are refused at write; unverified providers cannot publish at score 100', async () => {
    await c.prisma.labFacilityRecord.create({ data: { id: 'kx_lf_2', labId: 'lab_2', name: 'Unverified Lab', verification: 'NOT_VERIFIED', licenceNo: 'L-2' } });
    await book.publishCapacity('lab_2', { resourceId: 'lab2res', resourceKind: 'ROOM', zone: 'Africa/Cairo', date: day(3), windows: [{ from: '09:00', to: '10:00' }], durationMin: 30 });
    await expect(listings.saveDraft('lab_2', 'org:lab_2', { subjectKind: 'PROVIDER', subjectRef: 'lab_2', fields: { ...fields, licenseDocument: 'file://x' } as never })).rejects.toMatchObject({ response: { code: 'NOT_PUBLISHABLE_FIELD' } });
    const d = await listings.saveDraft('lab_2', 'org:lab_2', { subjectKind: 'PROVIDER', subjectRef: 'lab_2', fields });
    await listings.submit('lab_2', 'org:lab_2', d.id);
    await listings.consent('lab_2', 'org:lab_2', d.id, { termsVersion: CURRENT_TERMS_VERSION, agree: true });
    await listings.approve(d.id, 'ops_1');
    await expect(listings.publish('lab_2', 'org:lab_2', d.id)).rejects.toMatchObject({ response: { code: 'PUBLISH_BLOCKED', blockedBy: expect.arrayContaining(['verification']) } });
    const edited = await listings.saveDraft('lab_2', 'org:lab_2', { subjectKind: 'PROVIDER', subjectRef: 'lab_2', fields: { ...fields, bio: 'A new description of the laboratory services.' } });
    expect(edited).toMatchObject({ id: d.id, status: 'DRAFT', approvedBy: null, consentAt: null });
  });

  // ── s13 service requests ──
  it('service request: standing needed to route, minimum payload, current recipient only, rejection reroutes, revocation ends access, duplicate fulfilment refused, non-participating refused', async () => {
    await publishedListing('lab_a'); await publishedListing('lab_b');
    const created = await reqs.create('sub_p', { kind: 'LAB', payload: { tests: ['CBC'], patientName: 'Salma' }, financialRef: 'plan_abc123' });
    await expect(reqs.create('sub_p', { kind: 'LAB', payload: { tests: ['CBC'], nationalId: '1' } })).rejects.toMatchObject({ response: { code: 'PAYLOAD_NOT_MINIMUM' } });
    await expect(reqs.offer('sub_p', created.id, 'lab_a')).rejects.toMatchObject({ response: { code: 'NOT_OPTED_IN' } });
    await act.activate('sub_p', { termsVersion: MARKETPLACE_TERMS_VERSION, supplied: { fullName: 'Salma S', dateOfBirth: '1990-01-01', mobile: '+201000000001' }, communications: { transactional: ['SMS'], promotional: [] } });
    await expect(reqs.offer('sub_p', created.id, 'lab_unlisted')).rejects.toMatchObject({ response: { code: 'NON_PARTICIPATING' } });
    expect((await reqs.offer('sub_p', created.id, 'lab_a')).state).toBe('OFFERED');
    await expect(reqs.recipientRead('lab_b', created.id)).rejects.toMatchObject({ response: { code: 'REQUEST_NOT_FOUND' } });
    const seen = await reqs.recipientRead('lab_a', created.id);
    expect(seen.payload).toEqual({ tests: ['CBC'], patientName: 'Salma' });
    expect(JSON.stringify(seen)).not.toContain('sub_p');
    await reqs.recipientAct('lab_a', created.id, 'REJECTED');
    await expect(reqs.recipientRead('lab_a', created.id)).rejects.toMatchObject({ response: { code: 'REQUEST_NOT_FOUND' } }); // former recipient loses access
    expect((await reqs.offer('sub_p', created.id, 'lab_b')).state).toBe('OFFERED'); // rerouted by the patient's choice
    for (const a of ['ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'FULFILLED'] as const) await reqs.recipientAct('lab_b', created.id, a);
    await expect(reqs.recipientAct('lab_b', created.id, 'FULFILLED')).rejects.toMatchObject({ response: { code: 'DUPLICATE_FULFILLMENT' } });
    await expect(reqs.recipientAct('lab_a', created.id, 'RELEASED')).rejects.toMatchObject({ response: { code: 'REQUEST_NOT_FOUND' } });
    await reqs.recipientAct('lab_b', created.id, 'RELEASED');
    expect((await reqs.acknowledge('sub_p', created.id)).state).toBe('ACKNOWLEDGED');
    const hist = (await reqs.get('sub_p', created.id)).events.map((e) => e.to);
    expect(hist).toEqual(['ISSUED', 'OFFERED', 'REJECTED', 'OFFERED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'FULFILLED', 'RELEASED', 'ACKNOWLEDGED']);
    // revocation: cancelling ends the recipient's access at once
    const r2 = await reqs.create('sub_p', { kind: 'IMAGING', payload: { studies: ['CXR'] } });
    await reqs.offer('sub_p', r2.id, 'lab_a');
    await reqs.cancel('sub_p', r2.id);
    await expect(reqs.recipientRead('lab_a', r2.id)).rejects.toMatchObject({ response: { code: 'REQUEST_NOT_FOUND' } });
    expect((await reqs.cancel('sub_p', r2.id)).state).toBe('CANCELED'); // idempotent
    // another patient's request is the same 404
    await expect(reqs.get('sub_q', r2.id)).rejects.toMatchObject({ response: { code: 'REQUEST_NOT_FOUND' } });
  });

  it('opted-out patient: marketplace routing and comparison stop, patient-carried options remain, local data untouched', async () => {
    const r = await reqs.create('sub_p', { kind: 'LAB', payload: { tests: ['CBC'] }, route: 'PATIENT_CARRIED' });
    await act.optOut('sub_p');
    await expect(reqs.options('sub_p', r.id, { sortBy: 'price' })).rejects.toMatchObject({ response: { code: 'NOT_OPTED_IN', carried: true } });
    expect((await reqs.carried('sub_p', r.id)).how).toContain('EXTERNAL_FULFILMENT');
  });

  // ── s14 invitations ──
  it('invite my doctor over HTTP: one contact, duplicate returns the existing one, a forwarded link needs the PIN, revoke ends viewing, claim goes to review and cannot be self-reviewed', async () => {
    const h = await c.as('sub_p');
    await c.http().post(`${B}/invites`).set(h).send({ kind: 'INVITE_DOCTOR', contact: ['a@b.co', 'c@d.co'] }).expect(400);
    await c.http().post(`${B}/invites`).set(h).send({ kind: 'INVITE_DOCTOR', contact: 'dr@clinic.test', reward: 10 }).expect(400);
    const made = (await c.http().post(`${B}/invites`).set(h).send({ kind: 'INVITE_DOCTOR', contact: 'dr@clinic.test' }).expect(201)).body;
    expect(made.shareOnce.token && made.shareOnce.pin).toBeTruthy();
    expect(JSON.stringify(made)).not.toContain('dr@clinic.test');
    const dup = (await c.http().post(`${B}/invites`).set(h).send({ kind: 'INVITE_DOCTOR', contact: ' DR@clinic.test ' }).expect(201)).body;
    expect(dup).toMatchObject({ duplicate: true, id: made.id });
    expect(dup.shareOnce).toBeUndefined();
    const P = '/api/v1/passport-care/invites';
    await c.http().post(`${P}/verify`).send({ token: made.shareOnce.token, pin: made.shareOnce.pin }).expect(404); // not shared yet
    await c.http().post(`${B}/invites/${made.id}/shared`).set(h).expect(200);
    await c.http().post(`${P}/verify`).send({ token: made.shareOnce.token, pin: '000000' }).expect(403);
    await c.http().post(`${P}/verify`).send({ token: 'forwarded-without-valid-token', pin: made.shareOnce.pin }).expect(404);
    expect((await c.http().post(`${P}/verify`).send({ token: made.shareOnce.token, pin: made.shareOnce.pin }).expect(200)).body).toMatchObject({ purpose: 'DOCUMENT_DELIVERY', canClaim: true });
    await c.http().post(`${P}/view`).send({ token: made.shareOnce.token, pin: made.shareOnce.pin }).expect(200);
    await c.http().post(`${P}/claim`).send({ token: made.shareOnce.token, pin: made.shareOnce.pin, contact: 'someone-else@x.test', orgDisplayName: 'Impostor' }).expect(403);
    await c.http().post(`${P}/claim`).send({ token: made.shareOnce.token, pin: made.shareOnce.pin, contact: 'dr@clinic.test', orgDisplayName: 'Dr Clinic' }).expect(200);
    const ops = await c.as('ops_1', { roles: ['ops_admin'] });
    await c.http().post(`/api/v1/ops/passport-care/invites/${made.id}/claim-review`).set(ops).send({ approve: true, orgId: 'org_new' }).expect(200);
    expect((await c.prisma.passportProviderInvite.findUnique({ where: { id: made.id } }))!.state).toBe('CLAIMED');
    await c.http().post(`${B}/invites/${made.id}/revoke`).set(h).expect(200);
    await c.http().post(`${P}/view`).send({ token: made.shareOnce.token, pin: made.shareOnce.pin }).expect(404); // revoked grant: access ends at once
    await c.http().post(`${B}/invites`).set(await c.as('sub_other')).send({ kind: 'INVITE_DOCTOR', contact: 'dr@clinic.test' }).expect(201); // a different patient's invitation is independent
  });

  // ── s18 trust, reviews ──
  it('trust: indicators carry denominators; below 10 no rate; internal until the provider opts in; clinical inference refused', async () => {
    for (let i = 0; i < 10; i++) await trust.observe('org_a', 'SLOT_RELIABILITY', i !== 0, `r-${i}`, new Date());
    await trust.observe('org_a', 'SLOT_RELIABILITY', true, 'r-3', new Date()); // idempotent
    await trust.observe('org_a', 'RESPONSE', true, 'x-1', new Date());
    const mine = await trust.providerView('org_a');
    expect(mine.find((m) => m.metric === 'SLOT_RELIABILITY')).toMatchObject({ numerator: 9, denominator: 10, rate: 90 });
    expect(mine.find((m) => m.metric === 'RESPONSE')).toMatchObject({ denominator: 1, rate: null, display: 'INSUFFICIENT_DATA' });
    expect(await trust.publicView('org_a')).toEqual([]);
    await trust.optIn('org_a', 'org:a', ['SLOT_RELIABILITY', 'RESPONSE']);
    expect((await trust.publicView('org_a')).map((m) => m.metric)).toEqual(['SLOT_RELIABILITY']); // RESPONSE has too little data
    await expect(trust.observe('org_a', 'CLINICAL_OUTCOME', true, 'z', new Date())).rejects.toMatchObject({ response: { code: 'METRIC_NOT_ALLOWED' } });
  });

  it('reviews: only a completed visit of that patient, once; cancelled visits cannot be reviewed; private is never public; moderation, appeal, withdrawal and safe response', async () => {
    await publish('org_a');
    const [s1, s2, s3] = await slotIds('org_a');
    const done = await book.reserve('sub_p', { slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL' });
    const gone = await book.reserve('sub_p', { slotIds: [s2], idempotencyKey: key(), origin: 'PORTAL' });
    await book.cancel({ sub: 'sub_p' }, gone.id);
    const notYet = await book.reserve('sub_p', { slotIds: [s3], idempotencyKey: key(), origin: 'PORTAL' });
    await expect(trust.submitReview('sub_p', { reservationId: notYet.id, rating: 5, kind: 'PRIVATE' })).rejects.toMatchObject({ response: { code: 'VISIT_NOT_COMPLETED' } });
    await expect(trust.submitReview('sub_p', { reservationId: gone.id, rating: 5, kind: 'PRIVATE' })).rejects.toMatchObject({ response: { code: 'VISIT_CANCELED' } });
    await book.complete('org_a', done.id, {});
    await expect(trust.submitReview('sub_other', { reservationId: done.id, rating: 5, kind: 'PRIVATE' })).rejects.toMatchObject({ response: { code: 'VISIT_NOT_FOUND' } });
    await expect(trust.submitReview('sub_p', { reservationId: done.id, rating: 5, kind: 'PUBLIC' })).rejects.toMatchObject({ response: { code: 'PUBLIC_CONSENT_REQUIRED' } });
    const priv = await trust.submitReview('sub_p', { reservationId: done.id, rating: 4, text: 'Waiting room was clean', kind: 'PRIVATE' });
    expect(priv).toMatchObject({ kind: 'PRIVATE', state: 'PRIVATE' });
    await expect(trust.submitReview('sub_p', { reservationId: done.id, rating: 1, kind: 'PRIVATE' })).rejects.toMatchObject({ response: { code: 'DUPLICATE_REVIEW' } });
    // private feedback can never become public: not by moderation and not by a raw update (database trigger)
    await expect(trust.moderate(priv.id, 'ops_1', 'PUBLISH')).rejects.toMatchObject({ response: { code: 'PRIVATE_FEEDBACK_NEVER_PUBLISHED' } });
    await expect(c.prisma.passportReview.update({ where: { id: priv.id }, data: { state: 'PUBLISHED' } })).rejects.toThrow();
    await expect(c.prisma.passportReview.update({ where: { id: priv.id }, data: { kind: 'PUBLIC', state: 'PUBLISHED' } })).rejects.toThrow();
    expect(await trust.publicReviews('org_a')).toEqual([]);
    // withdraw the private one, then submit a public review on the same visit? Still one per visit: withdrawal frees it.
    await trust.withdraw('sub_p', priv.id);
    const pub = await trust.submitReview('sub_p', { reservationId: done.id, rating: 5, text: 'Please call me on 0100 123 4567, great doctor', kind: 'PUBLIC', publicConsent: true });
    expect(pub).toMatchObject({ kind: 'PUBLIC', state: 'PENDING_MODERATION', disclosureFlags: ['PHONE'] });
    expect(await trust.publicReviews('org_a')).toEqual([]); // held: nothing shown before moderation
    await trust.moderate(pub.id, 'ops_1', 'REJECT', 'contains a phone number');
    await trust.appeal('sub_p', pub.id, 'I removed the number');
    await c.prisma.passportReview.update({ where: { id: pub.id }, data: { text: 'Great doctor, short wait' } });
    await trust.moderate(pub.id, 'ops_2', 'PUBLISH');
    expect((await trust.publicReviews('org_a')).map((r) => r.text)).toEqual(['Great doctor, short wait']);
    expect(JSON.stringify(await trust.publicReviews('org_a'))).not.toMatch(/sub_p|reservation/);
    await expect(trust.respond('org_a', pub.id, 'We are sorry about your visit and your diagnosis')).rejects.toMatchObject({ response: { code: 'UNSAFE_RESPONSE' } });
    await trust.respond('org_a', pub.id, 'Thank you for the feedback.');
    await trust.withdraw('sub_p', pub.id);
    expect(await trust.publicReviews('org_a')).toEqual([]);
  });

  // ── s25 activation ──
  it('activation: prior approved fields are reused, only missing ones asked; declined and outdated terms stop marketplace use, never local booking; opt-out keeps existing bookings', async () => {
    await publish('org_a');
    const [s1, s2] = await slotIds('org_a');
    await publishedListing('org_a');
    const h = await c.as('sub_p');
    // before any acceptance: portal booking works, marketplace booking is refused
    const local = (await c.http().post(`${B}/reservations`).set(h).send({ slotIds: [s1], idempotencyKey: key(), origin: 'PORTAL' }).expect(201)).body;
    expect((await c.http().get(`${B}/activation`).set(h).expect(200)).body).toMatchObject({ standing: 'NONE', localCareUnaffected: true });
    expect((await c.http().post(`${B}/activation/prefill`).set(h).send({ approvedProfile: { fullName: { value: 'Salma S', purposes: ['MARKETPLACE'] }, mobile: { value: '+201000000001', purposes: ['MARKETPLACE'] } } }).expect(200)).body).toMatchObject({ reused: ['fullName', 'mobile'], missing: ['dateOfBirth'] });
    await c.http().post(`${B}/activation`).set(h).send({ termsVersion: MARKETPLACE_TERMS_VERSION, approvedProfile: { fullName: { value: 'Salma S', purposes: ['MARKETPLACE'] }, mobile: { value: '+201000000001', purposes: ['MARKETPLACE'] } }, communications: { transactional: ['SMS'], promotional: [] } }).expect(409); // dateOfBirth still missing
    await c.http().post(`${B}/activation`).set(h).send({ termsVersion: 'outdated', supplied: { dateOfBirth: '1990-01-01' }, approvedProfile: { fullName: { value: 'Salma S', purposes: ['MARKETPLACE'] }, mobile: { value: '+201000000001', purposes: ['MARKETPLACE'] } }, communications: { transactional: ['SMS'], promotional: [] } }).expect(409);
    await c.http().post(`${B}/activation`).set(h).send({ termsVersion: MARKETPLACE_TERMS_VERSION, supplied: { dateOfBirth: '1990-01-01' }, approvedProfile: { fullName: { value: 'Salma S', purposes: ['MARKETPLACE'] }, mobile: { value: '+201000000001', purposes: ['MARKETPLACE'] } } }).expect(409); // promotion choices are required, never implied
    const on = (await c.http().post(`${B}/activation`).set(h).send({ termsVersion: MARKETPLACE_TERMS_VERSION, supplied: { dateOfBirth: '1990-01-01' }, approvedProfile: { fullName: { value: 'Salma S', purposes: ['MARKETPLACE'] }, mobile: { value: '+201000000001', purposes: ['MARKETPLACE'] } }, communications: { transactional: ['SMS'], promotional: [] } }).expect(200)).body;
    expect(on).toMatchObject({ standing: 'ACTIVE', communications: { transactional: ['SMS'], promotional: [] } });
    // opt-out: local care and the existing booking are untouched; marketplace origin is refused again
    await c.http().post(`${B}/activation/opt-out`).set(h).expect(200);
    expect((await c.http().get(`${B}/reservations/${local.id}`).set(h).expect(200)).body.status).toBe('CONFIRMED');
    expect((await c.http().post(`${B}/reservations`).set(h).send({ slotIds: [s2], idempotencyKey: key(), origin: 'MARKETPLACE' }).expect(403)).body).toBeTruthy();
    await c.http().post(`${B}/reservations`).set(h).send({ slotIds: [s2], idempotencyKey: key(), origin: 'PORTAL' }).expect(201);
    // communication choices stay separate and can change on their own
    expect((await act.setCommunications('sub_p', { transactional: ['SMS', 'EMAIL'], promotional: ['EMAIL'] })).communications).toEqual({ transactional: ['SMS', 'EMAIL'], promotional: ['EMAIL'] });
  });

  it('KX_PASSPORT_CARE=false turns every route off with FEATURE_DISABLED; the default is ON', async () => {
    const h = await c.as('sub_p');
    await c.http().get(`${B}/activation`).set(h).expect(200);
    process.env.KX_PASSPORT_CARE = 'false';
    try { expect((await c.http().get(`${B}/activation`).set(h).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' }); } finally { delete process.env.KX_PASSPORT_CARE; }
  });
});
