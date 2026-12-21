import { createServer, Server } from 'node:http';
import { verifyWebhook, WEBHOOK_HEADERS } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { RxRelayService } from '../src/rx-relay/rx-relay-public';

/**
 * eRx relay (30 Nov 2026): Clinic PrescriptionIssued / PrescriptionCancelled / PrescriptionSuperseded are forwarded, signed, to the pharmacy the prescription is bound to.
 * The "pharmacy" here is a real HTTP server that verifies the signature exactly as kiorly-pharmacy does (client key selects the secret) and de-duplicates on eventId.
 */
interface Seen { type: string; eventId: string; clientKey: string; sigOk: boolean; body: any; idemKey: string }
class FakePharmacy {
  server!: Server; port = 0; seen: Seen[] = []; mode: 'ok' | '503' | '403' = 'ok'; ids = new Set<string>();
  constructor(readonly clientKey: string, readonly secret: string) {}
  async start() {
    this.server = createServer((req, res) => {
      let raw = ''; req.on('data', (d) => (raw += d));
      req.on('end', () => {
        const h = req.headers as Record<string, string>;
        const sigOk = verifyWebhook({ secret: this.secret, body: raw, timestamp: h[WEBHOOK_HEADERS.timestamp.toLowerCase()], signature: h[WEBHOOK_HEADERS.signature.toLowerCase()] }).ok && h[WEBHOOK_HEADERS.clientKey.toLowerCase()] === this.clientKey && req.url === '/api/v1/webhooks/kiorly' && req.method === 'POST';
        res.setHeader('content-type', 'application/json');
        if (!sigOk) { res.statusCode = 401; return void res.end(JSON.stringify({ code: 'BAD_SIGNATURE' })); }
        if (this.mode === '503') { res.statusCode = 503; return void res.end('{}'); }
        if (this.mode === '403') { res.statusCode = 403; return void res.end(JSON.stringify({ code: 'STANDALONE_MODE', message: 'Amira amoxicillin' })); }
        const body = JSON.parse(raw);
        const dup = this.ids.has(body.eventId); this.ids.add(body.eventId);
        this.seen.push({ type: body.type, eventId: body.eventId, clientKey: h[WEBHOOK_HEADERS.clientKey.toLowerCase()]!, sigOk, body, idemKey: h['idempotency-key']! });
        res.end(JSON.stringify({ accepted: true, ...(dup ? { duplicate: true } : {}) }));
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.port = (this.server.address() as { port: number }).port; return this;
  }
  stop() { return new Promise((r) => this.server.close(r)); }
  get url() { return `http://127.0.0.1:${this.port}`; }
}

describe('eRx relay: Clinic prescription events to the bound pharmacy', () => {
  let c: TestCtx; let relay: RxRelayService; let ph1: FakePharmacy; let ph2: FakePharmacy; let reg1: string; let reg2: string; let ops: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); relay = c.get(RxRelayService); ph1 = await new FakePharmacy('kp_one', 'secret_one_aaaaaaaa').start(); ph2 = await new FakePharmacy('kp_two', 'secret_two_bbbbbbbb').start(); });
  afterAll(async () => { await ph1.stop(); await ph2.stop(); await c.close(); });
  beforeEach(async () => {
    await c.reset(); ph1.seen = []; ph2.seen = []; ph1.ids.clear(); ph2.ids.clear(); ph1.mode = 'ok'; ph2.mode = 'ok';
    const reg = c.get(PartnerRegistry);
    reg1 = (await reg.upsert('pharmacy', undefined, { name: 'Pharmacy One', baseUrl: ph1.url, clientKey: ph1.clientKey, clientSecret: 'cs1_aaaaaaaaaa', webhookSecret: ph1.secret })).id;
    reg2 = (await reg.upsert('pharmacy', undefined, { name: 'Pharmacy Two', baseUrl: ph2.url, clientKey: ph2.clientKey, clientSecret: 'cs2_bbbbbbbbbb', webhookSecret: ph2.secret })).id;
    ops = await c.as('ops_1', { roles: ['ops_admin'] });
  });

  const issued = (enc = 'enc_1', o: { eventId?: string; clinicId?: string; version?: number } = {}) => c.webhook('PrescriptionIssued', {
    prescriptionId: (o.version ?? 1) === 1 ? enc : `${enc}:v${o.version}`, encounterId: enc, clinicId: o.clinicId ?? 'cl_1', patientRef: 'pat_1', prescriberId: 'doc_1', consentToken: 'rsc_secret_token', issuedAt: '2026-11-30T09:00:00.000Z',
    items: [{ activeIngredient: 'amoxicillin', strength: '500 mg', quantity: 21, quantitySource: 'PRESCRIBER' }], prescriber: { name: 'Dr Secret Name' },
  }, { aggregateType: 'Prescription', aggregateId: enc, eventId: o.eventId });
  const cancelled = (enc = 'enc_1', o: { eventId?: string; clinicId?: string; version?: number } = {}) => c.webhook('PrescriptionCancelled', { prescriptionId: (o.version ?? 1) === 1 ? enc : `${enc}:v${o.version}`, encounterId: enc, clinicId: o.clinicId ?? 'cl_1', patientRef: 'pat_1', version: o.version ?? 1, reasonCode: 'ISSUED_IN_ERROR', cancelledAt: '2026-11-30T10:00:00.000Z', cancelledBy: { id: 'u1' } }, { aggregateType: 'Prescription', aggregateId: enc, eventId: o.eventId });
  const superseded = (enc = 'enc_1', o: { eventId?: string; clinicId?: string } = {}) => c.webhook('PrescriptionSuperseded', { prescriptionId: enc, supersededBy: `${enc}:v2`, encounterId: enc, clinicId: o.clinicId ?? 'cl_1', patientRef: 'pat_1', version: 1, supersededByVersion: 2, reasonCode: 'AMENDED', supersededAt: '2026-11-30T10:00:00.000Z' }, { aggregateType: 'Prescription', aggregateId: enc, eventId: o.eventId });
  const bind = (enc = 'enc_1', registrationId = reg1, clinicId = 'cl_1') => c.http().post('/api/v1/admin/rx-relay/bind').set(ops).send({ clinicId, encounterId: enc, registrationId, note: 'ops test bind' });
  const rows = (where: object = {}) => c.prisma.rxRelayDelivery.findMany({ where, orderBy: { seq: 'asc' } });

  it('no pharmacy bound: the event is recorded and PARKED, never broadcast, and ops can see it', async () => {
    expect((await issued('enc_1', { eventId: 'ev_i1' })).body.status).toBe('IGNORED');
    await relay.processBatch();
    expect(ph1.seen.length + ph2.seen.length).toBe(0);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ status: 'PARKED', reason: 'NO_PHARMACY_BOUND', registrationId: null, targetKey: 'UNBOUND', clinicId: 'cl_1', encounterId: 'enc_1' });
    const list = await c.http().get('/api/v1/admin/rx-relay').set(ops).expect(200);
    expect(list.body.stats).toMatchObject({ parked: 1, attention: true });
    expect(list.body.items[0].status).toBe('PARKED');
    expect(JSON.stringify(list.body)).not.toMatch(/amoxicillin|Secret|rsc_secret|pat_1|envelope/i);
  });

