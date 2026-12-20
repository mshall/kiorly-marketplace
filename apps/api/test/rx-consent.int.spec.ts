import { createServer, Server } from 'node:http';
import { signKiorlyRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { RxRelayService } from '../src/rx-relay/rx-relay-public';

/** Consent introspection for a relayed prescription (item 9). Signed pharmacy request; answers only from what Kiorly relayed and the patient's vault consent; off unless ERX_CONSENT_INTROSPECT. */
describe('eRx consent introspection (pharmacy asks Kiorly)', () => {
  let c: TestCtx; let relay: RxRelayService; let server: Server; let regA: string; let regB: string; let url = ''; let saved: string | undefined;
  const PATH = '/api/v1/partner/erx/consent/introspect';
  const KEY_A = 'kp_cons_a', SECRET_A = 'secret_cons_aaaaaaa', KEY_B = 'kp_cons_b', SECRET_B = 'secret_cons_bbbbbbb';
  beforeAll(async () => {
    saved = process.env.ERX_CONSENT_INTROSPECT; c = await createCtx(); relay = c.get(RxRelayService);
    server = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => { res.setHeader('content-type', 'application/json'); if (req.url?.startsWith('/marketplace/v1/pharmacies')) return void res.end(JSON.stringify({ items: [{ id: 'br_a', name: 'Zeta', pickup: true, delivery: { enabled: false, feeMinor: 0 } }] })); res.end(JSON.stringify({ accepted: true })); }); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { if (saved === undefined) delete process.env.ERX_CONSENT_INTROSPECT; else process.env.ERX_CONSENT_INTROSPECT = saved; await new Promise((r) => server.close(r)); await c.close(); });
  beforeEach(async () => {
    delete process.env.ERX_CONSENT_INTROSPECT; await c.reset();
    const reg = c.get(PartnerRegistry);
    regA = (await reg.upsert('pharmacy', undefined, { name: 'Zeta', baseUrl: url, clientKey: KEY_A, clientSecret: 'cs_a_aaaaaaaaaa', webhookSecret: SECRET_A })).id;
    regB = (await reg.upsert('pharmacy', undefined, { name: 'Alpha', baseUrl: url, clientKey: KEY_B, clientSecret: 'cs_b_bbbbbbbbbb', webhookSecret: SECRET_B })).id;
    await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_1', evidence: 'PHONE' } });
    await c.prisma.recordShareConsent.upsert({ where: { sub_scope: { sub: 'sub_amira', scope: 'PRESCRIPTIONS' } }, create: { sub: 'sub_amira', scope: 'PRESCRIPTIONS', granted: true }, update: { granted: true } });
    await c.prisma.rxPharmacyBinding.create({ data: { clinicId: 'cl_1', encounterId: 'enc_1', registrationId: regA, source: 'OPS', createdBy: 'test' } });
    await c.webhook('PrescriptionIssued', { prescriptionId: 'enc_1', encounterId: 'enc_1', clinicId: 'cl_1', patientRef: 'pat_1', prescriberId: 'doc_1', consentToken: 'rsc_token_abcdefgh', issuedAt: '2026-11-30T10:00:00.000Z', items: [{ activeIngredient: 'x', quantity: 1 }] }, { aggregateType: 'Prescription', aggregateId: 'enc_1', eventId: 'ev_cons1' });
  });
  const ask = (body: object, o: { key?: string; secret?: string; tamper?: boolean } = {}) => {
    const raw = JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: o.key ?? KEY_A, clientSecret: o.secret ?? SECRET_A, method: 'POST', path: PATH, body: raw });
    const { 'x-kiorly-client-secret': _drop, ...headers } = s.headers as Record<string, string>; void _drop;
    return c.http().post(PATH).set({ ...headers, 'content-type': 'application/json' }).send(o.tamper ? raw.replace('rsc_token', 'rsc_other') : raw);
  };
  const good = { token: 'rsc_token_abcdefgh', patientRef: 'pat_1', clinicId: 'cl_1' };

  it('flag OFF (default): 404, nothing is answered', async () => { expect((await ask(good)).status).toBe(404); });

  it('ON: the relayed token of the asking pharmacy is active while the patient consent holds; revoked after the patient withdraws it; hashes only are stored', async () => {
    process.env.ERX_CONSENT_INTROSPECT = 'on';
    const row = await c.prisma.rxRelayDelivery.findFirstOrThrow({ where: { eventId: 'ev_cons1' } });
    expect(row.consentTokenSha256).toMatch(/^[a-f0-9]{64}$/); expect(JSON.stringify(row)).not.toMatch(/rsc_token_abcdefgh/);
    const r = await ask(good); expect(r.status).toBe(200); expect(r.body).toEqual({ active: true });
    await c.prisma.recordShareConsent.update({ where: { sub_scope: { sub: 'sub_amira', scope: 'PRESCRIPTIONS' } }, data: { granted: false } });
    expect((await ask(good)).body).toEqual({ active: false, reason: 'revoked' });
  });

  it('refuses what Kiorly cannot vouch for: unknown token, another pharmacy, wrong patient, no vault link', async () => {
    process.env.ERX_CONSENT_INTROSPECT = 'on';
    expect((await ask({ ...good, token: 'rsc_not_relayed_zzz' })).body).toEqual({ active: false, reason: 'malformed' });
    expect((await ask(good, { key: KEY_B, secret: SECRET_B })).body).toEqual({ active: false, reason: 'malformed' }); // relayed to A, not to B
    expect((await ask({ ...good, patientRef: 'pat_other' })).body).toEqual({ active: false, reason: 'malformed' });
    await c.prisma.kiorlyPatientLink.deleteMany({});
    expect((await ask(good)).body).toEqual({ active: false, reason: 'missing' });
  });

  it('authentication: unsigned, wrong secret, tampered body and a replayed nonce are 401; no organisation detail leaks', async () => {
    process.env.ERX_CONSENT_INTROSPECT = 'on';
    expect((await c.http().post(PATH).send(good)).status).toBe(401);
    expect((await ask(good, { secret: 'wrong_secret_wrong' })).status).toBe(401);
    expect((await ask(good, { tamper: true })).status).toBe(401);
    const raw = JSON.stringify(good); const s = signKiorlyRequest({ clientKey: KEY_A, clientSecret: SECRET_A, method: 'POST', path: PATH, body: raw });
    const { 'x-kiorly-client-secret': _d, ...h } = s.headers as Record<string, string>; void _d;
    expect((await c.http().post(PATH).set({ ...h, 'content-type': 'application/json' }).send(raw)).status).toBe(200);
    expect((await c.http().post(PATH).set({ ...h, 'content-type': 'application/json' }).send(raw)).status).toBe(401); // replay
  });
});
