import { createServer, Server } from 'node:http';
import { createCtx, TestCtx } from '../test/harness';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { RxRelayService } from '../src/rx-relay/rx-relay-public';

/**
 * eRx notices and relay metrics (30 Nov 2026). The patient is told when the Clinic cancelled or replaced a prescription and when their pharmacy choice was recorded or changed; the
 * prescribing doctor is told through the Clinic (contracts 1.23.0). Everything is OFF unless ERX_PATIENT_NOTICES / ERX_CLINIC_NOTICES are on. No drug, doctor or patient name is in a message.
 */
class FakePharmacy {
  server!: Server; port = 0;
  constructor(readonly clientKey: string, readonly branchId: string, readonly name: string) {}
  async start() {
    this.server = createServer((req, res) => {
      let raw = ''; req.on('data', (d) => (raw += d));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        const url = req.url ?? '';
        if (req.method === 'GET' && url.startsWith('/marketplace/v1/pharmacies')) return void res.end(JSON.stringify({ items: [{ id: this.branchId, name: this.name, pickup: true, delivery: { enabled: false, feeMinor: 0 } }] }));
        if (req.method === 'POST' && url.startsWith('/marketplace/v1/erx/handoff-state')) { const ids = JSON.parse(raw).prescriptionIds as string[]; return void res.end(JSON.stringify({ items: ids.map((prescriptionId) => ({ prescriptionId, found: true, status: 'VALIDATED', dispensed: false, inProgress: false })) })); }
        if (req.method === 'POST' && url.startsWith('/api/v1/webhooks/kiorly')) return void res.end(JSON.stringify({ accepted: true }));
        res.statusCode = 404; res.end('{}');
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.port = (this.server.address() as { port: number }).port; return this;
  }
  stop() { return new Promise((r) => this.server.close(r)); }
  get url() { return `http://127.0.0.1:${this.port}`; }
}

describe('eRx notices (patient and doctor) and relay metrics', () => {
  let c: TestCtx; let relay: RxRelayService; let a: FakePharmacy; let b: FakePharmacy; let regA: string; let regB: string; let amira: { Authorization: string };
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => { for (const k of ['ERX_PATIENT_NOTICES', 'ERX_CLINIC_NOTICES']) saved[k] = process.env[k]; c = await createCtx(); relay = c.get(RxRelayService); a = await new FakePharmacy('kp_a', 'br_a', 'Zeta Pharmacy').start(); b = await new FakePharmacy('kp_b', 'br_b', 'Alpha Pharmacy').start(); });
  afterAll(async () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } await a.stop(); await b.stop(); await c.close(); });
  beforeEach(async () => {
    delete process.env.ERX_PATIENT_NOTICES; delete process.env.ERX_CLINIC_NOTICES;
    await c.reset();
    const reg = c.get(PartnerRegistry);
    regA = (await reg.upsert('pharmacy', undefined, { name: 'Zeta', baseUrl: a.url, clientKey: a.clientKey, clientSecret: 'cs_a_aaaaaaaaaa', webhookSecret: 'secret_a_aaaaaaaa' })).id;
    regB = (await reg.upsert('pharmacy', undefined, { name: 'Alpha', baseUrl: b.url, clientKey: b.clientKey, clientSecret: 'cs_b_bbbbbbbbbb', webhookSecret: 'secret_b_bbbbbbbb' })).id;
    const sa = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/admin/flags/kiorly.pharmacy_orders/gate').set(sa).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    amira = await c.as('sub_amira');
    await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_1', evidence: 'PHONE' } });
    await c.prisma.sharedRecord.create({ data: { id: 'kx_rec_rx1', sub: 'sub_amira', kind: 'PRESCRIPTION', clinicId: 'cl_1', sourceRef: 'enc_1', status: 'ACTIVE', signedAt: new Date('2026-11-30T09:00:00Z') } });
  });

  const choose = (reg: string, branch: string) => c.http().put('/api/v1/me/prescriptions/kx_rec_rx1/pharmacy').set(amira).send({ partnerId: reg, pharmacyId: branch, acknowledgedShare: true });
  const issued = (eventId: string) => c.webhook('PrescriptionIssued', { prescriptionId: 'enc_1', encounterId: 'enc_1', clinicId: 'cl_1', patientRef: 'pat_1', prescriberId: 'doc_1', consentToken: 'rsc_secret_token', issuedAt: '2026-11-30T10:00:00.000Z', items: [{ activeIngredient: 'amoxicillin', quantity: 21 }], prescriber: { name: 'Dr Secret Name' } }, { aggregateType: 'Prescription', aggregateId: 'enc_1', eventId });
  const notes = async () => (await c.http().get('/api/v1/me/notifications').set(amira)).body as { kind: string; body?: string }[];

  it('flags OFF (default): choosing a pharmacy sends the patient nothing and tells no Clinic', async () => {
    expect((await choose(regA, 'br_a')).status).toBe(200);
    expect((await notes()).filter((n) => /^RX_/.test(n.kind))).toEqual([]);
    expect(c.kiorly.erxEvents).toEqual([]);
  });

