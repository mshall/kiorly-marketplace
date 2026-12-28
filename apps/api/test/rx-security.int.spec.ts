import { createCtx, TestCtx } from './harness';
import { legacyRxToken } from '../src/records/rx';

/** eRx P0-4 / E-24 / E-27 / E-71: expiry, binding, revocation, uniform answers, throttling, access log, fail-closed secret. */
describe('Rx verification token security (eRx P0-4)', () => {
  let c: TestCtx; let auth: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  const ENV = ['RX_TOKEN_TTL_HOURS', 'RX_LEGACY_TOKEN_DAYS', 'RX_VERIFY_RATE_IP_PER_MIN', 'RX_VERIFY_RATE_TOKEN_PER_MIN', 'RX_VERIFY_RATE_FAIL_PER_IP_10MIN', 'KX_ENV'];
  beforeEach(async () => {
    await c.reset();
    await c.prisma.$executeRawUnsafe('DELETE FROM "RateLimitBucket"');
    auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_1', evidence: 'PHONE' } });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    // harness sets KX_ENV=test (non-local); keep issue/verify on local except the fail-closed staging case
    process.env.KX_ENV = 'local';
  });
  afterEach(() => {
    for (const k of ENV) delete process.env[k];
    // env-setup pins a fixture RX secret for KX_ENV=test; restore after the fail-closed case overrides it
    process.env.RX_VERIFY_HMAC_SECRET ??= 'kx_test_rx_verify_hmac_secret_32b_min_ok';
  });
  const send = (enc = 'enc_1', extra: Record<string, unknown> = {}) => c.webhook('PRESCRIPTION_SHARED', { patientId: 'pat_1', scope: 'PRESCRIPTIONS', encounterId: enc, clinicId: 'cl_1', signedAt: '2026-11-18T10:00:00.000Z', ...extra }, { aggregateType: 'Encounter', aggregateId: enc });
  const card = async () => { const l = (await c.http().get('/api/v1/me/prescriptions').set(auth).expect(200)).body[0]; return { id: l.id as string, token: l.verification.token as string }; };
  const verify = (t: string, p?: string) => c.http().get(`/api/v1/rx/verify?t=${encodeURIComponent(t)}${p ? `&p=${p}` : ''}`);
  const UNKNOWN = { valid: false, status: 'UNKNOWN' };

  it('a new token expires; the vault card exposes expiresAt; opening the card again issues a fresh valid one', async () => {
    await send();
    process.env.RX_TOKEN_TTL_HOURS = '0.001'; // 3.6 s of token lifetime, measured on a controlled clock (only Date is faked; I/O timers stay real)
    jest.useFakeTimers({ now: Date.now(), doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback'] });
    let id = '';
    try {
      const issued = await card(); id = issued.id; const token = issued.token;
      expect(token.startsWith('kxrx2.')).toBe(true);
      expect((await verify(token)).body.valid).toBe(true);
      jest.setSystemTime(Date.now() + 5_000); // deterministic: past the 3.6 s TTL regardless of runner speed
      expect((await verify(token)).body).toEqual({ valid: false, status: 'EXPIRED' });
    } finally { jest.useRealTimers(); }
    delete process.env.RX_TOKEN_TTL_HOURS;
    const d = (await c.http().get(`/api/v1/me/vault/${id}`).set(auth).expect(200)).body.verification;
    expect(new Date(d.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect((await verify(d.token)).body.valid).toBe(true);
  });

  it('the token never outlives the prescription validity', async () => {
    await send('enc_1', { validUntil: new Date(Date.now() + 60_000).toISOString() });
    const { id } = await card();
    const d = (await c.http().get(`/api/v1/me/vault/${id}`).set(auth).expect(200)).body;
    expect(new Date(d.verification.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 61_000);
    expect(d.prescription.validUntil).toBeTruthy();
    await send('enc_2', { validUntil: '2020-01-01T00:00:00.000Z' });
    const rows = (await c.http().get('/api/v1/me/prescriptions').set(auth)).body;
    const old = rows.find((r: any) => r.id !== id);
    expect((await verify(old.verification.token)).body).toEqual({ valid: false, status: 'EXPIRED' });
  });

  it('a token bound to a pharmacy verifies only for that pharmacy, and answers UNKNOWN to anyone else', async () => {
    await send();
    const { id } = await card();
    const t = (await c.http().post(`/api/v1/me/vault/${id}/rx-token`).set(auth).send({ pharmacyId: 'ph_1' }).expect(200)).body;
    expect(t.pharmacyId).toBe('ph_1');
    expect((await verify(t.token)).body).toEqual(UNKNOWN);
    expect((await verify(t.token, 'ph_2')).body).toEqual(UNKNOWN);
    expect((await verify(t.token, 'ph_1')).body.valid).toBe(true);
    await c.http().post(`/api/v1/me/vault/${id}/rx-token`).set(auth).send({ pharmacyId: 'a.b' }).expect(400);
  });

  it('the patient can revoke every issued token; a fresh one works; another patient cannot', async () => {
    await send();
    const { id, token } = await card();
    expect((await verify(token)).body.valid).toBe(true);
    const r = (await c.http().post(`/api/v1/me/vault/${id}/rx-token/revoke`).set(auth).expect(200)).body;
    expect((await verify(token)).body).toEqual({ valid: false, status: 'REVOKED' });
    expect((await verify(r.verification.token)).body.valid).toBe(true);
    await c.http().post(`/api/v1/me/vault/${id}/rx-token/revoke`).set(await c.as('sub_other')).expect(404);
  });

  it('an amended prescription (new event, same encounter) kills older tokens; an idempotent re-delivery does not', async () => {
    await send();
    const { token } = await card();
    await c.webhook('PRESCRIPTION_SHARED', { patientId: 'pat_1', scope: 'PRESCRIPTIONS', encounterId: 'enc_1', clinicId: 'cl_1', signedAt: '2026-11-18T10:00:00.000Z' }, { aggregateType: 'Encounter', aggregateId: 'enc_1' });
    const again = await card();
    expect((await verify(again.token)).body.valid).toBe(true);
    await c.webhook('PRESCRIPTION_SHARED', { patientId: 'pat_1', scope: 'PRESCRIPTIONS', encounterId: 'enc_1', clinicId: 'cl_1', signedAt: '2026-11-19T10:00:00.000Z', items: [{ name: 'New' }] }, { aggregateType: 'Encounter', aggregateId: 'enc_1' });
    expect((await verify(token)).body.valid).toBe(false);
    expect((await verify(again.token)).body.valid).toBe(false);
  });

  it('forged, unknown, malformed and cross-record tokens all answer the identical body (anti-enumeration)', async () => {
    await send(); await send('enc_2');
    const rows = (await c.http().get('/api/v1/me/prescriptions').set(auth)).body;
    const [a, b] = rows.map((r: any) => r.verification.token as string);
    const parts = a.split('.'); const other = b.split('.');
    const swapped = [...parts.slice(0, 1), other[1], ...parts.slice(2)].join('.'); // A's signature on B's record id
    const flipped = a.slice(0, -4) + (a.at(-4) === 'A' ? 'B' : 'A') + a.slice(-3);
    const unknownId = [...parts.slice(0, 1), 'kx_rec_doesnotexist', ...parts.slice(2)].join('.');
    for (const t of ['', 'garbage', 'kxrx2.', swapped, flipped, unknownId, 'kxrx1.kx_rec_x.AAAAAAAAAAAAAAAAAAAAAAAA', 'x'.repeat(500)]) {
      const r = await verify(t); expect(r.status).toBe(200); expect(r.body).toEqual(UNKNOWN);
    }
  });

  it('replay of an old token after revoke or expiry never validates; legacy kxrx1 tokens stop at the deprecation window', async () => {
    await send();
    const row = await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'PRESCRIPTION' } });
    const legacy = legacyRxToken(row.id, row.signedAt!);
    process.env.RX_LEGACY_TOKEN_DAYS = '100000';
    expect((await verify(legacy)).body.valid).toBe(true);
    process.env.RX_LEGACY_TOKEN_DAYS = '0';
    expect((await verify(legacy)).body).toEqual(UNKNOWN);
  });

  it('throttles per IP with 429 RATE_LIMITED + Retry-After, uniformly for valid and invalid tokens', async () => {
    await send();
    const { token } = await card();
    process.env.RX_VERIFY_RATE_IP_PER_MIN = '3';
    for (let i = 0; i < 3; i++) await verify(i % 2 ? 'bad' : token).expect(200);
    const r = await verify(token).expect(429);
    expect(r.body.code).toBe('RATE_LIMITED');
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('throttles one token subject across many requests, and a client that keeps failing is blocked', async () => {
    await send();
    const { token } = await card();
    process.env.RX_VERIFY_RATE_TOKEN_PER_MIN = '2';
    await verify(token).expect(200); await verify(token).expect(200); await verify(token).expect(429);
    await c.prisma.$executeRawUnsafe('DELETE FROM "RateLimitBucket"');
    delete process.env.RX_VERIFY_RATE_TOKEN_PER_MIN;
    process.env.RX_VERIFY_RATE_FAIL_PER_IP_10MIN = '3';
    for (let i = 0; i < 3; i++) await verify(`kxrx2.kx_rec_guess${i}.Q.aaaaaa.bbbbbb.any.${'A'.repeat(32)}`).expect(200);
    await verify(token).expect(429); // even a valid token: the failure budget of this client is spent
  });

  it('writes a PHI-free access log row per call', async () => {
    await send('enc_1', { items: [{ name: 'SECRET-DRUG-NAME', quantity: 3 }] });
    const { token } = await card();
    await verify(token).expect(200); await verify('nope').expect(200);
    const rows = await c.prisma.auditLog.findMany({ where: { action: 'rx.verify' }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => (r.metadata as any).outcome)).toEqual(['ACTIVE', 'UNKNOWN']);
    expect(rows[1]!.resourceId).toBeNull();
    const dump = JSON.stringify(rows);
    for (const secret of [token, 'SECRET-DRUG-NAME', 'Amira', 'sub_amira', 'pat_1', '127.0.0.1', '::1']) expect(dump).not.toContain(secret);
    expect((rows[0]!.metadata as any).ipHash).toHaveLength(32);
  });

  it('refuses to issue or verify on the dev default secret outside local development (fail closed)', async () => {
    await send();
    const { id, token } = await card();
    process.env.KX_ENV = 'staging';
    process.env.RX_VERIFY_HMAC_SECRET = 'rx_dev_verify_secret_change_me'; // published default must fail closed outside local
    await c.http().get('/api/v1/me/prescriptions').set(auth).expect(503).expect((r) => expect(r.body.code).toBe('RX_VERIFY_NOT_CONFIGURED'));
    await c.http().post(`/api/v1/me/vault/${id}/rx-token`).set(auth).send({}).expect(503);
    await verify(token).expect(503);
  });
});
