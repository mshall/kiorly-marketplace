import { createServer, Server } from 'node:http';
import { signWebhook } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { RxRelayService } from '../src/rx-relay/rx-relay-public';

/**
 * Depth Master 06.06: the pharmacy clarification round trip on a real database. Pharmacy (signed webhook) -> Platform -> Clinic (/erx/events), and the Clinic's
 * answer -> Platform relay -> the bound pharmacy. OFF unless ERX_CLARIFICATION_RELAY is set. Only the pharmacy bound to the prescription may ask; ids and closed codes only.
 */
class FakePharmacy {
  server!: Server; port = 0; seen: { type: string; body: any }[] = [];
  async start() {
    this.server = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => { res.setHeader('content-type', 'application/json'); if (req.method === 'POST' && (req.url ?? '').startsWith('/api/v1/webhooks/kiorly')) { this.seen.push({ type: JSON.parse(raw).type, body: JSON.parse(raw) }); return void res.end(JSON.stringify({ accepted: true })); } res.statusCode = 404; res.end('{}'); }); });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.port = (this.server.address() as { port: number }).port; return this;
  }
  stop() { return new Promise((r) => this.server.close(r)); }
}

describe('pharmacy clarification round trip (06.06)', () => {
  let c: TestCtx; let ph: FakePharmacy; let other: FakePharmacy; let regA = ''; let regB = ''; let relay: RxRelayService; let saved: string | undefined;
  const KEY_A = 'kp_clr_a', SEC_A = 'wh_clr_secret_a', KEY_B = 'kp_clr_b', SEC_B = 'wh_clr_secret_b';
  const NOW = () => new Date().toISOString();
  beforeAll(async () => { saved = process.env.ERX_CLARIFICATION_RELAY; c = await createCtx(); relay = c.get(RxRelayService); ph = await new FakePharmacy().start(); other = await new FakePharmacy().start(); }, 120_000);
  afterAll(async () => { if (saved === undefined) delete process.env.ERX_CLARIFICATION_RELAY; else process.env.ERX_CLARIFICATION_RELAY = saved; await ph.stop(); await other.stop(); await c.close(); });
  beforeEach(async () => {
    delete process.env.ERX_CLARIFICATION_RELAY; await c.reset(); ph.seen = [];
    const reg = c.get(PartnerRegistry);
    regA = (await reg.upsert('pharmacy', undefined, { name: 'Zeta', baseUrl: `http://127.0.0.1:${ph.port}`, clientKey: KEY_A, clientSecret: 'cs_a_aaaaaaaaaa', webhookSecret: SEC_A })).id;
    regB = (await reg.upsert('pharmacy', undefined, { name: 'Alpha', baseUrl: `http://127.0.0.1:${other.port}`, clientKey: KEY_B, clientSecret: 'cs_b_bbbbbbbbbb', webhookSecret: SEC_B })).id;
    await c.prisma.rxPharmacyBinding.create({ data: { clinicId: 'cl_1', encounterId: 'enc_1', registrationId: regA, source: 'CHOSEN', status: 'ACTIVE' } as never });
  });
  const ask = (key: string, secret: string, data: object = {}, eventId = `ev_${Math.random().toString(36).slice(2)}`) => {
    const body = JSON.stringify({ eventId, type: 'PrescriptionClarificationRequested', aggregateType: 'Prescription', aggregateId: 'enc_1', target: 'KIORLY', occurredAt: NOW(), data: { clarificationId: 'clr_1', prescriptionId: 'enc_1', clinicId: 'cl_1', pharmacyRef: 'forged_ref', version: 1, reasonCode: 'DOSE_OR_QUANTITY_QUERY', requestedAt: NOW(), ...data } });
    return c.http().post('/api/v1/webhooks/pharmacy').set(signWebhook({ secret, body, eventType: 'PrescriptionClarificationRequested', clientKey: key }).headers).send(body);
  };

  it('OFF (default): a signed request is acknowledged and nothing reaches the Clinic', async () => {
    expect((await ask(KEY_A, SEC_A)).body.status).toBe('IGNORED');
    expect(c.kiorly.erxEvents.filter((e) => e.type === 'PrescriptionClarificationRequested')).toEqual([]);
  });

  it('ON: the bound pharmacy reaches the Clinic with the authenticated registration as pharmacyRef; a pharmacy not bound, a free-text reason and the Clinic key are refused', async () => {
    process.env.ERX_CLARIFICATION_RELAY = 'on';
    expect((await ask(KEY_A, SEC_A)).body.status).toBe('APPLIED');
    const ev = c.kiorly.erxEvents.filter((e) => e.type === 'PrescriptionClarificationRequested');
    expect(ev).toHaveLength(1);
    expect(ev[0]!.data).toMatchObject({ clarificationId: 'clr_1', pharmacyRef: regA, clinicId: 'cl_1', version: 1, reasonCode: 'DOSE_OR_QUANTITY_QUERY' });
    expect(Object.keys(ev[0]!.data).sort()).toEqual(['aggregateId', 'aggregateType', 'clarificationId', 'clinicId', 'encounterId', 'pharmacyRef', 'prescriptionId', 'reasonCode', 'requestedAt', 'version']);
    expect((await ask(KEY_B, SEC_B, { clarificationId: 'clr_2' })).body.status).toBe('IGNORED'); // a pharmacy the prescription is not bound to
    expect((await ask(KEY_A, SEC_A, { clarificationId: 'clr_3', reasonCode: 'please call me about the amoxicillin' })).body.status).toBe('IGNORED');
    await ask('kx_dev_client', 'kx_dev_webhook_secret', { clarificationId: 'clr_4' }).then((r) => expect([401, 200]).toContain(r.status)); // the Clinic key is not a pharmacy key
    expect(c.kiorly.erxEvents.filter((e) => e.type === 'PrescriptionClarificationRequested')).toHaveLength(1);
  });

  it('the Clinic answer is relayed to the bound pharmacy only, and only while ON; a pharmacy source cannot send an answer', async () => {
    const answer = (eventId: string, source: 'clinic' | 'pharmacy' = 'clinic') => {
      const data = { clarificationId: 'clr_1', prescriptionId: 'enc_1', clinicId: 'cl_1', pharmacyRef: regA, outcome: 'CONFIRMED_AS_WRITTEN', answeredAt: NOW() };
      if (source === 'clinic') return c.webhook('PrescriptionClarificationAnswered', data, { eventId, aggregateId: 'enc_1', aggregateType: 'Prescription' });
      const body = JSON.stringify({ eventId, type: 'PrescriptionClarificationAnswered', aggregateType: 'Prescription', aggregateId: 'enc_1', target: 'KIORLY', occurredAt: NOW(), data });
      return c.http().post('/api/v1/webhooks/pharmacy').set(signWebhook({ secret: SEC_A, body, eventType: 'PrescriptionClarificationAnswered', clientKey: KEY_A }).headers).send(body);
    };
    expect((await answer('ans_off')).body.status).toBe('IGNORED'); // OFF
    process.env.ERX_CLARIFICATION_RELAY = 'on';
    expect((await answer('ans_pharmacy', 'pharmacy')).body.status).toBe('IGNORED');
    expect((await answer('ans_1')).body.status).toBe('APPLIED');
    await relay.processBatch();
    expect(ph.seen.filter((s) => s.type === 'PrescriptionClarificationAnswered')).toHaveLength(1);
    expect(other.seen).toEqual([]);
    expect(ph.seen[0]!.body.data).toMatchObject({ outcome: 'CONFIRMED_AS_WRITTEN', clarificationId: 'clr_1' });
  });
});