  it('the receipt never keeps drug lines, the prescriber, the patient or the consent token', async () => {
    await issued('enc_1', { eventId: 'ev_i_red' });
    const rcpt = await c.prisma.webhookReceipt.findUniqueOrThrow({ where: { eventId: 'ev_i_red' } });
    expect(JSON.stringify(rcpt.payload)).not.toMatch(/amoxicillin|Dr Secret|rsc_secret|pat_1/);
    expect((rcpt.payload as any).data.items).toBe(1);
    const row = await c.prisma.rxRelayDelivery.findFirstOrThrow({ where: { eventId: 'ev_i_red' } });
    expect(row.envelopeEnc).toMatch(/^v1\./); // held encrypted
    expect(row.envelopeEnc).not.toMatch(/amoxicillin/);
  });

  it('binding a pharmacy releases the parked Issued and delivers it signed with that pharmacy\'s own key and secret', async () => {
    await issued('enc_1', { eventId: 'ev_i2' });
    const b = await bind();
    expect(b.status).toBe(200);
    expect(b.body).toEqual({ bound: true, released: 1 });
    expect(await c.prisma.auditLog.count({ where: { action: 'rx_relay.bind' } })).toBe(1);
    expect(await relay.processBatch()).toMatchObject({ processed: 1, sent: 1, failed: 0, dead: 0 });
    expect(ph1.seen).toHaveLength(1);
    const s = ph1.seen[0]!;
    expect(s).toMatchObject({ type: 'PrescriptionIssued', eventId: 'ev_i2', clientKey: 'kp_one', sigOk: true, idemKey: `ev_i2:${reg1}` });
    expect(s.body.data).toMatchObject({ prescriptionId: 'enc_1', clinicId: 'cl_1', consentToken: 'rsc_secret_token' }); // exactly the contract payload
    expect(ph2.seen).toHaveLength(0);
    const sent = (await rows({ status: 'SENT' }))[0]!;
    expect(sent).toMatchObject({ registrationId: reg1, outcome: 'acknowledged', attempts: 1 });
    expect(sent.envelopeEnc).toBeNull(); // dropped once acknowledged
    expect((await c.http().get('/api/v1/admin/rx-relay/stats').set(ops)).body).toMatchObject({ parked: 0, sent: 1, dead: 0, attention: false });
  });

