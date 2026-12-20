import { toWire } from '@kiorly/platform/common/engine-contract';
import { createHash } from 'node:crypto';
import { signControlPlaneRequest, validateEvent } from '@kiorly/contracts';
import { createCtx, futureSlot, productHeaders, seedProvider, TestCtx } from './harness';
import { FakePartner } from './fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';

const NOW = () => new Date().toISOString();
const CLINIC = 'cl_1';
const TESTS = [{ code: 'CBC', nameEn: 'Complete blood count', loincNum: '58410-2', specimenType: 'blood' }];
const BASE = [{ labId: 'lab_1', labName: 'Nile Lab', code: 'CBC', name: 'Complete blood count', priceMinor: 15000, sampleType: 'blood', homeCollection: true }];

/** Contracts 1.18.0 on the Kiorly side: Clinic orders in, the order to the chosen lab, lab events back to the issuing Clinic, critical acknowledgement to the lab, ops facility decisions. Fake Lab and fake Clinic verify the real signatures. Synthetic data. */
describe('Lab integration 1.18.0 (Kiorly relay)', () => {
  let c: TestCtx; let lab: FakePartner; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  beforeEach(async () => {
    await c.reset(); lab.reset(); lab.labTests = BASE.map((t) => ({ ...t }));
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  const link = () => c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: CLINIC, kiorlyPatientId: 'pat_clinic_7', evidence: 'PHONE' } });
  const issuedData = (id: string, version = 1, over: Record<string, unknown> = {}) => ({ labOrderId: version === 1 ? id : `${id}:v${version}`, issuerKind: 'KIORLY_CLINIC', encounterId: 'enc_1', clinicId: CLINIC, patientRef: 'pat_clinic_7', version, priority: 'ROUTINE', collectionType: 'EITHER', tests: TESTS, issuedAt: NOW(), validUntil: new Date(Date.now() + 20 * 86_400_000).toISOString(), digestSha256: createHash('sha256').update(`${id}:${version}`).digest('hex'), trustLevel: 'PLATFORM_ATTESTED', prescriber: { id: 'dr_1', name: 'Dr Synthetic', licenceNo: 'L-1', licenceVerified: true, profession: 'PHYSICIAN' }, consentToken: 'ct_synthetic', ...over });
  const clinicEvent = async (type: string, data: Record<string, unknown>, id: string) => { const r = await c.webhook(type, data, { aggregateId: id, aggregateType: type === 'LabCriticalAcknowledged' ? 'CriticalAlert' : 'LabOrderDocument' }); expect([200, 201]).toContain(r.status); return r; };
  const labEvent = async (type: string, data: Record<string, unknown>) => { const e = lab.event(type, data, { aggregateId: String(data.reportId ?? data.orderId ?? 'x') }); return c.http().post(e.path).set(e.headers).send(e.body); };
  const enable = async () => { for (const k of ['kiorly.lab_bookings', 'kiorly.telemedicine', 'kiorly.lab_orders', 'kiorly.diagnostic_wallet']) await gate(k); };
  const bookClinicOrder = async (id: string) => {
    const o = await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: id }, orderBy: { version: 'desc' } });
    const slot = futureSlot(30); lab.slots = [slot];
    const b = (await c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: '1 Nile St' }, labOrderId: o.id }).expect(201)).body;
    await c.http().post(`/api/v1/pay/fake-checkout/${b.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200); await c.get(OutboxService).processBatch();
    return { o, b, row: await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } }) };
  };

  describe('Clinic order in', () => {
    it('stored only for a LINKED patient with the flag on; replay, first-writer-wins and cancel/amend are handled; the patient sees it', async () => {
      const d = issuedData('lo_c1');
      await clinicEvent('LabOrderIssued', d, 'lo_c1');
      expect(await c.prisma.labOrder.count()).toBe(0); // flag off: nothing stored
      await enable();
      expect((await clinicEvent('LabOrderIssued', issuedData('lo_unl'), 'lo_unl')).body.status).toBe('UNKNOWN_BOOKING'); // patient not linked
      expect(await c.prisma.labOrder.count()).toBe(0);
      await link();
      expect((await clinicEvent('LabOrderIssued', d, 'lo_c1')).body.status).toBe('APPLIED');
      const row = await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_c1' } });
      expect([row.issuerKind, row.sub, row.status, row.digestSha256]).toEqual(['KIORLY_CLINIC', 'sub_amira', 'ISSUED', d.digestSha256]);
      expect(row.issuedEnvelopeEnc).toBeTruthy(); expect(row.issuedEnvelopeEnc).not.toMatch(/Dr Synthetic|ct_synthetic/);
      expect((await c.http().get('/api/v1/me/lab-orders').set(auth)).body.map((o: any) => o.labOrderId)).toEqual(['lo_c1']);
      // the same order through a different event id: first writer wins
      await c.webhook('LabOrderIssued', { ...d, digestSha256: 'f'.repeat(64) }, { aggregateId: 'lo_c1', eventId: 'ev_other' });
      expect((await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_c1' } })).digestSha256).toBe(d.digestSha256);
      // amendment supersedes the earlier version
      await clinicEvent('LabOrderIssued', issuedData('lo_c1', 2), 'lo_c1');
      expect((await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_c1', version: 1 } })).status).toBe('SUPERSEDED');
      // cancel
      await clinicEvent('LabOrderCancelled', { labOrderId: 'lo_c1:v2', clinicId: CLINIC, patientRef: 'pat_clinic_7', version: 2, reasonCode: 'DUPLICATE', cancelledAt: NOW() }, 'lo_c1');
      expect((await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_c1', version: 2 } })).status).toBe('CANCELLED');
      expect((await c.http().get('/api/v1/me/lab-orders').set(auth)).body.map((o: any) => [o.version, o.status])).toEqual([[2, 'CANCELLED']]);
    });

    it('an order that names another issuer kind, no digest or no tests is never stored', async () => {
      await enable(); await link();
      for (const over of [{ issuerKind: 'EXTERNAL_DOCTOR' }, { digestSha256: undefined }, { tests: [] }]) await clinicEvent('LabOrderIssued', issuedData(`lo_bad_${Math.random().toString(36).slice(2, 6)}`, 1, over), 'x');
      expect(await c.prisma.labOrder.count()).toBe(0);
    });
  });

  describe('order to the lab and events back to the Clinic', () => {
    it('booking sends the issuer envelope and names the order (digest, version); the strict lab contract accepts it; a lab that refuses the order refuses the booking and the payment is refunded', async () => {
      await enable(); await link();
      const d = issuedData('lo_c2'); await clinicEvent('LabOrderIssued', d, 'lo_c2');
      const { row } = await bookClinicOrder('lo_c2');
      expect(row.status).toBe('SUBMITTED');
      expect(lab.labOrderEvents).toHaveLength(1);
      const sent = lab.labOrderEvents[0];
      expect(sent.type).toBe('LabOrderIssued'); expect(sent.data.digestSha256).toBe(d.digestSha256); expect(sent.data.consentToken).toBe('ct_synthetic'); expect(sent.data.prescriber.licenceVerified).toBe(true);
      expect(validateEvent('LabOrderIssued', sent).valid).toBe(true);
      const orderBody = lab.callsTo('POST', '/orders')[0].body;
      expect(orderBody.electronicOrder).toEqual({ labOrderId: 'lo_c2', version: 1, digestSha256: d.digestSha256 });
      expect(orderBody.vaultConsentToken).toMatch(/^kxlo1\./); expect(orderBody.consentChannels).toEqual([toWire('KIORLY_VAULT')]); // the booking is the patient's request for the vault copy
      expect(lab.contractViolations).toEqual([]);
      // a refusing lab: no booking, refund
      lab.reset(); lab.labTests = BASE.map((t) => ({ ...t })); lab.orderEventMode = 'reject';
      await clinicEvent('LabOrderIssued', issuedData('lo_c3'), 'lo_c3');
      const r = await bookClinicOrder('lo_c3');
      expect(r.row.status).toBe('REJECTED');
      expect(lab.callsTo('POST', '/orders')).toHaveLength(0); // never created at the lab
      expect((await c.prisma.labOrder.findUniqueOrThrow({ where: { id: r.o.id } })).labBookingId).toBeNull(); // the order is free again
    });

    it('an order cancelled or superseded between booking and submission is not sent', async () => {
      await enable(); await link();
      await clinicEvent('LabOrderIssued', issuedData('lo_c4'), 'lo_c4');
      const o = await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_c4' } });
      const slot = futureSlot(30); lab.slots = [slot];
      const b = (await c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: '1 Nile St' }, labOrderId: o.id }).expect(201)).body;
      await clinicEvent('LabOrderCancelled', { labOrderId: 'lo_c4', clinicId: CLINIC, patientRef: 'pat_clinic_7', version: 1, reasonCode: 'ISSUED_IN_ERROR', cancelledAt: NOW() }, 'lo_c4');
      await c.http().post(`/api/v1/pay/fake-checkout/${b.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200); await c.get(OutboxService).processBatch();
      expect((await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('REJECTED');
      expect(lab.labOrderEvents).toHaveLength(0); expect(lab.callsTo('POST', '/orders')).toHaveLength(0);
    });

    it('lab events about the order reach the issuing Clinic with its own order id and never the Kiorly subject; a cancel after booking reaches the lab', async () => {
      await enable(); await link();
      await clinicEvent('LabOrderIssued', issuedData('lo_c5'), 'lo_c5');
      const { row } = await bookClinicOrder('lo_c5');
      const oid = row.partnerOrderId!;
      await labEvent('LabOrderStatusChanged', { orderId: oid, orderNumber: 'TL-1', source: 'KIORLY_BOOKING', sourceRef: row.id, labOrderId: 'lo_c5', previousStatus: 'AWAITING_COLLECTION', nextStatus: 'COLLECTED' }).then((r) => expect(r.status).toBe(200));
      await labEvent('LabResultReleased', { reportId: 'rep_c5', orderId: oid, labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, signedAt: NOW(), secureLink: 'https://lab.example.test/r/c5', channels: [toWire('KIORLY_VAULT')] });
      await labEvent('LabStructuredResultsShared', { reportId: 'rep_c5', orderId: oid, reportVersion: 1, patientRef: 'sub_amira', consentToken: 'ct_v', consentEvidence: { capturedAt: NOW(), channel: toWire('KIORLY_VAULT'), scope: [toWire('KIORLY_VAULT')] }, performingLab: { labId: 'lab_1', name: 'Nile Lab' }, releasedAt: NOW(), items: [{ analyteName: 'Hb', valueType: 'NUMERIC', value: 13.5, unit: 'g/dL', ucumUnit: 'g/dL', method: 'Analyzer X' }] });
      await labEvent('LabCriticalEscalated', { alertId: 'calert_1', orderId: oid, level: 1 });
      await labEvent('LabReportRevoked', { reportId: 'rep_c5', orderId: oid, labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, reasonCode: 'WRONG_PATIENT', revokedAt: NOW() });
      const got = c.kiorly.labDocEvents;
      expect(got.map((e) => e.type)).toEqual(['LabOrderStatusChanged', 'LabResultReleased', 'LabStructuredResultsShared', 'LabCriticalEscalated', 'LabReportRevoked']);
      const status = got[0]!.data;
      expect([status.sourceRef, status.labOrderId, status.clinicId, status.source]).toEqual(['lo_c5', 'lo_c5', CLINIC, 'KIORLY_CLINIC']);
      for (const e of got) { expect(JSON.stringify(e)).not.toContain('sub_amira'); expect(e.data.clinicId).toBe(CLINIC); expect(e.data.labOrderId).toBe('lo_c5'); }
      expect(got[1]!.data.patientRef).toBe('pat_clinic_7'); // the Clinic's own reference
      // a Clinic cancel after booking goes to the lab that holds the order
      lab.labOrderEvents = [];
      await clinicEvent('LabOrderCancelled', { labOrderId: 'lo_c5', clinicId: CLINIC, patientRef: 'pat_clinic_7', version: 1, reasonCode: 'PATIENT_REQUEST', cancelledAt: NOW() }, 'lo_c5');
      expect(lab.labOrderEvents.map((e) => e.type)).toEqual(['LabOrderCancelled']);
    });

    it('an unreachable Clinic makes the lab webhook fail so the lab retries; a definitive 404 from the Clinic is not retried; an external doctor order is never forwarded', async () => {
      await enable(); await link();
      await clinicEvent('LabOrderIssued', issuedData('lo_c6'), 'lo_c6');
      const { row } = await bookClinicOrder('lo_c6');
      c.kiorly.labEventMode = '5xx';
      const down = await labEvent('LabResultReleased', { reportId: 'rep_c6', orderId: row.partnerOrderId!, labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, signedAt: NOW(), secureLink: 'https://lab.example.test/r/c6', channels: [toWire('KIORLY_VAULT')] });
      expect(down.status).toBe(500);
      c.kiorly.labEventMode = '404';
      const unk = await labEvent('LabResultReleased', { reportId: 'rep_c6', orderId: row.partnerOrderId!, labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, signedAt: NOW(), secureLink: 'https://lab.example.test/r/c6', channels: [toWire('KIORLY_VAULT')] });
      expect(unk.status).toBe(200);
      // external doctor
      c.kiorly.labEventMode = undefined; c.kiorly.labDocEvents = [];
      await c.prisma.labOrder.update({ where: { id: row.labOrderId! }, data: { issuerKind: 'EXTERNAL_DOCTOR' } });
      await labEvent('LabOrderStatusChanged', { orderId: row.partnerOrderId!, orderNumber: 'TL-9', source: 'KIORLY_BOOKING', sourceRef: row.id, previousStatus: 'AWAITING_COLLECTION', nextStatus: 'COLLECTED' });
      expect(c.kiorly.labDocEvents).toHaveLength(0);
    });
  });

  describe('critical acknowledgement Clinic -> Lab', () => {
    it('goes only to the lab that raised it, for the issuing clinic and a matching order; anything else is not sent (the lab keeps escalating)', async () => {
      await enable(); await link();
      await clinicEvent('LabOrderIssued', issuedData('lo_c7'), 'lo_c7');
      const { row } = await bookClinicOrder('lo_c7');
      const ack = (over: Record<string, unknown> = {}) => ({ alertId: 'calert_7', orderId: row.partnerOrderId, labOrderId: 'lo_c7', clinicId: CLINIC, acknowledgedBy: { id: 'dr_1', role: 'DOCTOR' }, acknowledgedAt: NOW(), channel: 'CLINIC_UI', ...over });
      expect((await clinicEvent('LabCriticalAcknowledged', ack(), 'calert_7')).body.status).toBe('APPLIED');
      expect(lab.criticalAcks).toHaveLength(1);
      const sent = lab.criticalAcks[0];
      expect(validateEvent('LabCriticalAcknowledged', sent).valid).toBe(true);
      expect([sent.data.alertId, sent.data.orderId, sent.data.labOrderId]).toEqual(['calert_7', row.partnerOrderId, 'lo_c7']);
      expect(JSON.stringify(sent)).not.toMatch(/value|result/i);
      await clinicEvent('LabCriticalAcknowledged', ack({ clinicId: 'cl_other' }), 'a2'); // another clinic
      await clinicEvent('LabCriticalAcknowledged', ack({ orderId: 'lbo_nope', labOrderId: 'lo_nope' }), 'a3'); // no such order
      await clinicEvent('LabCriticalAcknowledged', { alertId: 'x' }, 'a4'); // malformed
      expect(lab.criticalAcks).toHaveLength(1);
      lab.ackMode = '404'; // the lab cannot match the alert: ignored here, never retried forever
      expect((await clinicEvent('LabCriticalAcknowledged', ack({ alertId: 'calert_8' }), 'a5')).body.status).toBe('IGNORED');
    });
  });

  describe('telemedicine order from the Clinic reports back too', () => {
    it('a doctor-issued Kiorly telemedicine order that carries the Clinic order id gets its events forwarded to that Clinic', async () => {
      await enable();
      const st = new Date(Date.now() + 10 * 60_000); const slot = { startsAt: st.toISOString(), endsAt: new Date(st.getTime() + 30 * 60_000).toISOString() }; c.kiorly.slots = [slot];
      const pid = await seedProvider(c); 
      const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201);
      await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
      await c.prisma.bookingIntent.update({ where: { id: h.body.id }, data: { telehealth: { sessionId: 'ths_1', joinUrl: 'https://clinic.example.test/join/abc', state: 'SCHEDULED' } } });
      const prov = await c.prisma.provider.findUniqueOrThrow({ where: { id: pid } });
      const path = `/api/v1/telemedicine/clinician/bookings/${h.body.id}/lab-orders`; const raw = JSON.stringify({ labOrderId: 'lo_tm_1', tests: TESTS, prescriber: { id: prov.clinicianId, name: 'Dr Tele', licenceNo: 'LIC-9', licenceVerified: true, profession: 'PHYSICIAN' } });
      await c.http().post(path).set(productHeaders('kiorly-clinic', path, undefined, 'POST', raw)).set('Content-Type', 'application/json').send(raw).expect(201);
      const o = await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_tm_1' } });
      expect(o.issuerKind).toBe('KIORLY_TELEMEDICINE'); expect(o.clinicId).toBe(h.body.clinicId ?? o.clinicId);
      const { row } = await bookClinicOrder('lo_tm_1');
      const sent = lab.labOrderEvents[0];
      expect(validateEvent('LabOrderIssued', sent).valid).toBe(true);
      expect(sent.data.prescriber).toMatchObject({ licenceNo: 'LIC-9', licenceVerified: true }); expect(sent.data.consentToken).toMatch(/^kxlo1\./); expect(sent.data.patientRef).toBe('sub_amira');
      await labEvent('LabOrderStatusChanged', { orderId: row.partnerOrderId!, orderNumber: 'TL-2', source: 'KIORLY_BOOKING', sourceRef: row.id, previousStatus: 'AWAITING_COLLECTION', nextStatus: 'COLLECTED' });
      expect(c.kiorly.labDocEvents.map((e) => [e.type, e.data.sourceRef, e.data.clinicId])).toEqual([['LabOrderStatusChanged', 'lo_tm_1', o.clinicId]]);
      // a Clinic order event with the same id arrives later: first writer wins
      await link();
      await c.webhook('LabOrderIssued', issuedData('lo_tm_1', 1, { clinicId: o.clinicId }), { aggregateId: 'lo_tm_1' });
      expect((await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_tm_1' } })).issuerKind).toBe('KIORLY_TELEMEDICINE');
    });
  });

  describe('facility records and the ops maker-checker', () => {
    const post = (body: object, product = 'kiorly-lab') => { const path = '/api/v1/lab/facility-records'; const raw = JSON.stringify(body); return c.http().post(path).set(productHeaders(product, path, undefined, 'POST', raw)).set('Content-Type', 'application/json').set('X-Kiorly-Event-Id', 'evt_f1').send(raw); };
    it('the Lab posts verification state; only the Lab may; accreditation is shown only from a VERIFIED, unexpired record', async () => {
      await post({ labId: 'lab_1', name: 'Nile Lab', verification: 'VERIFIED', accreditationBody: 'Synthetic Body', accreditationValidUntil: new Date(Date.now() + 30 * 86_400_000).toISOString() }).expect(200);
      await post({ labId: 'lab_1', verification: 'VERIFIED' }, 'kiorly-clinic').expect(403);
      await post({ labId: 'lab 1', verification: 'VERIFIED' }).expect(400);
      await post({ labId: 'lab_1', verification: 'MAYBE' }).expect(400);
      const q = (await c.http().get('/api/v1/admin/lab/facility-review').set(admin).expect(200)).body as any[];
      expect(q.find((r) => r.labId === 'lab_1')?.shownAs).toBe('VERIFIED');
      await post({ labId: 'lab_1', name: 'Nile Lab', verification: 'REVOKED' }).expect(200);
      expect((await c.http().get('/api/v1/admin/lab/facility-review').set(admin)).body.find((r: any) => r.labId === 'lab_1').shownAs).toBe('NOT_VERIFIED');
    });

    it('a decision needs two different ops users; the Lab applies its own rules and a refusal is recorded, not hidden', async () => {
      await post({ labId: 'lab_1', name: 'Nile Lab', verification: 'NOT_VERIFIED' }).expect(200);
      const a = await c.as('ops_a', { roles: ['ops_admin'] }); const b = await c.as('ops_b', { roles: ['ops_admin'] });
      await c.http().post('/api/v1/admin/lab/facility-review/lab_1/proposals').set(auth).send({ action: 'APPROVE' }).expect(403); // a patient
      await c.http().post('/api/v1/admin/lab/facility-review/lab_1/proposals').set(a).send({ action: 'SPEED_UP' }).expect(400);
      await c.http().post('/api/v1/admin/lab/facility-review/lab_1/proposals').set(a).send({ action: 'REVOKE' }).expect(400); // a reason is required
      await c.http().post('/api/v1/admin/lab/facility-review/lab_none/proposals').set(a).send({ action: 'APPROVE' }).expect(404);
      const p = (await c.http().post('/api/v1/admin/lab/facility-review/lab_1/proposals').set(a).send({ action: 'APPROVE', note: 'licence checked (synthetic)' }).expect(201)).body;
      await c.http().post('/api/v1/admin/lab/facility-review/lab_1/proposals').set(b).send({ action: 'REJECT', note: 'x' }).expect(409); // one at a time
      await c.http().post(`/api/v1/admin/lab/facility-review/proposals/${p.id}/confirm`).set(a).expect(403); // the proposer cannot confirm
      expect(lab.facilityDecisions).toHaveLength(0);
      const ok = (await c.http().post(`/api/v1/admin/lab/facility-review/proposals/${p.id}/confirm`).set(b).expect(200)).body;
      expect([ok.status, ok.labAnswer, ok.decidedBy]).toEqual(['SENT', 'VERIFIED', 'ops_b']);
      expect(lab.facilityDecisions[0]).toMatchObject({ action: 'APPROVE', reviewerRef: 'ops_a', approverRef: 'ops_b', labId: null });
      await c.http().post(`/api/v1/admin/lab/facility-review/proposals/${p.id}/confirm`).set(b).expect(409); // once
      // refused by the Lab
      lab.facilityMode = 'refuse';
      const p2 = (await c.http().post('/api/v1/admin/lab/facility-review/lab_1/proposals').set(a).send({ action: 'APPROVE' }).expect(201)).body;
      const r2 = (await c.http().post(`/api/v1/admin/lab/facility-review/proposals/${p2.id}/confirm`).set(b).expect(200)).body;
      expect([r2.status, r2.labAnswer]).toEqual(['REFUSED', 'TWO_REVIEWERS_REQUIRED']);
      // withdrawn
      lab.facilityMode = undefined;
      const p3 = (await c.http().post('/api/v1/admin/lab/facility-review/lab_1/proposals').set(a).send({ action: 'SUSPEND', note: 'complaint under review' }).expect(201)).body;
      expect((await c.http().post(`/api/v1/admin/lab/facility-review/proposals/${p3.id}/cancel`).set(b).expect(200)).body.status).toBe('CANCELLED');
      expect((await c.http().get('/api/v1/admin/lab/facility-review/proposals?status=SENT').set(admin)).body).toHaveLength(1);
      void signControlPlaneRequest;
    });
  });
});