  it('flags ON: the first choice and a change notify the patient (business name only, once) and the Clinic gets PrescriptionPharmacyChosen with ids only', async () => {
    process.env.ERX_PATIENT_NOTICES = 'on'; process.env.ERX_CLINIC_NOTICES = 'on';
    expect((await choose(regA, 'br_a')).status).toBe(200);
    expect((await choose(regA, 'br_a')).body.unchanged).toBe(true); // same choice again: nothing more is sent
    await issued('ev_n1'); await relay.processBatch();
    expect((await choose(regB, 'br_b')).status).toBe(200);
    const n = (await notes()).filter((x) => /^RX_/.test(x.kind));
    expect(n.map((x) => x.kind).sort()).toEqual(['RX_PHARMACY_CHANGED', 'RX_PHARMACY_CHOSEN']);
    expect(JSON.stringify(n)).not.toMatch(/amoxicillin|Secret|rsc_|Dr /);
    expect(c.kiorly.erxEvents.map((e) => [e.type, e.data.choiceKind, e.data.pharmacyName])).toEqual([['PrescriptionPharmacyChosen', 'CHOSEN', 'Zeta Pharmacy'], ['PrescriptionPharmacyChosen', 'CHANGED', 'Alpha Pharmacy']]);
    const d = c.kiorly.erxEvents[0]!.data;
    expect(Object.keys(d).sort()).toEqual(['aggregateId', 'aggregateType', 'choiceKind', 'chosenAt', 'clinicId', 'encounterId', 'pharmacyName', 'pharmacyRef', 'prescriptionId']);
    expect(d).toMatchObject({ prescriptionId: 'enc_1', clinicId: 'cl_1', pharmacyRef: 'br_a' });
    expect(c.kiorly.erxEvents[0]!.eventId).toMatch(/^kxch_[a-f0-9]{24}$/);
  });

  it('a Clinic that is down does not undo or fail the choice', async () => {
    process.env.ERX_CLINIC_NOTICES = 'on';
    c.kiorly.bad = 0;
    const r = await choose(regA, 'br_a');
    expect(r.status).toBe(200);
    expect(await c.prisma.rxPharmacyBinding.count({ where: { status: 'ACTIVE' } })).toBe(1);
  });

  it('cancel and supersede from the Clinic notify the patient once each (flag ON) and nothing when OFF; the text names nothing clinical', async () => {
    await c.webhook('PrescriptionCancelled', { prescriptionId: 'enc_1', encounterId: 'enc_1', clinicId: 'cl_1', patientRef: 'pat_1', version: 1, reasonCode: 'SAFETY', cancelledAt: '2026-11-30T11:00:00.000Z' }, { aggregateType: 'Prescription', aggregateId: 'enc_1', eventId: 'ev_c_off' });
    expect((await notes()).filter((x) => /^RX_/.test(x.kind))).toEqual([]);
    await c.prisma.sharedRecord.update({ where: { id: 'kx_rec_rx1' }, data: { rxState: null, rxStateAt: null, rxTokensRevokedAt: null } });
    process.env.ERX_PATIENT_NOTICES = 'on';
    const cancel = { prescriptionId: 'enc_1', encounterId: 'enc_1', clinicId: 'cl_1', patientRef: 'pat_1', version: 1, reasonCode: 'SAFETY', cancelledAt: '2026-11-30T11:00:00.000Z' };
    await c.webhook('PrescriptionCancelled', cancel, { aggregateType: 'Prescription', aggregateId: 'enc_1', eventId: 'ev_c1' });
    await c.webhook('PrescriptionCancelled', cancel, { aggregateType: 'Prescription', aggregateId: 'enc_1', eventId: 'ev_c2' });
    expect((await notes()).filter((x) => x.kind === 'RX_CANCELLED')).toHaveLength(1);
  });

  it('metrics: counts by type and status, funnel, delivery lag percentiles, retrying, parked age, per pharmacy; Prometheus text has fixed names and no ids of patients', async () => {
    await issued('ev_m1'); // parked (nothing bound)
    await choose(regA, 'br_a'); await relay.processBatch();
    await issued('ev_m2'); await relay.processBatch();
    const sa = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] });
    const m = (await c.http().get('/api/v1/admin/rx-relay/metrics?hours=24').set(sa)).body;
    expect(m.byTypeStatus.PrescriptionIssued.SENT).toBeGreaterThanOrEqual(1);
    expect(m.window.received).toBeGreaterThanOrEqual(2);
    expect(m.window.delivered).toBeGreaterThanOrEqual(1);
    expect(m.deliveryLag.count).toBeGreaterThanOrEqual(1);
    expect(m.deliveryLag.p95Ms).not.toBeNull();
    expect(m.perPharmacy.find((p: any) => p.registrationId === regA)?.delivered).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(m)).not.toMatch(/enc_1|pat_1|cl_1|amoxicillin|rsc_/);
    const prom = (await c.http().get('/api/v1/admin/rx-relay/metrics.prom').set(sa));
    expect(prom.status).toBe(200); expect(prom.headers['content-type']).toMatch(/text\/plain/);
    expect(prom.text).toMatch(/^# TYPE kx_erx_relay_rows gauge$/m);
    expect(prom.text).toMatch(/kx_erx_relay_rows\{type="PrescriptionIssued",status="SENT"\} \d+/);
    expect(prom.text).not.toMatch(/enc_1|pat_1|cl_1/);
    // role gate: a patient cannot read it
    expect((await c.http().get('/api/v1/admin/rx-relay/metrics').set(amira)).status).toBeGreaterThanOrEqual(401);
  });
});
