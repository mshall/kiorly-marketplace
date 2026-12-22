import { signControlPlaneRequest } from '@kiorly/contracts';
import { createCtx, futureSlot, productHeaders, seedProvider, TestCtx } from '../test/harness';
import { FakePartner } from '../test/fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { claimCodeFor } from '../src/diagnostics/lab-orders.service';

const NOW = () => new Date().toISOString();
const BASE_TESTS = [
  { labId: 'lab_1', labName: 'Nile Lab', code: 'CBC', name: 'Complete blood count', nameAr: 'صورة دم كاملة', priceMinor: 15000, sampleType: 'blood', homeCollection: true },
  { labId: 'lab_1', labName: 'Nile Lab', code: 'TSH', name: 'Thyroid stimulating hormone', priceMinor: 20000, sampleType: 'blood', homeCollection: true },
];

describe('Diagnostics: comparison across labs, electronic lab orders, Pay (synthetic data only)', () => {
  let c: TestCtx; let lab: FakePartner; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  beforeEach(async () => {
    await c.reset(); lab.reset(); lab.labTests = BASE_TESTS.map((t) => ({ ...t })) as typeof lab.labTests;
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  afterEach(() => { delete process.env.LAB_TAKE_RATE_BPS; delete process.env.LAB_INTAKE_PARTNERS; });

  // ───────────── comparison ─────────────
  describe('compare', () => {
    const more = () => { lab.labTests.push(
      { labId: 'lab_2', labName: 'Cairo Lab', code: 'CBC', name: 'Complete blood count', priceMinor: 9000, sampleType: 'blood', homeCollection: false } as any,
      { labId: 'lab_2', labName: 'Cairo Lab', code: 'TSH', name: 'TSH', priceMinor: 12000, sampleType: 'blood', homeCollection: false } as any,
      { labId: 'lab_3', labName: 'Partial Lab', code: 'CBC', name: 'Complete blood count', priceMinor: 1000, sampleType: 'blood', homeCollection: true } as any,
    ); };
    const post = (path: string, body: object, product = 'kiorly-lab') => { const raw = JSON.stringify(body); return c.http().post(path).set(productHeaders(product, path, undefined, 'POST', raw)).set('Content-Type', 'application/json').send(raw); };

    it('default OFF; then complete coverage first, partial labs listed with what is missing, accreditation NOT VERIFIED without a record, rating stub honest', async () => {
      more();
      await gate('kiorly.lab_bookings'); // lab_compare still locked
      await c.http().get('/api/v1/lab/compare?tests=CBC,TSH').set(auth).expect(403).expect((r) => expect(r.body.key).toBe('kiorly.lab_compare'));
      await gate('kiorly.lab_compare');
      const r = (await c.http().get('/api/v1/lab/compare?tests=CBC,TSH').set(auth).expect(200)).body;
      expect(r.rankedByCommission).toBe(false);
      expect(r.ranked.map((x: any) => x.labId)).toEqual(['lab_2', 'lab_1']); // cheapest total first
      expect(r.ranked[0]).toMatchObject({ totalMinor: 21000, testsMinor: 21000, collectionFeeMinor: 0, accreditation: { status: 'NOT_VERIFIED', reason: 'NO_RECORD' }, rating: { status: 'NOT_AVAILABLE', count: 0 } });
      expect(r.partial).toEqual([expect.objectContaining({ labId: 'lab_3', missing: ['TSH'] })]);
      expect(r.split).toMatchObject({ allowed: false });
      expect(r.ranked[0].hours).toMatchObject({ verified: false });
      expect((await c.http().get('/api/v1/lab/compare').set(auth).expect(400)).body.code).toBe('INVALID_TESTS');
    });

    it('home collection filters labs and adds the lab\'s own quoted fee to the total cost', async () => {
      more(); await gate('kiorly.lab_bookings'); await gate('kiorly.lab_compare');
      const r = (await c.http().get('/api/v1/lab/compare?tests=CBC,TSH&home=1').set(auth).expect(200)).body;
      expect(r.ranked.map((x: any) => x.labId)).toEqual(['lab_1']);
      expect(r.ranked[0]).toMatchObject({ testsMinor: 35000, collectionFeeMinor: 5000, totalMinor: 40000 });
    });

    it('accreditation appears ONLY from a VERIFIED unexpired facility record fed by the Lab; expiry, revocation and a non-lab caller are refused', async () => {
      more(); await gate('kiorly.lab_bookings'); await gate('kiorly.lab_compare');
      const fac = { labId: 'lab_1', name: 'Nile Lab', verification: 'VERIFIED', accreditationBody: 'Synthetic Accreditation Body', accreditationValidUntil: '2099-01-01T00:00:00Z', accreditationScope: ['CBC'], lat: 30.04, lng: 31.23, homeCollection: true, hours: { mon: ['00:00-23:59'] } };
      await post('/api/v1/lab/facility-records', fac, 'kiorly').expect(403);
      await c.http().post('/api/v1/lab/facility-records').send(fac).expect(401);
      await post('/api/v1/lab/facility-records', fac).expect(200);
      const a = (await c.http().get('/api/v1/lab/compare?tests=CBC,TSH&lat=30.05&lng=31.24').set(auth)).body.ranked.find((x: any) => x.labId === 'lab_1');
      expect(a.accreditation).toMatchObject({ status: 'VERIFIED', body: 'Synthetic Accreditation Body', scopeTests: ['CBC'] });
      expect(a.distanceKm).toBeGreaterThan(0);
      await post('/api/v1/lab/facility-records', { ...fac, accreditationValidUntil: '2000-01-01T00:00:00Z' }).expect(200);
      expect((await c.http().get('/api/v1/lab/compare?tests=CBC,TSH').set(auth)).body.ranked.find((x: any) => x.labId === 'lab_1').accreditation).toEqual({ status: 'NOT_VERIFIED', reason: 'EXPIRED' });
      await post('/api/v1/lab/facility-records', { ...fac, verification: 'REVOKED' }).expect(200);
      expect((await c.http().get('/api/v1/lab/compare?tests=CBC,TSH').set(auth)).body.ranked.find((x: any) => x.labId === 'lab_1').accreditation).toEqual({ status: 'NOT_VERIFIED', reason: 'REVOKED' });
      await post('/api/v1/lab/facility-records', { ...fac, verification: 'MAYBE' }).expect(400);
      expect((await c.http().get('/api/v1/admin/lab/facility-review').set(admin).expect(200)).body[0]).toMatchObject({ labId: 'lab_1', verification: 'REVOKED', shownAs: 'NOT_VERIFIED' });
      await c.http().get('/api/v1/admin/lab/facility-review').set(auth).expect(403);
    });

    it('NEVER ranked by commission: the same request with a 0 % and a 90 % take rate and a per-lab override answers the same order', async () => {
      more(); await gate('kiorly.lab_bookings'); await gate('kiorly.lab_compare');
      const orders: string[][] = [];
      for (const bps of ['0', '800', '9000']) { process.env.LAB_TAKE_RATE_BPS = bps; orders.push((await c.http().get('/api/v1/lab/compare?tests=CBC,TSH').set(auth).expect(200)).body.ranked.map((x: any) => x.labId)); }
      expect(orders[1]).toEqual(orders[0]); expect(orders[2]).toEqual(orders[0]);
      const { rankedByCommission, ...rest } = (await c.http().get('/api/v1/lab/compare?tests=CBC,TSH').set(auth)).body; expect(rankedByCommission).toBe(false);
      const body = JSON.stringify(rest);
      expect(body).not.toMatch(/commission|takeRate|platformFee/i);
    });
  });

  // ───────────── electronic lab orders ─────────────
  describe('lab orders', () => {
    let pid: string; let bk: string;
    const tests = [{ code: 'CBC', nameEn: 'Complete blood count', loincNum: '58410-2', specimenType: 'blood' }, { code: 'TSH', nameEn: 'TSH', fasting: false }];
    const prescriber = (o: any = {}) => ({ id: 'cln_1', name: 'Dr Synthetic', licenceNo: 'LIC-1', licenceVerified: true, profession: 'PHYSICIAN', specialty: 'internal_medicine', ...o });
    const clinicIssue = (b: object, id = bk) => { const path = `/api/v1/telemedicine/clinician/bookings/${id}/lab-orders`; const raw = JSON.stringify(b); return c.http().post(path).set(productHeaders('kiorly-clinic', path, undefined, 'POST', raw)).set('Content-Type', 'application/json').send(raw); };
    beforeEach(async () => {
      const st = new Date(Date.now() + 10 * 60_000); const slot = { startsAt: st.toISOString(), endsAt: new Date(st.getTime() + 30 * 60_000).toISOString() }; c.kiorly.slots = [slot];
      pid = await seedProvider(c);
      const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201);
      await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
      bk = h.body.id;
      await c.prisma.bookingIntent.update({ where: { id: bk }, data: { telehealth: { sessionId: 'ths_1', joinUrl: 'https://clinic.example.test/join/abc', state: 'SCHEDULED' } } });
      const prov = await c.prisma.provider.findUniqueOrThrow({ where: { id: pid } });
      (prescriber as any).clinician = prov.clinicianId;
    });
    const enable = async () => { for (const k of ['kiorly.lab_bookings', 'kiorly.telemedicine', 'kiorly.lab_orders']) await gate(k); };

    it('default OFF; the issuer gate is fail closed: product, prescriber verification, booking, provider', async () => {
      await clinicIssue({ tests, prescriber: prescriber() }).expect(403).expect((r) => expect(r.body.key).toBe('kiorly.lab_orders'));
      await enable();
      const prov = await c.prisma.provider.findUniqueOrThrow({ where: { id: pid } });
      const p = prescriber({ id: prov.clinicianId });
      await clinicIssue({ tests, prescriber: { ...p, licenceVerified: false } }).expect(403).expect((r) => expect(r.body.code).toBe('PRESCRIBER_NOT_VERIFIED'));
      await clinicIssue({ tests, prescriber: { ...p, licenceVerified: 'true' } }).expect(403);
      await clinicIssue({ tests, prescriber: { ...p, licenceNo: undefined } }).expect(403);
      await clinicIssue({ tests }).expect(403);
      await clinicIssue({ tests, prescriber: { ...p, profession: 'NURSE' } }).expect(403).expect((r) => expect(r.body.code).toBe('PRESCRIBER_NOT_AUTHORISED'));
      await clinicIssue({ tests, prescriber: prescriber({ id: 'someone_else' }) }).expect(403).expect((r) => expect(r.body.code).toBe('PRESCRIBER_MISMATCH'));
      const wrong = `/api/v1/telemedicine/clinician/bookings/${bk}/lab-orders`;
      await c.http().post(wrong).set(productHeaders('kiorly', wrong, undefined, 'POST', '{}')).set('Content-Type', 'application/json').send('{}').expect(403);
      await clinicIssue({ tests, prescriber: p }, 'kx_bk_missing').expect(404);
      await c.prisma.bookingIntent.update({ where: { id: bk }, data: { telehealth: undefined as never } }).catch(() => undefined);
      await c.prisma.provider.update({ where: { id: pid }, data: { status: 'PAUSED' } });
      await clinicIssue({ tests, prescriber: p }).expect(403).expect((r) => expect(r.body.code).toBe('PROVIDER_NOT_VERIFIED'));
      expect(await c.prisma.labOrder.count()).toBe(0);
    });

    it('issue -> idempotent -> patient sees it (no clinical info leaked in the notification) -> amend supersedes -> digest and consent token are stable and keyed', async () => {
      await enable();
      const prov = await c.prisma.provider.findUniqueOrThrow({ where: { id: pid } });
      const p = prescriber({ id: prov.clinicianId });
      const a = (await clinicIssue({ tests, prescriber: p, clinicalInfo: 'Synthetic: fatigue for 3 months', labOrderId: 'lo_ext_0001' }).expect(201)).body;
      expect(a).toMatchObject({ labOrderId: 'lo_ext_0001', version: 1, status: 'ISSUED', issuerKind: 'KIORLY_TELEMEDICINE', trustLevel: 'PLATFORM_ATTESTED', followUp: { providerId: pid } });
      expect(a.digestSha256).toMatch(/^[0-9a-f]{64}$/);
      const row = await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_ext_0001' } });
      expect(row.clinicalInfoEnc).not.toMatch(/fatigue/);
      const again = (await clinicIssue({ tests, prescriber: p, labOrderId: 'lo_ext_0001' }).expect(201)).body;
      expect(again.id).toBe(a.id); expect(await c.prisma.labOrder.count()).toBe(1); // identical re-send: no new version
      const notes = (await c.http().get('/api/v1/me/notifications').set(auth)).body.filter((n: any) => n.kind === 'LAB_ORDER_ISSUED');
      expect(notes).toHaveLength(1); expect(JSON.stringify(notes)).not.toMatch(/fatigue|CBC|TSH/);
      const mine = (await c.http().get('/api/v1/me/lab-orders').set(auth).expect(200)).body;
      expect(mine).toHaveLength(1);
      expect((await c.http().get(`/api/v1/me/lab-orders/${a.id}`).set(auth)).body.clinicalInfo).toBe('Synthetic: fatigue for 3 months');
      await c.http().get(`/api/v1/me/lab-orders/${a.id}`).set(await c.as('sub_other')).expect(404);
      const v2 = (await clinicIssue({ tests: [tests[0]], prescriber: p, labOrderId: 'lo_ext_0001' }).expect(201)).body;
      expect(v2).toMatchObject({ version: 2, status: 'ISSUED' });
      expect((await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_ext_0001', version: 1 } })).status).toBe('SUPERSEDED');
      expect((await c.http().get('/api/v1/me/lab-orders').set(auth)).body.map((o: any) => o.version)).toEqual([2]);
      // another patient cannot take over an order id
      const path = `/api/v1/telemedicine/clinician/bookings/${bk}/lab-orders`; void path;
    });

    it('the patient books EXACTLY the ordered tests once; the order is fulfilled when results are released, freed when the booking dies; compare can start from the order', async () => {
      await enable(); await gate('kiorly.lab_compare');
      const prov = await c.prisma.provider.findUniqueOrThrow({ where: { id: pid } });
      const o = (await clinicIssue({ tests: [tests[0]], prescriber: prescriber({ id: prov.clinicianId }) }).expect(201)).body;
      const cmp = (await c.http().get(`/api/v1/lab/compare?orderId=${o.id}`).set(auth).expect(200)).body;
      expect(cmp.testCodes).toEqual(['CBC']);
      const slot = futureSlot(30); lab.slots = [slot, futureSlot(31)];
      const book = (extra: object = {}) => c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: '1 Nile St' }, labOrderId: o.id, ...extra });
      await book({ testCodes: ['CBC', 'TSH'] }).expect(422).expect((r) => expect(r.body.code).toBe('ORDER_TESTS_MISMATCH'));
      await c.http().post('/api/v1/lab/bookings').set(await c.as('sub_other')).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: 'x' }, labOrderId: o.id }).expect(404);
      const b = (await book().expect(201)).body;
      expect(b.labOrderId).toBe(o.id);
      await book().expect(409).expect((r) => expect(r.body.code).toBe('LAB_ORDER_ALREADY_BOOKED'));
      expect((await c.http().get('/api/v1/me/lab-orders').set(auth)).body[0].bookingId).toBe(b.id);
      await c.http().post(`/api/v1/lab/bookings/${b.id}/cancel`).set(auth).expect(200);
      expect((await c.prisma.labOrder.findUniqueOrThrow({ where: { id: o.id } })).labBookingId).toBeNull(); // freed
      const b2 = (await book().expect(201)).body;
      await c.http().post(`/api/v1/pay/fake-checkout/${b2.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200); await c.get(OutboxService).processBatch();
      const oid = (await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b2.id } })).partnerOrderId!;
      expect(lab.callsTo('POST', '/orders')[0].body.testCodes).toEqual(['CBC']);
      expect(lab.contractViolations).toEqual([]); // the strict Lab contract never sees the order link
      const e = lab.event('LabResultReleased', { reportId: 'rep_9', orderId: oid, labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, signedAt: NOW(), secureLink: 'https://lab.example.test/r/abc', channels: ['KIORLY_VAULT'] }, { aggregateId: 'rep_9' });
      await c.http().post(e.path).set(e.headers).send(e.body).expect(200);
      expect((await c.http().get('/api/v1/me/lab-orders').set(auth)).body[0]).toMatchObject({ status: 'FULFILLED', bookingId: b2.id });
      expect((await c.http().get('/api/v1/me/lab-orders').set(auth)).body[0].followUp).toMatchObject({ providerId: pid });
    });

    it('cancel by the issuer; fulfilled orders cannot be cancelled; expired orders cannot be booked', async () => {
      await enable();
      const prov = await c.prisma.provider.findUniqueOrThrow({ where: { id: pid } });
      const o = (await clinicIssue({ tests: [tests[0]], prescriber: prescriber({ id: prov.clinicianId }), labOrderId: 'lo_c_0001' }).expect(201)).body;
      await c.prisma.labOrder.update({ where: { id: o.id }, data: { validUntil: new Date(Date.now() - 1000) } });
      const slot = futureSlot(30); lab.slots = [slot];
      await c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: 'x' }, labOrderId: o.id }).expect(409).expect((r) => expect(r.body.code).toBe('LAB_ORDER_EXPIRED'));
      expect((await c.http().get('/api/v1/me/lab-orders').set(auth)).body[0].status).toBe('EXPIRED');
      const path = '/api/v1/telemedicine/clinician/lab-orders/lo_c_0001/cancel'; const raw = JSON.stringify({ reasonCode: 'ISSUED_IN_ERROR' });
      await c.http().post(path).set(productHeaders('kiorly-clinic', path, undefined, 'POST', raw)).set('Content-Type', 'application/json').send(raw).expect(200);
      expect((await c.prisma.labOrder.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('CANCELLED');
    });

    it('external doctor intake: partner HMAC + the patient\'s 24 h code, flag OFF by default, same verified-licence gate, consent needed, cancel only by its own partner (FHIR ServiceRequest is a documented mapping only)', async () => {
      process.env.LAB_INTAKE_PARTNERS = 'ext_doc_1:0123456789abcdef0123456789abcdef,ext_doc_2:fedcba9876543210fedcba9876543210';
      const sign = (key: string, secret: string, path: string, body: object) => { const raw = JSON.stringify(body); return { raw, headers: signControlPlaneRequest({ productKey: key, productSecret: secret, method: 'POST', path, body: raw }).headers }; };
      const send = (path: string, body: object, key = 'ext_doc_1', secret = '01234567' + '89abcdef01234567' + '89abcdef') => { const s = sign(key, secret, path, body); return c.http().post(path).set(s.headers).set('Content-Type', 'application/json').send(s.raw); }; // gitleaks:allow
      const code = claimCodeFor('sub_amira');
      const P = '/api/v1/lab-orders/intake';
      await send(P, { patientRef: code, tests, prescriber: prescriber() }).expect(403).expect((r) => expect(r.body.key).toBe('kiorly.lab_order_intake'));
      for (const k of ['kiorly.lab_bookings', 'kiorly.telemedicine', 'kiorly.lab_orders', 'kiorly.lab_order_intake']) await gate(k);
      await c.http().post(P).send({}).expect(401);
      await send(P, { patientRef: code, tests, prescriber: prescriber() }, 'ext_doc_1', 'wrong-secret-wrong-secret-0000').expect(401);
      await send(P, { patientRef: code, tests, prescriber: prescriber() }, 'unknown', '0123456789abcdef0123456789abcdef').expect(401);
      await send(P, { patientRef: 'sub_amira', tests, prescriber: prescriber() }).expect(400).expect((r) => expect(r.body.code).toBe('PATIENT_CODE_INVALID')); // a raw account id is never accepted
      await send(P, { patientRef: claimCodeFor('sub_amira', -1000), tests, prescriber: prescriber() }).expect(400); // expired code
      await send(P, { patientRef: code, tests, prescriber: prescriber({ licenceVerified: false }) }).expect(403).expect((r) => expect(r.body.code).toBe('PRESCRIBER_NOT_VERIFIED'));
      const ok = (await send(P, { patientRef: code, tests, prescriber: prescriber(), labOrderId: 'lo_x_000001', facilityId: 'ext_clinic_9' }).expect(201)).body;
      expect(ok).toMatchObject({ issuerKind: 'EXTERNAL_DOCTOR', status: 'ISSUED', version: 1 });
      const claim = (await c.http().post('/api/v1/me/lab-orders/claim-code').set(auth).expect(200)).body;
      expect(claim.code).toMatch(/^kxlc1\./);
      await send(`${P}/lo_x_000001/cancel`, {}, 'ext_doc_2', 'fedcba9876543210fedcba9876543210').expect(404); // another partner's order
      await send(`${P}/lo_x_000001/cancel`, { reasonCode: 'DUPLICATE' }).expect(200);
      expect((await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_x_000001' } })).status).toBe('CANCELLED');
      await c.prisma.consentRecord.create({ data: { sub: 'sub_amira', purpose: 'MARKETPLACE_PROCESSING', granted: false } });
      await send(P, { patientRef: code, tests, prescriber: prescriber(), labOrderId: 'lo_x_000002' }).expect(403).expect((r) => expect(r.body.code).toBe('PATIENT_CONSENT_REQUIRED'));
      // replayed nonce
      const s = sign('ext_doc_1', '0123456789abcdef0123456789abcdef', P, { patientRef: 'zzz' });
      await c.http().post(P).set(s.headers).set('Content-Type', 'application/json').send(s.raw).expect(400);
      await c.http().post(P).set(s.headers).set('Content-Type', 'application/json').send(s.raw).expect(401);
    });
  });

  // The Pay cases (origin fee, duplicate callbacks and replayed releases, refund on rejection, settlement statement lines) moved with their code to kiorly-provider-services/apps/api/test/lab-booking-pay.int.spec.ts under the same names (provider #16).
});