  it('a pharmacy that already received the Issued gets the cancel, and an amend (supersede + new version) goes to the same pharmacy only', async () => {
    await bind(); await issued('enc_1', { eventId: 'ev_i3' }); await relay.processBatch();
    await superseded('enc_1', { eventId: 'ev_s3' }); await issued('enc_1', { eventId: 'ev_i3b', version: 2 }); await cancelled('enc_1', { eventId: 'ev_c3', version: 2 });
    await relay.processBatch();
    expect(ph1.seen.map((x) => `${x.type}:${x.body.data.prescriptionId}`)).toEqual(['PrescriptionIssued:enc_1', 'PrescriptionSuperseded:enc_1', 'PrescriptionIssued:enc_1:v2', 'PrescriptionCancelled:enc_1:v2']);
    expect(ph2.seen).toHaveLength(0);
    expect(ph1.seen.every((x) => x.sigOk)).toBe(true);
  });

  it('a pharmacy that holds the prescription through a Kiorly ORDER receives lifecycle events, never a second copy of the Issued', async () => {
    await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_1', evidence: 'PHONE' } });
    await c.webhook('PRESCRIPTION_SHARED', { patientId: 'pat_1', scope: 'PRESCRIPTIONS', encounterId: 'enc_1', clinicId: 'cl_1', signedAt: '2026-11-30T08:00:00.000Z', items: [{ name: 'Panadol', quantity: 10 }] }, { aggregateType: 'Encounter', aggregateId: 'enc_1' });
    const rec = await c.prisma.sharedRecord.findFirstOrThrow({ where: { sub: 'sub_amira', kind: 'PRESCRIPTION', sourceRef: 'enc_1' } });
    await c.prisma.pharmacyOrder.create({ data: { id: 'kx_ph_1', sub: 'sub_amira', pharmacyId: 'ph_x', registrationId: reg2, status: 'SUBMITTED', items: [], subtotalMinor: 100, totalMinor: 100, deliveryMethod: 'PICKUP', prescriptionRecordId: rec.id } });
    await issued('enc_1', { eventId: 'ev_i4' });
    await cancelled('enc_1', { eventId: 'ev_c4' });
    await relay.processBatch();
    expect(ph2.seen.map((x) => x.type)).toEqual(['PrescriptionCancelled']);
    expect(ph1.seen).toHaveLength(0);
    expect((await rows({ type: 'PrescriptionIssued' }))[0]!.status).toBe('PARKED'); // nothing chose a pharmacy for the Issued
  });

