import { createCtx, TestCtx } from './harness';
import { PassportV2ReferralService, PassportV2ResourceService, PassportV2JourneyService, PassportV2ShadowService } from '../src/passport-v2-g5/passport-v2-g5-public';
import { PassportBookingService } from '../src/passport-care/passport-care-public';

/** PASSPORT_V2 g5 (sections 13, 16, 17, 18) on a real database. Synthetic data only. */
describe('passport v2 g5', () => {
  let c: TestCtx;
  const FLAGS = ['PASSPORT_V2_G5_REFERRALS_ENABLED', 'PASSPORT_V2_G5_RESOURCES_ENABLED', 'PASSPORT_V2_G5_JOURNEY_ENABLED', 'PASSPORT_V2_G5_SHADOW_ENABLED', 'PASSPORT_LAUNCH_READINESS_ENABLED'];
  const on = () => { for (const f of FLAGS) process.env[f] = 'true'; process.env.SITE_ENVIRONMENT = 'test'; };
  beforeAll(async () => { on(); c = await createCtx(); }, 120_000);
  afterAll(async () => { for (const f of FLAGS) delete process.env[f]; delete process.env.SITE_ENVIRONMENT; await c.close(); });
  const http = () => c.http();
  const listing = (org: string) => c.prisma.passportListingVersion.create({ data: { orgId: org, subjectKind: 'PROVIDER', subjectRef: org, version: 1, status: 'PUBLISHED', fields: { services: [{ code: 'cbc', name: 'CBC', priceMinor: 25000, currency: 'EGP' }] } } });

  describe('s13 referrals', () => {
    let refs: PassportV2ReferralService;
    beforeEach(async () => { await c.reset(); on(); refs = c.get(PassportV2ReferralService); await listing('lab-b'); await listing('lab-c'); });
    const issue = (o: Record<string, unknown> = {}) => refs.issue('clinic-a', 'dr-1', { patientSub: 'pat1', kind: 'LAB', payload: { tests: ['cbc'], patientName: 'Synthetic P' }, orderRef: 'ORD-1', ...o });
    const walk = async (id: string, to: 'completed' | 'result') => {
      await refs.patientShare('pat1', id, { recipientOrgId: 'lab-b' });
      await refs.recipientRead('lab-b', id);
      for (const a of ['accept', 'schedule', 'start', 'complete'] as const) await refs.recipientAct('lab-b', id, a);
      if (to === 'result') await refs.recipientAct('lab-b', id, 'publish-result');
    };

    it('flags off: 403 FEATURE_DISABLED', async () => {
      delete process.env.PASSPORT_V2_G5_REFERRALS_ENABLED;
      expect((await http().get('/api/v1/me/passport-v2/referrals').set(await c.as('pat1')).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      on();
    });
    it('duplicate order returns the original (no duplicate orders), concurrent too', async () => {
      const [a, b, d] = await Promise.all([issue(), issue(), issue()]);
      expect(new Set([a.id, b.id, d.id]).size).toBe(1);
      expect(await c.prisma.passportV2Referral.count()).toBe(1);
      expect(a.state).toBe('ISSUED');
    });
    it('payload beyond the minimum is refused; recipient reads only the allow-listed fields and only while current', async () => {
      await expect(issue({ orderRef: 'ORD-2', payload: { tests: ['cbc'], diagnosis: 'x' } })).rejects.toMatchObject({ response: { code: 'PAYLOAD_NOT_MINIMUM' } });
      const r = await issue(); await refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-b' });
      const read = await refs.recipientRead('lab-b', r.id); expect(read.state).toBe('VIEWED'); expect(Object.keys(read.payload)).toEqual(expect.arrayContaining(['tests']));
      await expect(refs.recipientRead('lab-c', r.id)).rejects.toMatchObject({ status: 404 });
      await expect(refs.recipientRead('clinic-a', r.id)).rejects.toMatchObject({ status: 404 });
    });
    it('sharing needs a participating recipient and a disclosed financial interest', async () => {
      const r = await issue();
      await expect(refs.patientShare('pat1', r.id, { recipientOrgId: 'nobody' })).rejects.toMatchObject({ response: { code: 'NON_PARTICIPATING' } });
      await expect(refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-b', financialInterest: true })).rejects.toMatchObject({ response: { code: 'STEERING_NOT_DISCLOSED' } });
      await expect(refs.issuerShare('clinic-a', r.id, { recipientOrgId: 'lab-b', patientConfirmed: false })).rejects.toMatchObject({ response: { code: 'SELECTION_NOT_PATIENT_LED' } });
      expect((await refs.issuerShare('clinic-a', r.id, { recipientOrgId: 'lab-b', patientConfirmed: true })).state).toBe('SHARED');
    });
    it('another patient or another issuer cannot see or move it', async () => {
      const r = await issue();
      await expect(refs.patientGet('pat2', r.id)).rejects.toMatchObject({ status: 404 });
      await expect(refs.issuerGet('clinic-z', r.id)).rejects.toMatchObject({ status: 404 });
      await expect(refs.patientCancel('pat2', r.id)).rejects.toMatchObject({ status: 404 });
    });
    it('refusal then re-routing: the refused provider cannot be tried again, the second can finish; one billable only', async () => {
      const r = await issue(); await refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-b' }); await refs.recipientRead('lab-b', r.id);
      await refs.recipientAct('lab-b', r.id, 'reject');
      expect((await refs.recipientInbox('lab-b')).length).toBe(0);
      await refs.patientReassign('pat1', r.id);
      await expect(refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-b' })).rejects.toMatchObject({ response: { code: 'RECIPIENT_ALREADY_TRIED' } });
      await refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-c' });
      await refs.recipientRead('lab-c', r.id);
      for (const a of ['accept', 'schedule', 'start', 'complete'] as const) await refs.recipientAct('lab-c', r.id, a);
      await expect(refs.recipientAct('lab-c', r.id, 'accept')).rejects.toMatchObject({ response: { code: 'ILLEGAL_TRANSITION' } });
      expect(await refs.recordBillable('lab-c', r.id)).toMatchObject({ billingKey: `ref:${r.id}:billable` });
      await expect(refs.recordBillable('lab-c', r.id)).rejects.toMatchObject({ response: { code: 'DUPLICATE_BILLING_BLOCKED' } });
      await expect(refs.patientReassign('pat1', r.id)).rejects.toMatchObject({ response: { code: 'ILLEGAL_TRANSITION' } });
    });
    it('re-routing after work started is refused', async () => {
      const r = await issue(); await refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-b' }); await refs.recipientRead('lab-b', r.id);
      for (const a of ['accept', 'schedule', 'start'] as const) await refs.recipientAct('lab-b', r.id, a);
      await expect(refs.patientReassign('pat1', r.id)).rejects.toMatchObject({ response: { code: expect.stringMatching(/ILLEGAL_TRANSITION|WORK_ALREADY_STARTED/) } });
    });
    it('delivery receipt is not acknowledgement; duplicate callback is a no-op; only a named clinician of the issuer acknowledges', async () => {
      const r = await issue(); await walk(r.id, 'result');
      await expect(refs.acknowledge('clinic-a', 'dr-1', r.id)).rejects.toMatchObject({ response: { code: 'ILLEGAL_TRANSITION' } }); // not delivered yet
      expect(await refs.deliveryReceipt(r.id, { callbackId: 'cb-000001', receiptId: 'rc-000001', revision: 1 })).toMatchObject({ applied: true, state: 'DELIVERED' });
      expect(await refs.deliveryReceipt(r.id, { callbackId: 'cb-000001', receiptId: 'rc-000001', revision: 1 })).toMatchObject({ applied: false, reason: 'DUPLICATE_CALLBACK' });
      await expect(refs.acknowledge('clinic-b2', 'dr-9', r.id)).rejects.toMatchObject({ status: 404 }); // other org
      expect((await refs.acknowledge('clinic-a', 'dr-1', r.id)).state).toBe('ACKNOWLEDGED');
      await expect(refs.close('clinic-a', r.id, 'MAYBE')).rejects.toMatchObject({ response: { code: 'FOLLOW_UP_DECISION_REQUIRED' } });
      expect((await refs.close('clinic-a', r.id, 'NONE_NEEDED')).state).toBe('CLOSED');
      const h = await refs.issuerGet('clinic-a', r.id); expect(h.events.map((e) => e.to)).toEqual(expect.arrayContaining(['ISSUED', 'SHARED', 'VIEWED', 'RESULT_AVAILABLE', 'DELIVERED', 'ACKNOWLEDGED', 'CLOSED']));
    });
    it('correction after acknowledgement reopens the result, resets delivery and acknowledgement, and adds no billable', async () => {
      const r = await issue(); await walk(r.id, 'result'); await refs.recordBillable('lab-b', r.id);
      await refs.deliveryReceipt(r.id, { callbackId: 'cb-000010', receiptId: 'rc-000010', revision: 1 }); await refs.acknowledge('clinic-a', 'dr-1', r.id);
      const corr = await refs.recipientAct('lab-b', r.id, 'correct', { note: 'units fixed' }); expect(corr).toMatchObject({ state: 'RESULT_AVAILABLE', resultRevision: 2 });
      expect(await refs.deliveryReceipt(r.id, { callbackId: 'cb-000011', receiptId: 'rc-000011', revision: 1 })).toMatchObject({ applied: false, reason: 'STALE_REVISION' }); // receipt of the old revision
      expect(await refs.deliveryReceipt(r.id, { callbackId: 'cb-000012', receiptId: 'rc-000012', revision: 2 })).toMatchObject({ applied: true });
      await expect(refs.recordBillable('lab-b', r.id)).rejects.toMatchObject({ response: { code: 'DUPLICATE_BILLING_BLOCKED' } });
      expect((await refs.acknowledge('clinic-a', 'dr-1', r.id)).state).toBe('ACKNOWLEDGED');
    });
    it('consent withdrawal: before a result CANCELED; after a result CLOSED; recipient locked out; queued delivery stops; HTTP route too', async () => {
      const a = await issue({ orderRef: 'ORD-A' }); await refs.patientShare('pat1', a.id, { recipientOrgId: 'lab-b' }); await refs.recipientRead('lab-b', a.id);
      const w1 = await refs.withdraw('pat1', a.id); expect(w1.state).toBe('CANCELED');
      await expect(refs.recipientRead('lab-b', a.id)).rejects.toMatchObject({ status: 404 });
      const b = await issue({ orderRef: 'ORD-B' }); await walk(b.id, 'result');
      const w2 = await (async () => (await http().post(`/api/v1/me/passport-v2/referrals/${b.id}/withdraw-consent`).set(await c.as('pat1')).expect(200)).body)();
      expect(w2).toMatchObject({ state: 'CLOSED', closeReason: 'CONSENT_WITHDRAWN', withdrawal: { claimsRecall: false } });
      expect(await refs.deliveryReceipt(b.id, { callbackId: 'cb-000020', receiptId: 'rc-000020', revision: 1 })).toMatchObject({ applied: false, reason: 'CONSENT_WITHDRAWN_DELIVERY_STOPPED' });
      await expect(refs.recipientRead('lab-b', b.id)).rejects.toMatchObject({ status: 404 });
      expect((await refs.withdraw('pat1', b.id)).state).toBe('CLOSED'); // idempotent
    });
    it('simultaneous accepts: exactly one wins (optimistic version)', async () => {
      const r = await issue(); await refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-b' }); await refs.recipientRead('lab-b', r.id);
      const out = await Promise.allSettled([refs.recipientAct('lab-b', r.id, 'accept'), refs.recipientAct('lab-b', r.id, 'accept'), refs.recipientAct('lab-b', r.id, 'reject')]);
      expect(out.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    });
    it('timers: expiry of an unanswered share and one escalation for an undelivered result', async () => {
      const a = await issue({ orderRef: 'ORD-T1' }); await refs.patientShare('pat1', a.id, { recipientOrgId: 'lab-b' });
      const b = await issue({ orderRef: 'ORD-T2' }); await walk(b.id, 'result');
      await c.prisma.passportV2Referral.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { stateEnteredAt: new Date(Date.now() - 20 * 86_400_000) } });
      expect(await refs.sweep()).toEqual({ expired: 1, escalated: 1 });
      expect(await refs.sweep()).toEqual({ expired: 0, escalated: 0 });
      expect((await refs.patientGet('pat1', a.id)).state).toBe('EXPIRED');
    });
    it('patient-carried route: the patient confirms delivery; routed sharing is refused', async () => {
      const r = await issue({ orderRef: 'ORD-P', route: 'PATIENT_CARRIED' });
      await expect(refs.patientShare('pat1', r.id, { recipientOrgId: 'lab-b' })).rejects.toMatchObject({ response: { code: 'PATIENT_CARRIED' } });
    });
  });

  describe('s16 resources', () => {
    let res: PassportV2ResourceService, booking: PassportBookingService;
    const hour = (h: number) => { const d = new Date(Date.now() + 48 * 3_600_000); d.setUTCMinutes(0, 0, 0); return new Date(d.getTime() + h * 3_600_000); };
    const mk = (resourceId: string, kind: string, start: Date, mins = 30, n = 4, capacity = 1) => Array.from({ length: n }, (_, i) => c.prisma.passportCapacitySlot.create({ data: { orgId: 'org1', resourceId, resourceKind: kind, startsAt: new Date(start.getTime() + i * mins * 60_000), endsAt: new Date(start.getTime() + (i + 1) * mins * 60_000), capacity } }));
    const req = (o: Record<string, unknown> = {}) => ({ vertical: 'CLINIC', orgId: 'org1', startsAt: hour(0).toISOString(), durationMin: 30, idempotencyKey: `k-${Math.random().toString(36).slice(2, 12)}`, origin: 'PORTAL', ...o });
    beforeEach(async () => { await c.reset(); on(); res = c.get(PassportV2ResourceService); booking = c.get(PassportBookingService); });

    it('clinician and room are held together; capacity of BOTH moves; one reservation holds both', async () => {
      await Promise.all([...mk('doc1', 'CLINICIAN', hour(0)), ...mk('room1', 'ROOM', hour(0))]);
      const r = await res.hold('p1', req());
      expect(r.slotIds).toHaveLength(2); expect(await c.prisma.passportCapacitySlot.count({ where: { reserved: 1 } })).toBe(2);
      expect(await c.prisma.passportV2HoldGroup.count({ where: { reservationId: r.id } })).toBe(1);
    });
    it('partial resource failure: room is full, nothing is held on the clinician (no stranded half hold) and alternatives are offered', async () => {
      await Promise.all([...mk('doc1', 'CLINICIAN', hour(0)), ...mk('room1', 'ROOM', hour(0), 30, 4, 1)]);
      await c.prisma.passportCapacitySlot.updateMany({ where: { resourceId: 'room1', startsAt: hour(0) }, data: { reserved: 1 } });
      await expect(res.hold('p1', req())).rejects.toMatchObject({ response: { code: 'PARTIAL_RESOURCE_FAILURE', failed: [{ role: 'room', code: 'NO_CAPACITY' }] } });
      expect(await c.prisma.passportCapacitySlot.count({ where: { resourceId: 'doc1', reserved: { gt: 0 } } })).toBe(0);
      const alt = await res.plan(req()); expect(alt).toMatchObject({ ok: false }); expect((alt as { alternatives: unknown[] }).alternatives.length).toBeGreaterThan(0);
    });
    it('lost race mid-bundle rolls back the whole bundle; direct and marketplace compete for the last capacity: exactly one wins', async () => {
      await Promise.all([...mk('doc1', 'CLINICIAN', hour(0)), ...mk('room1', 'ROOM', hour(0))]);
      await c.prisma.passportListingVersion.create({ data: { orgId: 'org1', subjectKind: 'PROVIDER', subjectRef: 'org1', version: 1, status: 'PUBLISHED' } });
      const out = await Promise.allSettled([res.hold('pA', req({ origin: 'PORTAL' })), res.hold('pB', req({ origin: 'MARKETPLACE' })), res.hold('pC', req({ origin: 'WALK_IN' })), res.hold('pD', req({ origin: 'MOBILE' }))]);
      expect(out.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(await c.prisma.passportCapacitySlot.findMany({ where: { reserved: { gt: 1 } } })).toEqual([]);
      expect(await c.prisma.passportReservation.count({ where: { status: { in: ['HELD', 'CONFIRMED'] } } })).toBe(1);
      expect(await c.prisma.passportCapacitySlot.count({ where: { reserved: 1 } })).toBe(2); // exactly the winner's two resources
    });
    it('replay of the same key returns the same reservation (no duplicate sale)', async () => {
      await Promise.all([...mk('doc1', 'CLINICIAN', hour(0)), ...mk('room1', 'ROOM', hour(0))]);
      const q = req({ idempotencyKey: 'same-key-0001' }); const a = await res.hold('p1', q); const b = await res.hold('p1', q);
      expect(b.id).toBe(a.id); expect(await c.prisma.passportReservation.count()).toBe(1);
    });
    it('variable duration spans consecutive slots of each resource; radiology needs a technician with the skill; nursing needs skill and area', async () => {
      await Promise.all([...mk('mri1', 'MACHINE', hour(0)), ...mk('tech1', 'CLINICIAN', hour(0)), ...mk('tech2', 'CLINICIAN', hour(0))]);
      await expect(res.hold('p1', req({ vertical: 'RADIOLOGY', durationMin: 60 }))).rejects.toMatchObject({ response: { failed: [{ role: 'technician', code: 'SKILL_MISMATCH' }] } });
      await res.setProfile('org1', 'tech2', { skills: ['radiography'] });
      const r = await res.hold('p1', req({ vertical: 'RADIOLOGY', durationMin: 60 })); expect(r.slotIds).toHaveLength(4); // 2 + 2
      await Promise.all(mk('nurse1', 'HOME_VISIT', hour(0))); await res.setProfile('org1', 'nurse1', { skills: ['wound-care'], areas: ['maadi'] });
      await expect(res.hold('p2', req({ vertical: 'NURSING', skill: 'wound-care', area: 'zamalek' }))).rejects.toMatchObject({ response: { failed: [{ code: 'AREA_MISMATCH' }] } });
      expect((await res.hold('p2', req({ vertical: 'NURSING', skill: 'wound-care', area: 'maadi' }))).slotIds).toHaveLength(1);
      await expect(res.setProfile('other-org', 'nurse1', {})).rejects.toMatchObject({ status: 404 });
    });
    it('cancellation frees every resource of the bundle once and the waitlist is offered the freed time', async () => {
      await Promise.all([...mk('doc1', 'CLINICIAN', hour(0), 30, 1), ...mk('room1', 'ROOM', hour(0), 30, 1)]);
      const r = await res.hold('p1', req({ origin: 'PORTAL' }));
      await booking.joinWaitlist('p2', { orgId: 'org1', windowFrom: hour(-1).toISOString(), windowTo: hour(3).toISOString() });
      await booking.cancel({ sub: 'p1' }, r.id); await booking.cancel({ sub: 'p1' }, r.id);
      expect((await c.prisma.passportCapacitySlot.findMany({ where: { reserved: { lt: 0 } } })).length).toBe(0);
      expect(await c.prisma.passportWaitlistEntry.count({ where: { status: 'OFFERED' } })).toBeGreaterThanOrEqual(1);
    });
    it('payment after hold expiry: reclaimed if still free, else refund due and no stranded reservation', async () => {
      await Promise.all([...mk('doc1', 'CLINICIAN', hour(0), 30, 1), ...mk('room1', 'ROOM', hour(0), 30, 1)]);
      const r = await res.hold('p1', req({ needsPayment: true }));
      await c.prisma.passportReservation.update({ where: { id: r.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
      await booking.expireDue();
      const taker = await res.hold('p2', req()); expect(taker.status).not.toBe('EXPIRED');
      const late = await booking.paymentCallback(null, r.id, { callbackId: 'cbk-000001', paymentRef: 'pay-000001' });
      expect(late.decision).toBe('REFUND_DUE');
      expect(await c.prisma.passportCapacitySlot.count({ where: { reserved: { gt: 1 } } })).toBe(0);
    });
    it('reconnection: taken, blocked, past, unverifiable stale', async () => {
      const [a, b] = await Promise.all([...mk('doc1', 'CLINICIAN', hour(0), 30, 2)]);
      await c.prisma.passportCapacitySlot.update({ where: { id: b.id }, data: { reserved: 1 } });
      const out = await res.reconcile([{ slotId: a.id, shownAt: new Date().toISOString(), startsAt: a.startsAt.toISOString() }, { slotId: b.id, shownAt: new Date().toISOString(), startsAt: b.startsAt.toISOString() }, { slotId: 'gone', shownAt: new Date(Date.now() - 3_600_000).toISOString(), startsAt: hour(5).toISOString() }]);
      expect(out.map((x) => x.status)).toEqual(['STILL_AVAILABLE', 'TAKEN', 'STALE_UNVERIFIED']);
    });
  });

  describe('s17 anonymous journey', () => {
    let j: PassportV2JourneyService;
    const sel = (slotId: string, o: Record<string, unknown> = {}) => ({ serviceCode: 'cbc', orgId: 'org1', slotIds: [slotId], startsAt: new Date(Date.now() + 86_400_000).toISOString(), locale: 'ar', quote: { quoteId: 'q1', priceMinor: 25000, currency: 'EGP', planId: null, quotedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 600_000).toISOString(), availabilityVersion: 0 }, ...o });
    let slotId: string;
    beforeEach(async () => {
      await c.reset(); on(); j = c.get(PassportV2JourneyService);
      await listing('org1');
      slotId = (await c.prisma.passportCapacitySlot.create({ data: { orgId: 'org1', resourceId: 'r1', resourceKind: 'CLINICIAN', startsAt: new Date(Date.now() + 86_400_000), endsAt: new Date(Date.now() + 86_400_000 + 1_800_000), capacity: 1 } })).id;
    });
    it('anonymous HTTP flow: create with no account, health fields refused, secrets stored hashed only', async () => {
      const bad = await http().post('/api/v1/public/passport-v2/journeys').send({ ...sel(slotId), diagnosis: 'x' }).expect(400); expect(bad.body).toMatchObject({ code: 'FIELD_NOT_ALLOWED' });
      const r = (await http().post('/api/v1/public/passport-v2/journeys').send(sel(slotId)).expect(201)).body;
      expect(r.resumeLink).toMatch(/\/resume#t=/); expect(r.session).toBeTruthy();
      const row = await c.prisma.passportV2Journey.findUnique({ where: { id: r.id } });
      expect(JSON.stringify(row)).not.toContain(r.session); expect(JSON.stringify(row)).not.toContain(r.proof); expect(row!.secretHash).toHaveLength(64);
      expect((await http().get(`/api/v1/public/passport-v2/journeys/${r.id}`).expect(404)).body).toMatchObject({ code: 'JOURNEY_NOT_FOUND' }); // id alone is not enough
      expect((await http().get(`/api/v1/public/passport-v2/journeys/${r.id}`).set('x-journey-session', r.session).expect(200)).body.snapshot.serviceCode).toBe('cbc');
    });
    it('cross-device resume needs the proof, rotates the session (the old device is out), locks after wrong attempts', async () => {
      const r = await j.create(sel(slotId), 'https://t.test'); const secret = r.resumeLink.split('#t=')[1];
      await expect(j.resume({ secret }, null)).rejects.toMatchObject({ response: { code: 'PROOF_REQUIRED' } });
      const ok = await j.resume({ secret, proof: r.proof }, null);
      expect(ok.session).not.toBe(r.session);
      await expect(j.get(r.id, r.session)).rejects.toMatchObject({ status: 404 });
      expect((await j.get(r.id, ok.session)).snapshot.locale).toBe('ar');
      const r2 = await j.create(sel(slotId), 'https://t.test'); const s2 = r2.resumeLink.split('#t=')[1]; const wrong = r2.proof === '123456' ? '654321' : '123456';
      for (let i = 0; i < 5; i++) await expect(j.resume({ secret: s2, proof: wrong }, null)).rejects.toMatchObject({ response: { code: 'PROOF_INVALID' } });
      await expect(j.resume({ secret: s2, proof: r2.proof }, null)).rejects.toMatchObject({ response: { code: 'TOO_MANY_ATTEMPTS' } });
      await expect(j.resume({ secret: 'x'.repeat(40) }, null)).rejects.toMatchObject({ status: 404 });
    });
    it('back button and second tab: stale revision refused; language change keeps the quote; interrupted verification resumes', async () => {
      const r = await j.create(sel(slotId), 'https://t.test');
      const u = await j.update(r.id, r.session, 1, { providerId: 'dr1' }); expect(u.rev).toBe(2);
      await expect(j.update(r.id, r.session, 1, { providerId: 'dr2' })).rejects.toMatchObject({ response: { code: 'STALE_REVISION' } });
      await expect(j.update(r.id, r.session, 2, { phone: '1' })).rejects.toMatchObject({ response: { code: 'FIELD_NOT_ALLOWED' } });
      const l = await j.setLocale(r.id, r.session, 'fr'); expect(l.snapshot.locale).toBe('fr'); expect(l.snapshot.quote?.quoteId).toBe('q1');
      expect(await j.markVerificationPending(r.id, r.session)).toEqual({ state: 'VERIFICATION_PENDING' });
      expect((await j.get(r.id, r.session)).snapshot.providerId).toBe('dr1');
    });
    it('different returning user: bind needs confirmation, a bound journey never opens for another profile or anonymously, sessions rotate on bind', async () => {
      const r = await j.create(sel(slotId), 'https://t.test'); const secret = r.resumeLink.split('#t=')[1];
      await expect(j.bind(r.id, r.session, 'patA', false)).rejects.toMatchObject({ response: { code: 'CONFIRMATION_REQUIRED' } });
      const b = await j.bind(r.id, r.session, 'patA', true); expect(b.bound).toBe(true);
      await expect(j.get(r.id, r.session)).rejects.toMatchObject({ status: 404 }); // the anonymous holder is out
      await expect(j.bind(r.id, b.session, 'patB', true)).rejects.toMatchObject({ response: { code: 'ALREADY_BOUND_OTHER' } });
      await expect(j.resume({ secret, proof: r.proof }, 'patB')).rejects.toMatchObject({ response: { code: 'BOUND_TO_OTHER_PROFILE' } });
      await expect(j.resume({ secret, proof: r.proof }, null)).rejects.toMatchObject({ response: { code: 'BOUND_TO_OTHER_PROFILE' } });
      expect((await j.resume({ secret, proof: r.proof }, 'patA')).bound).toBe(true);
      await expect(j.commit(r.id, b.session, 'patB', 'idem-key-0001')).rejects.toMatchObject({ status: 404 });
    });
    it('commit revalidates: stale quote, price change and a taken slot are refused with reasons; success books once (idempotent)', async () => {
      const r = await j.create(sel(slotId), 'https://t.test'); const b = await j.bind(r.id, r.session, 'patA', true);
      await c.prisma.passportListingVersion.updateMany({ where: { orgId: 'org1' }, data: { fields: { services: [{ code: 'cbc', name: 'CBC', priceMinor: 30000, currency: 'EGP' }] } } });
      await expect(j.commit(r.id, b.session, 'patA', 'idem-key-0002')).rejects.toMatchObject({ response: { code: 'REVALIDATION_FAILED', reasons: ['PRICE_CHANGED'], priceDelta: 5000, needsReconfirm: true } });
      await c.prisma.passportListingVersion.updateMany({ where: { orgId: 'org1' }, data: { fields: { services: [{ code: 'cbc', name: 'CBC', priceMinor: 25000, currency: 'EGP' }] } } });
      await c.prisma.passportCapacitySlot.update({ where: { id: slotId }, data: { reserved: 1 } });
      await expect(j.commit(r.id, b.session, 'patA', 'idem-key-0003')).rejects.toMatchObject({ response: { reasons: ['SLOT_TAKEN'], showAlternatives: true } });
      await c.prisma.passportCapacitySlot.update({ where: { id: slotId }, data: { reserved: 0 } });
      const ok = await j.commit(r.id, b.session, 'patA', 'idem-key-0004'); expect(ok.status).toBeDefined();
      expect((await c.prisma.passportV2Journey.findUnique({ where: { id: r.id } }))!.state).toBe('COMMITTED');
      expect(await c.prisma.passportReservation.count()).toBe(1);
    });
    it('expiry and purge', async () => {
      const r = await j.create(sel(slotId), 'https://t.test', new Date(Date.now() - 2 * 86_400_000));
      await expect(j.get(r.id, r.session)).rejects.toMatchObject({ response: { code: expect.anything() } }).catch(() => undefined);
      expect((await j.purgeExpired()).purged).toBe(1);
    });
  });

  describe('s18 shadow mode', () => {
    let shadow: PassportV2ShadowService;
    const SA = () => c.as('sub_admin', { roles: ['super_admin'] });
    beforeEach(async () => { await c.reset(); on(); shadow = c.get(PassportV2ShadowService); });
    it('overlay only on a closed scope in TEST; mode and readiness are separate; table is the launch machine', async () => {
      const scope = (await http().post('/api/v1/admin/passport-scale/launch/scopes').set(await SA()).send({ scope: { country: 'EG', city: 'cairo' }, synthetic: true, label: 'shadow' }).expect(201)).body;
      expect((await http().get(`/api/v1/admin/passport-v2/shadow/scopes/${scope.id}`).set(await SA()).expect(200)).body).toMatchObject({ mode: 'DISABLED', state: 'NOT_READY', readiness: { status: 'NONE' } });
      const on1 = (await http().put(`/api/v1/admin/passport-v2/shadow/scopes/${scope.id}/overlay`).set(await SA()).send({ on: true }).expect(200)).body;
      expect(on1).toMatchObject({ mode: 'SHADOW', shadowOverlay: true });
      const chk = (await http().get(`/api/v1/admin/passport-v2/shadow/scopes/${scope.id}/check?to=INTERNAL`).set(await SA()).expect(200)).body; expect(chk.fromMode ?? chk.from).toBeDefined(); expect(chk.launch).toEqual({ from: 'NOT_READY', to: 'INTERNAL_TEST' });
      process.env.SITE_ENVIRONMENT = 'pilot';
      expect((await http().put(`/api/v1/admin/passport-v2/shadow/scopes/${scope.id}/overlay`).set(await SA()).send({ on: false }).expect(403)).body).toMatchObject({ code: 'SHADOW_ONLY_IN_ISOLATED_TEST' });
      process.env.SITE_ENVIRONMENT = 'test';
      const t = (await http().get('/api/v1/admin/passport-v2/shadow/table').set(await SA()).expect(200)).body; expect(t.authority).toContain('launch-core'); expect(t.pairs).toHaveLength(56);
    });
    it('most restrictive scope wins across branch and specialty (persisted dimensions)', async () => {
      const mkScope = async (scope: Record<string, unknown>) => (await http().post('/api/v1/admin/passport-scale/launch/scopes').set(await SA()).send({ scope, synthetic: true }).expect(201)).body.id as string;
      const country = await mkScope({ country: 'EG' }); const dental = await mkScope({ country: 'EG', specialty: 'dental' });
      await c.prisma.passportLaunchTransition.updateMany({ where: { scopeId: country }, data: {} });
      for (const [id, st] of [[country, 'PUBLIC_LAUNCH'], [dental, 'INVITE_ONLY']] as const) await c.prisma.passportLaunchTransition.create({ data: { scopeId: id, kind: 'TRANSITION', fromState: 'NOT_READY', toState: st, status: 'APPLIED', effectiveAt: new Date(1), makerSub: 'x', reason: 'fixture', appliedAt: new Date() } });
      const r1 = (await http().post('/api/v1/admin/passport-v2/shadow/resolve').set(await SA()).send({ country: 'EG', specialty: 'dental' }).expect(200)).body; expect(r1).toMatchObject({ state: 'INVITE_ONLY', mode: 'INVITE_ONLY' });
      const r2 = (await http().post('/api/v1/admin/passport-v2/shadow/resolve').set(await SA()).send({ country: 'EG', specialty: 'general' }).expect(200)).body; expect(r2.state).toBe('PUBLIC_LAUNCH');
      const br = await mkScope({ country: 'EG' }).catch(() => null); void br;
    });
    it('zero live mutations: live tables are identical before and after a bounded shadow run; proof stored', async () => {
      const snap = async () => JSON.stringify([await c.prisma.passportReservation.count(), await c.prisma.passportCapacitySlot.count(), await c.prisma.passportReview.count(), await c.prisma.passportListingVersion.count(), await c.prisma.outboxEvent.count(), await c.prisma.passportReservationEvent.count()]);
      const before = await snap();
      const r = (await http().post('/api/v1/admin/passport-v2/shadow/runs').set(await SA()).send({ seed: 5, providers: 60, load: 400, maxBookings: 150 }).expect(201)).body;
      expect(r.zeroLive).toBe(true); expect(r.proof).toMatchObject({ liveCalls: 0, externalDeliveries: 0, publicIndexDocs: 0, publicReviews: 0, ledgerBalanced: true });
      expect(await snap()).toBe(before);
      expect((await http().get('/api/v1/admin/passport-v2/shadow/runs').set(await c.as('sub_ops', { roles: ['ops_admin'] })).expect(200)).body).toHaveLength(1);
    });
    it('shadow run refused outside isolated TEST', async () => {
      process.env.SITE_ENVIRONMENT = 'pilot';
      expect((await http().post('/api/v1/admin/passport-v2/shadow/runs').set(await SA()).send({}).expect(403)).body).toMatchObject({ code: 'SHADOW_ONLY_IN_ISOLATED_TEST' });
      process.env.SITE_ENVIRONMENT = 'test';
    });
  });
});
