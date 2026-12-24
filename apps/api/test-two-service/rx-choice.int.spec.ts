import { createServer, Server } from 'node:http';
import { createCtx, TestCtx } from '../test/harness';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { RxRelayService } from '../src/rx-relay/rx-relay-public';

/**
 * eRx P2-5 (30 Nov 2026): the patient chooses the pharmacy for an issued prescription. The "pharmacy" is a real HTTP server: it answers the machine API (pharmacy list, read-only hand-off state)
 * and the signed inbound webhook, so the whole path (choice -> binding -> relay delivery -> cancellation of the old hand-off) runs through the real Kiorly API.
 */
interface Seen { type: string; eventId: string; branch: string | undefined; body: any }
class FakePharmacy {
  server!: Server; port = 0; seen: Seen[] = []; dispensed = false; stateDown = false; handoffAsked: string[][] = [];
  constructor(readonly clientKey: string, readonly secret: string, readonly branchId: string, readonly name: string, readonly extra: Record<string, unknown> = {}) {}
  async start() {
    this.server = createServer((req, res) => {
      let raw = ''; req.on('data', (d) => (raw += d));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        const url = req.url ?? '';
        if (req.method === 'GET' && url.startsWith('/marketplace/v1/pharmacies')) return void res.end(JSON.stringify({ items: [{ id: this.branchId, name: this.name, pickup: true, delivery: { enabled: false, feeMinor: 0 }, prepMinutes: 15, ...this.extra }] }));
        if (req.method === 'POST' && url.startsWith('/marketplace/v1/erx/handoff-state')) {
          if (this.stateDown) { res.statusCode = 503; return void res.end('{}'); }
          const ids = JSON.parse(raw).prescriptionIds as string[]; this.handoffAsked.push(ids);
          return void res.end(JSON.stringify({ items: ids.map((prescriptionId) => ({ prescriptionId, found: true, status: 'VALIDATED', dispensed: this.dispensed, inProgress: false })) }));
        }
        if (req.method === 'POST' && url.startsWith('/api/v1/webhooks/kiorly')) {
          const body = JSON.parse(raw); this.seen.push({ type: body.type, eventId: body.eventId, branch: req.headers['x-kiorly-branch-id'] as string | undefined, body });
          return void res.end(JSON.stringify({ accepted: true }));
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.port = (this.server.address() as { port: number }).port; return this;
  }
  stop() { return new Promise((r) => this.server.close(r)); }
  get url() { return `http://127.0.0.1:${this.port}`; }
}

describe('eRx P2-5: the patient chooses (and may change) the pharmacy', () => {
  let c: TestCtx; let relay: RxRelayService; let a: FakePharmacy; let b: FakePharmacy; let regA: string; let regB: string; let amira: { Authorization: string }; let other: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); relay = c.get(RxRelayService); a = await new FakePharmacy('kp_a', 'secret_a_aaaaaaaa', 'br_a', 'Zeta Pharmacy', { commissionBps: 900, rank: 1, sponsored: true }).start(); b = await new FakePharmacy('kp_b', 'secret_b_bbbbbbbb', 'br_b', 'alpha Pharmacy').start(); });
  afterAll(async () => { await a.stop(); await b.stop(); await c.close(); });
  beforeEach(async () => {
    await c.reset(); a.seen = []; b.seen = []; a.dispensed = false; b.dispensed = false; a.stateDown = false; a.handoffAsked = [];
    const reg = c.get(PartnerRegistry);
    regA = (await reg.upsert('pharmacy', undefined, { name: 'Zeta', baseUrl: a.url, clientKey: a.clientKey, clientSecret: 'cs_a_aaaaaaaaaa', webhookSecret: a.secret })).id;
    regB = (await reg.upsert('pharmacy', undefined, { name: 'Alpha', baseUrl: b.url, clientKey: b.clientKey, clientSecret: 'cs_b_bbbbbbbbbb', webhookSecret: b.secret })).id;
    const sa = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/admin/flags/kiorly.pharmacy_orders/gate').set(sa).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    amira = await c.as('sub_amira'); other = await c.as('sub_other');
    await c.prisma.sharedRecord.create({ data: { id: 'kx_rec_rx1', sub: 'sub_amira', kind: 'PRESCRIPTION', clinicId: 'cl_1', sourceRef: 'enc_1', status: 'ACTIVE', signedAt: new Date() } });
  });

  const issued = (enc = 'enc_1', o: { eventId?: string; version?: number } = {}) => c.webhook('PrescriptionIssued', {
    prescriptionId: (o.version ?? 1) === 1 ? enc : `${enc}:v${o.version}`, encounterId: enc, clinicId: 'cl_1', patientRef: 'pat_1', prescriberId: 'doc_1', consentToken: 'rsc_secret_token', issuedAt: '2026-11-30T10:00:00.000Z', version: o.version ?? 1,
    items: [{ activeIngredient: 'amoxicillin', strength: '500 mg', quantity: 21, quantitySource: 'PRESCRIBER' }], prescriber: { name: 'Dr Secret Name' },
  }, { aggregateType: 'Prescription', aggregateId: enc, eventId: o.eventId });
  const clinicCancel = (enc = 'enc_1', eventId = 'ev_c1') => c.webhook('PrescriptionCancelled', { prescriptionId: enc, encounterId: enc, clinicId: 'cl_1', patientRef: 'pat_1', version: 1, reasonCode: 'SAFETY', cancelledAt: '2026-11-30T11:00:00.000Z' }, { aggregateType: 'Prescription', aggregateId: enc, eventId });
  const view = (who = amira, id = 'kx_rec_rx1') => c.http().get(`/api/v1/me/prescriptions/${id}/pharmacy`).set(who);
  const choose = (reg: string, branch: string, who = amira, ack = true, id = 'kx_rec_rx1') => c.http().put(`/api/v1/me/prescriptions/${id}/pharmacy`).set(who).send({ partnerId: reg, pharmacyId: branch, acknowledgedShare: ack });
  // Minimisation (#470): the pharmacy gets the clinic's patientRef only; the Passport subject and any marketplace-side identifier never reach it.
  const expectNoRawPatientId = (...seen: Seen[]) => { for (const s of seen) { expect(s.body).not.toHaveProperty('sub'); expect(s.body.data ?? {}).not.toHaveProperty('sub'); expect(JSON.stringify(s.body)).not.toMatch(/sub_amira|sub_other/); expect(s.body.data.patientRef).toBe('pat_1'); } };
  const rows = (where: object = {}) => c.prisma.rxRelayDelivery.findMany({ where, orderBy: { seq: 'asc' } });

  it('lists connected pharmacies by name only, shows nothing about commission or rank, and says what is shared', async () => {
    const r = await view();
    expect(r.status).toBe(200);
    expect(r.body.eligible.map((p: any) => p.name)).toEqual(['alpha Pharmacy', 'Zeta Pharmacy']);
    expect(Object.keys(r.body.eligible[0]).sort()).toEqual(['deliveryEnabled', 'id', 'name', 'partnerId', 'pickup']);
    expect(JSON.stringify(r.body)).not.toMatch(/commission|rank|sponsor|900|bps/i);
    expect(r.body.dataShared).toEqual(['MEDICINES_AND_DOSES', 'PRESCRIBER_AND_CLINIC', 'PATIENT_REFERENCE', 'CONSENT_PROOF']);
    expect(r.body).toMatchObject({ chosen: null, canChange: true, prescription: { state: 'ACTIVE' } });
  });

  it('only the owner can see or choose; the share confirmation is required; the pharmacy must be eligible', async () => {
    expect((await view(other)).status).toBe(404);
    expect((await choose(regA, 'br_a', other)).status).toBe(404);
    const noAck = await choose(regA, 'br_a', amira, false); expect(noAck.status).toBe(400); expect(noAck.body.code).toBe('SHARE_ACK_REQUIRED');
    const bad = await choose(regA, 'br_nope'); expect(bad.status).toBe(409); expect(bad.body.code).toBe('PHARMACY_NOT_ELIGIBLE');
    expect(await c.prisma.rxPharmacyBinding.count()).toBe(0);
  });

  it('the choice made BEFORE the clinic hands the prescription over: delivered to that pharmacy only, to its branch, once', async () => {
    const r = await choose(regA, 'br_a'); expect(r.status).toBe(200); expect(r.body).toMatchObject({ changed: true, unchanged: false, previousNotified: false });
    expect((await view()).body.chosen).toMatchObject({ partnerId: regA, pharmacyId: 'br_a', name: 'Zeta Pharmacy', handoff: 'NOT_SENT_BY_CLINIC' });
    expect((await issued('enc_1', { eventId: 'ev_i1' })).status).toBe(200);
    await relay.processBatch();
    expect(a.seen).toHaveLength(1); expect(b.seen).toHaveLength(0);
    expect(a.seen[0]).toMatchObject({ type: 'PrescriptionIssued', eventId: 'ev_i1', branch: 'br_a' });
    expectNoRawPatientId(a.seen[0]!);
    expect((await view()).body.chosen.handoff).toBe('DELIVERED');
    expect((await choose(regA, 'br_a')).body).toMatchObject({ unchanged: true, changed: false }); // same choice again: nothing happens
    await relay.processBatch(); expect(a.seen).toHaveLength(1);
  });

  it('a prescription already parked (no pharmacy yet) is released to the chosen pharmacy', async () => {
    await issued('enc_1', { eventId: 'ev_i2' });
    expect((await rows())[0]!.status).toBe('PARKED');
    const r = await choose(regB, 'br_b'); expect(r.body.released).toBe(1);
    await relay.processBatch();
    expect(b.seen.map((s) => s.type)).toEqual(['PrescriptionIssued']); expect(a.seen).toHaveLength(0);
    const log = await c.prisma.auditLog.findMany({ where: { action: 'rx_relay.patient_choice' } }); expect(log).toHaveLength(1); expect(JSON.stringify(log[0]!.metadata)).not.toMatch(/amoxicillin|Secret/);
  });

  it('change while nothing was dispensed: the old pharmacy is told the hand-off is cancelled, the new one gets the same signed content, the old one never hears of this prescription again and cannot be chosen back', async () => {
    await choose(regA, 'br_a'); await issued('enc_1', { eventId: 'ev_i3' }); await relay.processBatch();
    expect(a.seen).toHaveLength(1);
    const keep = await c.prisma.rxRelayDelivery.findFirstOrThrow({ where: { eventId: 'ev_i3' } });
    expect(keep.envelopeEnc).toMatch(/^v1\./); // a patient-chosen hand-off keeps its payload (encrypted) so it can still be moved
    const r = await choose(regB, 'br_b'); expect(r.status).toBe(200); expect(r.body).toMatchObject({ changed: true, previousNotified: true });
    expect(a.handoffAsked).toEqual([['enc_1']]); // the old pharmacy was asked first (read only)
    await relay.processBatch();
    const cancel = a.seen.find((s) => s.type === 'PrescriptionCancelled')!;
    expect(cancel.body.data).toMatchObject({ prescriptionId: 'enc_1', reasonCode: 'PATIENT_REQUEST', version: 1, patientRef: 'pat_1', clinicId: 'cl_1' });
    expect(JSON.stringify(cancel.body)).not.toMatch(/amoxicillin|Secret|rsc_secret/);
    const issuedB = b.seen.find((s) => s.type === 'PrescriptionIssued')!;
    expect(issuedB).toMatchObject({ eventId: 'ev_i3', branch: 'br_b' }); expect(issuedB.body.data.items[0].activeIngredient).toBe('amoxicillin');
    expectNoRawPatientId(cancel, issuedB);
    expect((await view()).body).toMatchObject({ chosen: { partnerId: regB }, withdrawnPartnerIds: [regA] });
    // later clinic events reach the new pharmacy only
    await clinicCancel(); await issued('enc_1', { eventId: 'ev_i3b', version: 2 }); await relay.processBatch();
    expect(a.seen.map((s) => s.type)).toEqual(['PrescriptionIssued', 'PrescriptionCancelled']);
    expect(b.seen.map((s) => s.type).sort()).toEqual(['PrescriptionCancelled', 'PrescriptionIssued', 'PrescriptionIssued']);
    const back = await choose(regA, 'br_a'); expect(back.status).toBe(409);
    // (the clinic cancelled: the vault copy would be withdrawn by the records module; here only the withdrawn rule is asserted)
    expect(back.body.code === 'RX_PHARMACY_WITHDRAWN' || back.body.code === 'RX_CANCELLED').toBe(true);
  });

  it('change is refused once anything was dispensed (409), and when the old pharmacy cannot answer (503): nothing changes either way', async () => {
    await choose(regA, 'br_a'); await issued('enc_1', { eventId: 'ev_i4' }); await relay.processBatch();
    a.dispensed = true;
    const v = await view(); expect(v.body).toMatchObject({ canChange: false, changeBlocked: 'RX_ALREADY_DISPENSED' });
    const no = await choose(regB, 'br_b'); expect(no.status).toBe(409); expect(no.body.code).toBe('RX_ALREADY_DISPENSED');
    a.dispensed = false; a.stateDown = true;
    const down = await choose(regB, 'br_b'); expect(down.status).toBe(503); expect(down.body.code).toBe('PHARMACY_STATE_UNKNOWN');
    expect((await view()).body.changeBlocked).toBe('PHARMACY_STATE_UNKNOWN');
    const bindings = await c.prisma.rxPharmacyBinding.findMany();
    expect(bindings).toHaveLength(1); expect(bindings[0]).toMatchObject({ registrationId: regA, status: 'ACTIVE' });
    await relay.processBatch(); expect(b.seen).toHaveLength(0); expect(a.seen.map((s) => s.type)).toEqual(['PrescriptionIssued']);
  });

  it('a change before the old pharmacy received anything simply redirects it: no cancellation is needed and nothing reaches the old one', async () => {
    await choose(regA, 'br_a');
    await issued('enc_1', { eventId: 'ev_i5' }); // queued for A, not yet delivered
    await choose(regB, 'br_b');
    await relay.processBatch();
    expect(a.seen).toHaveLength(0); expect(b.seen.map((s) => s.type)).toEqual(['PrescriptionIssued']);
    expect(a.handoffAsked).toEqual([]);
    expect((await rows({ registrationId: regA }))[0]).toMatchObject({ status: 'SKIPPED', reason: 'PHARMACY_CHANGED' });
  });

  it('a withdrawn (cancelled by the clinic) prescription cannot be sent anywhere', async () => {
    await c.prisma.sharedRecord.update({ where: { id: 'kx_rec_rx1' }, data: { rxState: 'CANCELLED' } });
    const r = await choose(regA, 'br_a'); expect(r.status).toBe(409); expect(r.body.code).toBe('RX_CANCELLED');
    expect((await view()).body.prescription.state).toBe('CANCELLED');
  });
});