  it('tenant isolation: the same encounter id from another clinic never reaches a pharmacy bound to the first clinic, and each pharmacy only gets its own prescriptions', async () => {
    await bind('enc_1', reg1, 'cl_1'); await bind('enc_1', reg2, 'cl_2');
    await cancelled('enc_1', { eventId: 'ev_c5a', clinicId: 'cl_1' });
    await cancelled('enc_1', { eventId: 'ev_c5b', clinicId: 'cl_2' });
    await cancelled('enc_1', { eventId: 'ev_c5c', clinicId: 'cl_3' }); // a clinic with no binding at all
    await relay.processBatch();
    expect(ph1.seen.map((x) => `${x.eventId}:${x.body.data.clinicId}`)).toEqual(['ev_c5a:cl_1']);
    expect(ph2.seen.map((x) => `${x.eventId}:${x.body.data.clinicId}`)).toEqual(['ev_c5b:cl_2']);
    expect((await rows({ eventId: 'ev_c5c' }))[0]!.status).toBe('PARKED');
    const only1 = await c.http().get(`/api/v1/admin/rx-relay?registrationId=${reg1}`).set(ops).expect(200);
    expect(only1.body.items.map((i: any) => i.clinicId)).toEqual(['cl_1']);
  });

  it('idempotent: a re-delivered webhook and a direct re-intake write one row and send once', async () => {
    await bind();
    expect((await issued('enc_1', { eventId: 'ev_i6' })).body.status).toBe('APPLIED');
    expect((await issued('enc_1', { eventId: 'ev_i6' })).body.status).toBe('DUPLICATE');
    await relay.onClinicEvent({ eventId: 'ev_i6', type: 'PrescriptionIssued', aggregateType: 'Prescription', aggregateId: 'enc_1', occurredAt: '2026-11-30T09:00:00.000Z', data: { prescriptionId: 'enc_1', clinicId: 'cl_1', patientRef: 'pat_1' } });
    expect(await rows({ eventId: 'ev_i6' })).toHaveLength(1);
    await relay.processBatch(); await relay.processBatch();
    expect(ph1.seen).toHaveLength(1);
  });

  it('a malformed event is rejected without a row; a non-prescription event is untouched', async () => {
    expect(await relay.onClinicEvent({ eventId: 'e', type: 'PrescriptionCancelled', data: { prescriptionId: 'x' } })).toMatchObject({ status: 'REJECTED', code: 'CLINIC_ID_REQUIRED' });
    expect(await rows()).toHaveLength(0);
  });

  it('retries with backoff, goes DEAD after the budget, shows in ops, and a replay after recovery delivers it', async () => {
    await bind(); await cancelled('enc_1', { eventId: 'ev_c7' });
    ph1.mode = '503';
    let t = Date.now();
    expect(await relay.processBatch(50, new Date(t))).toMatchObject({ failed: 1, sent: 0 });
    const r1 = (await rows())[0]!;
    expect(r1).toMatchObject({ status: 'FAILED', attempts: 1, lastError: 'HTTP_503', lastHttpStatus: 503 });
    expect(r1.nextAttemptAt.getTime()).toBeGreaterThan(Date.now()); // backing off
    expect((await relay.processBatch(50, new Date(Date.now()))).processed).toBe(0); // not due yet
    for (let i = 0; i < 7; i++) { t += 10 * 60_000; await relay.processBatch(50, new Date(t)); }
    const dead = (await rows())[0]!;
    expect(dead).toMatchObject({ status: 'DEAD', attempts: 8, lastError: 'HTTP_503' });
    expect(dead.deadAt).not.toBeNull();
    const list = (await c.http().get('/api/v1/admin/rx-relay?status=DEAD').set(ops).expect(200)).body;
    expect(list.stats).toMatchObject({ dead: 1, attention: true });
    expect(list.items[0]).toMatchObject({ id: dead.id, status: 'DEAD', lastError: 'HTTP_503', registrationId: reg1 });
    ph1.mode = 'ok';
    const rp = await c.http().post(`/api/v1/admin/rx-relay/${dead.id}/replay`).set(ops).expect(200);
    expect(rp.body).toEqual({ ok: true, status: 'SENT' });
    expect(ph1.seen.map((x) => x.eventId)).toEqual(['ev_c7']);
    expect(await c.prisma.auditLog.count({ where: { action: 'rx_relay.replay', resourceId: dead.id } })).toBe(1);
    await c.http().post(`/api/v1/admin/rx-relay/${dead.id}/replay`).set(ops).expect(409); // a delivered row cannot be replayed
  });

