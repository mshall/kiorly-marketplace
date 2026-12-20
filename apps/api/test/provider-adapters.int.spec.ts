import { createHmac } from 'node:crypto';
import { createCtx, TestCtx } from './harness';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';
import { SecretResolver, type ChannelConfigDoc } from '@kiorly/platform/channel-config/channel-config-public';
import { providers } from '@kiorly/engines';
const { FixtureTransport, computeSignature } = providers;

/** PROVIDER-ADAPTERS on the real app and database: ops API (roles, no secrets), flags default off, audit rows (ids and codes only), tenant-scoped idempotency in Postgres, guarded flip, webhook signature + replay. Everything is FIXTURE_TESTED. */
describe('provider adapter layer', () => {
  let c: TestCtx; let svc: ProvidersService; let admin: { Authorization: string }; let sup: { Authorization: string }; let pat: { Authorization: string };
  const secrets = new SecretResolver([{ store: 'env', get: async (n) => ({ NID_KEY: 'FAKE-NID-KEY', NID_SIGN: 'fake-signing-secret-int', MAPS_KEY: 'FAKE-MAPS-KEY' } as Record<string, string>)[n] ?? null }]);
  const doc = (environment: string, channels: Record<string, unknown>) => ({ version: 1, environment, channels }) as unknown as ChannelConfigDoc;
  const env = (extra: Record<string, string> = {}) => ({ ...process.env, CHANNEL_ENV: 'staging', ...extra });
  const NID_DOC = doc('staging', { identity_nid: { mode: 'sandbox', order: ['nid_partner'], providers: { nid_partner: { baseUrl: 'https://nid.partner.test', apiKey: 'env:NID_KEY', signingSecret: 'env:NID_SIGN' } } } });

  beforeAll(async () => { c = await createCtx(); svc = c.get(ProvidersService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); svc.useDeps({ env: env(), secrets, doc: null });
    admin = await c.as('adm1', { roles: ['ops_admin'] }); sup = await c.as('sup1', { roles: ['super_admin'] }); pat = await c.as('sub_amira');
  });

  it('ops API is role gated, lists every family as FIXTURE_TESTED with flags off, and never contains a secret', async () => {
    await c.http().get('/api/v1/admin/provider-adapters').expect(401); await c.http().get('/api/v1/admin/provider-adapters').set(pat).expect(403);
    svc.useDeps({ env: env(), secrets, doc: NID_DOC });
    const r = (await c.http().get('/api/v1/admin/provider-adapters').set(admin).expect(200)).body;
    expect(r.fidelity).toBe('FIXTURE_TESTED'); expect(r.families.map((f: { family: string }) => f.family)).toEqual(['maps', 'push', 'malware_scan', 'identity_nid', 'identity_otp', 'esign', 'kyc_identity', 'kyc_licence', 'insurance', 'pacs', 'lab_analyser', 'bank_feed']);
    expect(r.families.every((f: any) => f.flag.on === false && f.adapter.verifiedAgainstRealProvider === false && f.adapter.fidelity === 'FIXTURE_TESTED')).toBe(true);
    const nid = r.families.find((f: any) => f.family === 'identity_nid'); expect(nid).toMatchObject({ configuredMode: 'sandbox', effectiveMode: 'sandbox', adapter: { id: 'nid_partner' } }); expect(nid.provenanceNote).toContain('SANDBOX');
    expect(r.bridged.map((b: any) => b.family)).toEqual(['payments', 'whatsapp', 'email', 'sms']);
    expect(JSON.stringify(r)).not.toMatch(/FAKE-NID-KEY|fake-signing-secret-int/);
  });

  it('a family is OFF by default: callers get FLAG_OFF and nothing is called or written', async () => {
    await expect(svc.port('maps', { tenantId: 'clinic-a' })).rejects.toMatchObject({ code: 'FLAG_OFF' });
    expect(await c.prisma.providerAudit.count()).toBe(0);
  });

  it('flag on: the fixture answers SIMULATED, an audit row has ids and codes only, and the answer can never be reported live', async () => {
    svc.useDeps({ env: env({ PROVIDERS_MAPS_ENABLED: '1' }), secrets, doc: null });
    const maps: any = await svc.port('maps', { tenantId: 'clinic-a', correlationId: 'corr-9' });
    const r = await maps.geocode({ governorate: 'Cairo', district: 'Nasr City', street: 'Private Street 12' });
    expect(r).toMatchObject({ provenance: 'SIMULATED', fidelity: 'FIXTURE_TESTED', realProviderVerified: false, value: { found: true } });
    const { assertLive } = await import('@kiorly/platform/providers/providers-public'); expect(() => assertLive(r)).toThrow();
    const rows = await c.prisma.providerAudit.findMany(); expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ direction: 'OUTBOUND', family: 'maps', adapterId: 'fixture', mode: 'simulated', provenance: 'SIMULATED', operation: 'geocode', tenantId: 'clinic-a', outcome: 'OK', correlationId: 'corr-9' });
    expect(JSON.stringify(rows)).not.toMatch(/Private Street|Nasr/);
  });

  it('idempotency lives in Postgres and is tenant scoped: a repeat is a DUPLICATE, another tenant is not', async () => {
    svc.useDeps({ env: env({ PROVIDERS_PUSH_ENABLED: '1' }), secrets, doc: null });
    const send = async (tenantId: string, key: string) => ((await svc.port('push', { tenantId })) as any).send({ idempotencyKey: key, token: 'tok', title: 'Hello', body: 'World' });
    expect((await send('clinic-a', 'k1')).value.accepted).toBe(true);
    await expect(send('clinic-a', 'k1')).rejects.toMatchObject({ code: 'DUPLICATE_REQUEST' });
    expect((await send('clinic-b', 'k1')).value.accepted).toBe(true);
    const idem = await c.prisma.providerIdempotency.findMany({ orderBy: { tenantId: 'asc' } }); expect(idem.map((r) => [r.tenantId, r.state])).toEqual([['clinic-a', 'DONE'], ['clinic-b', 'DONE']]); expect(JSON.stringify(idem)).not.toContain('"k1"');
    expect((await c.prisma.providerAudit.findMany({ where: { outcome: 'DUPLICATE' } })).map((r) => r.tenantId)).toEqual(['clinic-a']);
  });

  it('a real mode never falls back to the fixture, and a sandbox success is reported SANDBOX', async () => {
    const ft = new FixtureTransport([{ url: '/v1/verifications', reply: { json: { id: 'v1', status: 'MATCH' } } }]);
    svc.useDeps({ env: env({ PROVIDERS_IDENTITY_NID_ENABLED: '1' }), secrets, doc: NID_DOC, transport: ft.transport });
    const nid: any = await svc.port('identity_nid', { tenantId: 'clinic-a' }); const r = await nid.verifyNid({ idempotencyKey: 'n1', nationalId: '29001010101011' });
    expect(r).toMatchObject({ provenance: 'SANDBOX', adapterId: 'nid_partner', value: { result: 'MATCH' } }); expect(ft.last().headers['x-api-key']).toBe('FAKE-NID-KEY'); expect(ft.last().headers['idempotency-key']).toMatch(/^kx_/);
    expect(JSON.stringify(await c.prisma.providerAudit.findMany())).not.toContain('29001010101011');
    svc.useDeps({ env: env({ PROVIDERS_IDENTITY_NID_ENABLED: '1' }), secrets: new SecretResolver([]), doc: NID_DOC, transport: ft.transport });
    await expect(svc.port('identity_nid', { tenantId: 'clinic-a' })).rejects.toMatchObject({ code: 'SECRET_UNRESOLVED' });
  });

  it('health and test: stored per adapter and environment; test is refused in live mode and says SIMULATED otherwise', async () => {
    svc.useDeps({ env: env({ PROVIDERS_MAPS_ENABLED: '1' }), secrets, doc: null });
    expect((await c.http().post('/api/v1/admin/provider-adapters/maps/health').set(admin).expect(200)).body).toMatchObject({ family: 'maps', adapterId: 'fixture', status: 'SIMULATED', provenance: 'SIMULATED', ok: true });
    expect(await c.prisma.providerHealth.findFirst({ where: { family: 'maps' } })).toMatchObject({ adapterId: 'fixture', status: 'SIMULATED' });
    await c.http().post('/api/v1/admin/provider-adapters/maps/test').set(admin).expect(403);
    expect((await c.http().post('/api/v1/admin/provider-adapters/maps/test').set(sup).expect(200)).body).toMatchObject({ ok: true, provenance: 'SIMULATED', realProviderVerified: false });
    await c.http().post('/api/v1/admin/provider-adapters/fax/health').set(admin).expect(404);
    const prod = doc('prod', { maps: { mode: 'live', order: ['google_geocoding'], providers: { google_geocoding: { apiKey: 'env:MAPS_KEY' } } } });
    svc.useDeps({ env: { ...env({ PROVIDERS_MAPS_ENABLED: '1' }), CHANNEL_ENV: 'prod' }, secrets, doc: prod });
    expect((await c.http().post('/api/v1/admin/provider-adapters/maps/test').set(sup).expect(403)).body.code).toBe('TEST_NOT_ALLOWED_LIVE');
  });

  it('the flip is OFF by default, super-admin only, needs a reason, can only lower what the document grants, is audited, and in prod only the kill switch works unless allowed', async () => {
    const stg = doc('staging', { maps: { mode: 'sandbox', order: ['nominatim'], providers: { nominatim: { baseUrl: 'https://nominatim.example.test', userAgent: 'KiorexTest/1.0', testAllowlist: 'x@example.test' } } } });
    svc.useDeps({ env: env(), secrets, doc: stg });
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'simulated', reason: 'testing the flip' }).expect(403);
    svc.useDeps({ env: env({ PROVIDERS_FLIP_ENABLED: '1' }), secrets, doc: stg });
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(admin).send({ mode: 'simulated', reason: 'testing the flip' }).expect(403);
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'simulated', reason: 'short' }).expect(400);
    expect((await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'live', reason: 'try to go live' }).expect(400)).body.code).toBe('ABOVE_DOCUMENT');
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'simulated', reason: 'pause the vendor during the incident' }).expect(200);
    const ov = (await c.http().get('/api/v1/admin/provider-adapters').set(admin)).body.families.find((f: any) => f.family === 'maps'); expect(ov).toMatchObject({ configuredMode: 'sandbox', overrideMode: 'simulated', effectiveMode: 'simulated', adapter: { id: 'fixture' } });
    const a = await c.prisma.auditLog.findFirst({ where: { action: 'provider.mode_flip' } }); expect(a).toMatchObject({ actor: 'sup1', resourceId: 'maps' }); expect(JSON.stringify(a!.metadata)).not.toContain('incident');
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'sandbox', reason: 'restore the vendor again' }).expect(200); expect(await c.prisma.providerModeOverride.count()).toBe(0);
    const prod = doc('prod', { maps: { mode: 'live', order: ['nominatim'], providers: { nominatim: { baseUrl: 'https://nominatim.example.test', userAgent: 'KiorexTest/1.0' } } } });
    svc.useDeps({ env: { ...env({ PROVIDERS_FLIP_ENABLED: '1' }), CHANNEL_ENV: 'prod' }, secrets, doc: prod });
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'sandbox', reason: 'sandbox in prod is never allowed' }).expect(403);
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'simulated', reason: 'kill switch during the incident' }).expect(200);
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'live', reason: 'restore live after the incident' }).expect(403);
    svc.useDeps({ env: { ...env({ PROVIDERS_FLIP_ENABLED: '1', PROVIDERS_ALLOW_PROD_FLIP: '1' }), CHANNEL_ENV: 'prod' }, secrets, doc: prod });
    await c.http().post('/api/v1/admin/provider-adapters/maps/flip').set(sup).send({ mode: 'live', reason: 'restore live after the incident' }).expect(200);
  });

  it('webhooks: valid signature accepted once, replay answered without effect, bad signature 401, all audited, flag and adapter checked', async () => {
    const body = JSON.stringify({ eventId: 'evt-77', type: 'verification.completed', id: 'v_1', tenantId: 'clinic-a' });
    const headers = () => { const ts = String(Math.floor(Date.now() / 1000)); return { 'x-webhook-timestamp': ts, 'x-webhook-signature': computeSignature('hmac-sha256-prefixed', 'fake-signing-secret-int', `${ts}.${body}`), 'content-type': 'application/json' }; };
    const url = '/api/v1/admin/provider-adapters/webhooks/identity_nid/nid_partner';
    await c.http().post(url).set(headers()).send(body).expect(503);
    svc.useDeps({ env: env({ PROVIDERS_IDENTITY_NID_ENABLED: '1' }), secrets, doc: NID_DOC }); const seen: string[] = []; svc.onWebhook('identity_nid', (e) => { seen.push(`${e.tenantId}:${e.eventId}`); });
    expect((await c.http().post(url).set(headers()).send(body).expect(200)).body).toMatchObject({ accepted: true, replay: false });
    expect((await c.http().post(url).set(headers()).send(body).expect(200)).body).toMatchObject({ accepted: false, replay: true }); expect(seen).toEqual(['clinic-a:evt-77']);
    await c.http().post(url).set({ ...headers(), 'x-webhook-signature': 'sha256=deadbeef' }).send(body).expect(401);
    const stale = String(Math.floor(Date.now() / 1000) - 4000); await c.http().post(url).set({ 'x-webhook-timestamp': stale, 'x-webhook-signature': computeSignature('hmac-sha256-prefixed', 'fake-signing-secret-int', `${stale}.${body}`), 'content-type': 'application/json' }).send(body).expect(401);
    await c.http().post('/api/v1/admin/provider-adapters/webhooks/identity_nid/other').set(headers()).send(body).expect(404);
    expect((await c.prisma.providerAudit.findMany({ where: { direction: 'INBOUND' }, orderBy: { createdAt: 'asc' } })).map((r) => r.outcome)).toEqual(['OK', 'REPLAY', 'BAD_SIGNATURE', 'BAD_SIGNATURE']);
    expect(await c.prisma.providerWebhookReceipt.count()).toBe(1); void createHmac;
  });

  it('OTP ledger in Postgres holds hashes only', async () => {
    const sent: string[] = []; svc.provideCollaborators({ sendSms: async (_t, text) => { sent.push(text); } });
    const d = doc('staging', { identity_otp: { mode: 'sandbox', order: ['sms_otp'], providers: { sms_otp: { otpPepper: 'env:OTP_PEPPER', testAllowlist: '+201000000001' } } } });
    svc.useDeps({ env: env({ PROVIDERS_IDENTITY_OTP_ENABLED: '1' }), secrets: new SecretResolver([{ store: 'env', get: async () => 'q'.repeat(40) }]), doc: d });
    const otp: any = await svc.port('identity_otp', { tenantId: 'clinic-a' }); const s = await otp.sendOtp({ idempotencyKey: 'o1', phoneE164: '+201000000001' }); const code = /(\d{6})/.exec(sent[0])![1];
    const rows = await c.prisma.providerOtp.findMany(); expect(rows).toHaveLength(1); expect(JSON.stringify(rows)).not.toContain(code); expect(JSON.stringify(rows)).not.toContain('201000000001');
    expect((await otp.checkOtp({ idempotencyKey: 'o1c', verificationRef: s.value.verificationRef, phoneE164: '+201000000001', code })).value.status).toBe('APPROVED');
    expect((await otp.checkOtp({ idempotencyKey: 'o2c', verificationRef: s.value.verificationRef, phoneE164: '+201000000001', code })).value.status).toBe('EXPIRED');
  });
});