  it('a refusal that retrying cannot fix (403) is DEAD at once; the error is a closed code, never the pharmacy\'s message', async () => {
    await bind(); await cancelled('enc_1', { eventId: 'ev_c8' });
    ph1.mode = '403';
    await relay.processBatch();
    const r = (await rows())[0]!;
    expect(r).toMatchObject({ status: 'DEAD', attempts: 1, lastError: 'HTTP_403:STANDALONE_MODE' });
    expect(JSON.stringify(r)).not.toMatch(/amoxicillin|Amira/);
  });

  it('a wrong secret is refused by the pharmacy (401) and parked as DEAD for ops; fixing the registration and replaying recovers', async () => {
    await bind(); await cancelled('enc_1', { eventId: 'ev_c9' });
    await c.get(PartnerRegistry).upsert('pharmacy', reg1, { webhookSecret: 'wrong_secret_zzzzzzz' });
    await relay.processBatch();
    const r = (await rows())[0]!;
    expect(r).toMatchObject({ status: 'DEAD', lastError: 'HTTP_401:BAD_SIGNATURE' });
    await c.get(PartnerRegistry).upsert('pharmacy', reg1, { webhookSecret: ph1.secret });
    expect((await c.http().post(`/api/v1/admin/rx-relay/${r.id}/replay`).set(ops)).body.status).toBe('SENT');
  });

  it('a paused pharmacy takes no new prescription (Issued is DEAD PARTNER_INACTIVE) but still hears a cancellation', async () => {
    await bind(); await issued('enc_1', { eventId: 'ev_i10' }); await relay.processBatch(); // delivered while active
    await c.get(PartnerRegistry).upsert('pharmacy', reg1, { active: false });
    await issued('enc_1', { eventId: 'ev_i10b', version: 2 }); await cancelled('enc_1', { eventId: 'ev_c10' });
    await relay.processBatch();
    expect((await rows({ eventId: 'ev_i10b' }))[0]).toMatchObject({ status: 'DEAD', lastError: 'PARTNER_INACTIVE' });
    expect((await rows({ eventId: 'ev_c10' }))[0]!.status).toBe('SENT');
  });

  it('a crashed worker\'s claim expires and the row is delivered; two workers never send the same row twice', async () => {
    await bind(); await cancelled('enc_1', { eventId: 'ev_c11' });
    const row = (await rows())[0]!;
    await c.prisma.rxRelayDelivery.update({ where: { id: row.id }, data: { status: 'SENDING', claimedUntil: new Date(Date.now() - 1000) } });
    const [a, b] = await Promise.all([relay.processBatch(), relay.processBatch()]);
    expect(a.sent + b.sent).toBe(1);
    expect(ph1.seen).toHaveLength(1);
  });

  it('a dismissed parked event is dropped; the ops endpoints refuse non-ops callers', async () => {
    await issued('enc_1', { eventId: 'ev_i12' });
    const id = (await rows())[0]!.id;
    await c.http().get('/api/v1/admin/rx-relay').set(await c.as('sub_amira')).expect(403);
    await c.http().post(`/api/v1/admin/rx-relay/${id}/dismiss`).set(await c.as('sub_amira')).expect(403);
    expect((await c.http().post(`/api/v1/admin/rx-relay/${id}/dismiss`).set(ops).send({ note: 'not wanted' }).expect(200)).body).toEqual({ ok: true });
    expect((await rows())[0]).toMatchObject({ status: 'SKIPPED', reason: 'DISMISSED_BY_OPS', envelopeEnc: null });
  });

  it('binding refuses an unknown or paused pharmacy and a lab registration', async () => {
    expect((await bind('enc_1', 'pr_nope')).status).toBe(404);
    const lab = await c.get(PartnerRegistry).upsert('lab', undefined, { name: 'Lab', baseUrl: ph1.url, clientKey: 'kl_x', clientSecret: 'cs_lab_aaaaaaa', webhookSecret: 'wh_lab_aaaaaaa' });
    expect((await bind('enc_1', lab.id)).status).toBe(404);
    await c.get(PartnerRegistry).upsert('pharmacy', reg2, { active: false });
    expect((await bind('enc_1', reg2)).status).toBe(409);
  });

  it('ops decisions need a note (bind, dismiss), the note is audited, replay takes an optional one, and the list names the pharmacy', async () => {
    await issued('enc_1', { eventId: 'ev_n1' });
    expect((await c.http().post('/api/v1/admin/rx-relay/bind').set(ops).send({ clinicId: 'cl_1', encounterId: 'enc_1', registrationId: reg1 })).status).toBe(400);
    expect((await c.http().post('/api/v1/admin/rx-relay/bind').set(ops).send({ clinicId: 'cl_1', encounterId: 'enc_1', registrationId: reg1, note: 'x' })).status).toBe(400);
    expect((await bind()).status).toBe(200);
    await relay.processBatch();
    const list = (await c.http().get('/api/v1/admin/rx-relay').set(ops).expect(200)).body;
    expect(list.items.find((i: any) => i.eventId === 'ev_n1' && i.status === 'SENT').registrationName).toBe('Pharmacy One');
    expect(JSON.stringify(list)).not.toMatch(/amoxicillin|Secret|rsc_secret|pat_1/);
    expect((await c.http().get('/api/v1/admin/rx-relay/pharmacies').set(ops).expect(200)).body.map((p: any) => p.name).sort()).toEqual(['Pharmacy One', 'Pharmacy Two']);
    const audit = await c.prisma.auditLog.findFirstOrThrow({ where: { action: 'rx_relay.bind' } });
    expect((audit.metadata as any).note).toBe('ops test bind');
    await issued('enc_2', { eventId: 'ev_n2' });
    const parked = (await rows({ eventId: 'ev_n2' }))[0]!;
    expect((await c.http().post(`/api/v1/admin/rx-relay/${parked.id}/dismiss`).set(ops).send({})).status).toBe(400);
    await c.http().post(`/api/v1/admin/rx-relay/${parked.id}/dismiss`).set(ops).send({ note: 'duplicate of enc_1' }).expect(200);
    expect(((await c.prisma.auditLog.findFirstOrThrow({ where: { action: 'rx_relay.dismiss' } })).metadata as any).note).toBe('duplicate of enc_1');
  });

  describe('retention of delivered rows (10 year floor, default keep)', () => {
    afterEach(() => { delete process.env.RX_RELAY_HARD_DELETE; delete process.env.RX_RELAY_RETENTION_YEARS; delete process.env.RX_RELAY_CHOICE_KEEP_DAYS; });
    const seed = async () => {
      await bind('enc_1'); await issued('enc_1', { eventId: 'ev_r_old' }); await issued('enc_9', { eventId: 'ev_r_parked' }); await relay.processBatch();
      await c.prisma.rxPharmacyBinding.updateMany({ data: { source: 'CHOSEN' } }); // a patient-chosen hand-off keeps its payload
      const old = await c.prisma.rxRelayDelivery.findFirstOrThrow({ where: { eventId: 'ev_r_old' } });
      await c.prisma.rxRelayDelivery.update({ where: { id: old.id }, data: { envelopeEnc: 'v1.kept', sentAt: new Date(Date.now() - 20 * 86_400_000) } });
      return old.id;
    };
    it('payload older than the keep window is dropped; the row (ids and codes) stays; a dry run changes nothing', async () => {
      const id = await seed();
      const dry = (await c.http().get('/api/v1/admin/rx-relay/retention').set(ops).expect(200)).body;
      expect(dry).toMatchObject({ dryRun: true, wouldDropPayloads: 1, payloadsDropped: 0, rowsDeleted: 0, policy: { years: 10, hardDelete: false, choiceKeepDays: 14 } });
      expect((await c.prisma.rxRelayDelivery.findUniqueOrThrow({ where: { id } })).envelopeEnc).toBe('v1.kept');
      expect((await c.http().post('/api/v1/admin/rx-relay/retention/run').set(ops).send({}).expect(200)).body).toMatchObject({ dryRun: true, payloadsDropped: 0 });
      const run = (await c.http().post('/api/v1/admin/rx-relay/retention/run').set(ops).send({ dryRun: false }).expect(200)).body;
      expect(run).toMatchObject({ dryRun: false, payloadsDropped: 1, rowsDeleted: 0 });
      const after = await c.prisma.rxRelayDelivery.findUniqueOrThrow({ where: { id } });
      expect(after).toMatchObject({ envelopeEnc: null, status: 'SENT', eventId: 'ev_r_old', encounterId: 'enc_1' });
      expect(await c.prisma.auditLog.count({ where: { action: 'rx_relay.retention' } })).toBe(1);
    });
    it('rows are NEVER deleted by default, even when very old; with the flag only after 10 years, only SENT rows, a lower configured age is raised to the floor', async () => {
      const id = await seed();
      const year = 365.25 * 86_400_000;
      await c.prisma.rxRelayDelivery.update({ where: { id }, data: { sentAt: new Date(Date.now() - 12 * year) } });
      await c.http().post('/api/v1/admin/rx-relay/retention/run').set(ops).send({ dryRun: false }).expect(200);
      expect(await c.prisma.rxRelayDelivery.count({ where: { id } })).toBe(1); // default keep
      process.env.RX_RELAY_HARD_DELETE = 'true'; process.env.RX_RELAY_RETENTION_YEARS = '2'; // 2 is below the floor: raised to 10
      const status = (await c.http().get('/api/v1/admin/rx-relay/retention').set(ops).expect(200)).body;
      expect(status.policy).toMatchObject({ years: 10, hardDelete: true, yearsRaisedToFloor: true }); expect(status.wouldDeleteRows).toBe(1);
      await c.prisma.rxRelayDelivery.update({ where: { id }, data: { sentAt: new Date(Date.now() - 9 * year) } });
      expect((await c.http().post('/api/v1/admin/rx-relay/retention/run').set(ops).send({ dryRun: false }).expect(200)).body.rowsDeleted).toBe(0); // 9 years: under the floor
      await c.prisma.rxRelayDelivery.update({ where: { id }, data: { sentAt: new Date(Date.now() - 11 * year) } });
      const parked = await rows({ eventId: 'ev_r_parked' }); expect(parked[0]!.status).toBe('PARKED');
      await c.prisma.rxRelayDelivery.update({ where: { id: parked[0]!.id }, data: { receivedAt: new Date(Date.now() - 12 * year) } });
      expect((await c.http().post('/api/v1/admin/rx-relay/retention/run').set(ops).send({ dryRun: false }).expect(200)).body.rowsDeleted).toBe(1);
      expect(await c.prisma.rxRelayDelivery.count({ where: { id } })).toBe(0);
      expect(await c.prisma.rxRelayDelivery.count({ where: { eventId: 'ev_r_parked' } })).toBe(1); // a parked row is never retention-deleted
    });
  });
});
