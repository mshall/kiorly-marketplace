import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { createServiceModule, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceExtras } from '../src/service-bootstrap';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { setupApp } from '../src/app.setup';
import { HttpPortTransport, PortClients, PortError, PortRegistry, signPortRequest, type PortClient, type PortName } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * Port contract: ONE suite, run against the in-process adapter (flag OFF) and the HTTP adapter (flag ON, a real signed call to a listening server).
 * Both must behave identically for reads, idempotent commands, conflicts, definitive errors, unknown and unwired operations.
 */
useAppModule(AppModule);
const peer = () => Object.assign(process.env, { SEPARATION_PEER_PROVIDER_URL: process.env.SEPARATION_PEER_PROVIDER_URL ?? 'http://provider.invalid', SEPARATION_PORT_SECRET: process.env.SEPARATION_PORT_SECRET ?? 'marketplace-test-pair-secret-0123456789abcdef' }); // the marketplace service always has a remote provider peer; nothing here calls it

const SECRET = 'contract-test-pair-secret-0123456789abcdef';
let app: INestApplication; let clients: PortClients; let registry: PortRegistry; let prisma: PrismaService; let baseUrl = '';
const runs: Record<string, number> = {};
const count = (k: string) => (runs[k] = (runs[k] ?? 0) + 1);

const ALL: PortName[] = ['booking', 'provider-directory', 'patient-identity', 'pay', 'notify'];
const setMode = (remote: boolean) => { for (const p of ALL) { const n = p.toUpperCase().replace(/-/g, '_'); process.env[`SEPARATION_PORT_${n}_REMOTE`] = remote ? 'true' : 'false'; process.env[`SEPARATION_PORT_${n}_SERVE`] = 'true'; } };

beforeAll(async () => {
  Object.assign(process.env, { SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'contract-test' });
  const mod = await Test.createTestingModule({ imports: [createServiceModule('marketplace', (peer(), serviceExtras('marketplace')))] }).compile();
  app = mod.createNestApplication({ rawBody: true, logger: false });
  setupApp(app);
  await app.init(); await app.listen(0);
  baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  Object.assign(process.env, { SEPARATION_PEER_PROVIDER_URL: baseUrl, SEPARATION_PEER_SHARED_URL: baseUrl, SEPARATION_PEER_MARKETPLACE_URL: baseUrl });
  clients = app.get(PortClients); registry = app.get(PortRegistry); prisma = app.get(PrismaService);
  registry.register('booking', 'statusByReference', async (i: { reference: string }) => ({ reference: i.reference, at: new Date('2026-12-19T10:00:00Z'), n: [1, 2], missing: undefined }));
  registry.register('booking', 'hold', async (i: { slot: string }) => { count(`hold:${i.slot}`); return { holdId: `h_${i.slot}` }; });
  registry.register('booking', 'cancel', async () => { count('cancel'); throw new PortError(422, 'CANCEL_WINDOW_CLOSED'); });
  registry.register('pay', 'capture', async (i: { bookingId: string }) => { count(`capture:${i.bookingId}`); return { captured: true }; });
  registry.register('notify', 'send', async () => { throw new Error('internal detail that must not reach the caller'); });
  await prisma.kvState.deleteMany({ where: { key: { startsWith: 'svcport:' } } });
}, 180_000);
afterAll(async () => { await app?.close(); });

describe.each([['in-process', false], ['http', true]] as const)('port contract: %s adapter', (_name, remote) => {
  let booking: PortClient; let pay: PortClient;
  beforeAll(() => { setMode(remote); booking = clients.get('booking'); pay = clients.get('pay'); });
  const key = (s: string) => `${remote ? 'h' : 'p'}-${s}-${Math.random().toString(36).slice(2, 8)}`;

  it('a read returns plain JSON (dates as strings, undefined dropped), same in both adapters', async () => {
    expect(await booking.statusByReference({ reference: 'kx_bk_1' })).toEqual({ reference: 'kx_bk_1', at: '2026-12-19T10:00:00.000Z', n: [1, 2] });
  });
  it('a command without an idempotency key is refused before any work', async () => {
    await expect(booking.hold({ slot: 'a' })).rejects.toMatchObject({ status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  });
  it('the same key and body runs the handler once and replays the answer', async () => {
    const k = key('hold'); const slot = `s_${k}`;
    const a = await booking.hold({ slot }, { idempotencyKey: k });
    const b = await booking.hold({ slot }, { idempotencyKey: k });
    expect(a).toEqual({ holdId: `h_${slot}` }); expect(b).toEqual(a); expect(runs[`hold:${slot}`]).toBe(1);
  });
  it('the same key with another body is a 409 conflict, not a second execution', async () => {
    const k = key('conflict');
    await booking.hold({ slot: `x_${k}` }, { idempotencyKey: k });
    await expect(booking.hold({ slot: `y_${k}` }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(runs[`hold:y_${k}`]).toBeUndefined();
  });
  it('a definitive refusal keeps its status and code and is stored for the key', async () => {
    const k = key('cancel'); const before = runs.cancel ?? 0;
    await expect(booking.cancel({ id: 1 }, { idempotencyKey: k })).rejects.toMatchObject({ status: 422, code: 'CANCEL_WINDOW_CLOSED' });
    await expect(booking.cancel({ id: 1 }, { idempotencyKey: k })).rejects.toMatchObject({ status: 422, code: 'CANCEL_WINDOW_CLOSED' });
    expect(runs.cancel).toBe(before + 1);
  });
  it('money commands carry the business key and run once', async () => {
    const id = `bk_${key('m')}`;
    await pay.capture({ bookingId: id }, { idempotencyKey: `capture:${id}` });
    await pay.capture({ bookingId: id }, { idempotencyKey: `capture:${id}` });
    expect(runs[`capture:${id}`]).toBe(1);
  });
  it('an unknown operation and an operation without a handler fail with distinct, stable codes', async () => {
    await expect(booking.nonsense({})).rejects.toMatchObject({ code: 'PORT_UNKNOWN_OP' });
    // The five core ports are fully wired (DS-5e); an owner port whose SERVE flag is OFF (the default) registers no handler and stays 501.
    await expect(clients.get('owner-read-marketplace').zoneRead({ model: 'GrowthCampaign', op: 'findMany' })).rejects.toMatchObject({ status: 501, code: 'PORT_OP_NOT_WIRED' });
  });
  it('an unexpected handler failure never leaks its message to the caller of the HTTP adapter', async () => {
    const r = clients.get('notify').send({ to: 'x' }, { idempotencyKey: key('n') });
    // in process the handler's error propagates; over HTTP a 5xx is "peer unavailable" and a durable op is queued for a retry with the same key; the message never crosses the wire
    if (remote) await expect(r).resolves.toMatchObject({ queued: true, reason: 'PORT_5XX' });
    else await expect(r).rejects.toThrow('internal detail');
  });
});

describe('port contract: HTTP adapter only (security and failure behaviour)', () => {
  beforeAll(() => setMode(true));
  const post = (path: string, body: string, headers: Record<string, string>) => request(baseUrl).post(path).set({ 'content-type': 'application/json', ...headers }).send(body);
  const P = '/api/v1/internal/ports/booking/statusByReference';
  const signed = (o: object = {}) => signPortRequest({ caller: 'contract-test', secret: SECRET, method: 'POST', path: P, body: '{"reference":"r"}', ...o });

  it('serves nothing while the SERVE flag is OFF (404, same as a missing route)', async () => {
    process.env.SEPARATION_PORT_BOOKING_SERVE = 'false';
    expect((await post(P, '{"reference":"r"}', signed().headers)).status).toBe(404);
    process.env.SEPARATION_PORT_BOOKING_SERVE = 'true';
  });
  it('rejects an unsigned call, a wrong secret and a stale timestamp with 401', async () => {
    expect((await post(P, '{"reference":"r"}', {})).status).toBe(401);
    expect((await post(P, '{"reference":"r"}', signed({ secret: 'not-the-secret-not-the-secret-not-the' }).headers)).status).toBe(401);
    expect((await post(P, '{"reference":"r"}', signed({ now: Date.now() - 10 * 60_000 }).headers)).body.code).toBe('STALE_TIMESTAMP');
  });
  it('rejects a body that changed after signing', async () => {
    expect((await post(P, '{"reference":"other"}', signed().headers)).status).toBe(401);
  });
  it('rejects a replayed request (same nonce) with 409 REPLAYED', async () => {
    const h = signed({ nonce: `n-${Date.now()}` }).headers;
    expect((await post(P, '{"reference":"r"}', h)).status).toBe(200);
    const again = await post(P, '{"reference":"r"}', h);
    expect(again.status).toBe(409); expect(again.body.code).toBe('REPLAYED');
  });
  it('a command over the wire without the idempotency header is 400', async () => {
    const p = '/api/v1/internal/ports/booking/hold';
    const h = signPortRequest({ caller: 'contract-test', secret: SECRET, method: 'POST', path: p, body: '{"slot":"z"}' }).headers;
    expect((await post(p, '{"slot":"z"}', h)).status).toBe(400);
  });
  it('a dead peer: a read fails as unavailable and the breaker then fails fast; a durable command is queued in the outbox with its key', async () => {
    const dead = new PortClients(registry, app.get(PortClients)['store'], new HttpPortTransport({ env: { SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:1', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:1', SEPARATION_PORT_SECRET: SECRET }, sleep: async () => undefined, retries: 0, breakerThreshold: 2 }), app.get(OutboxService), prisma);
    dead.env = process.env;
    await expect(dead.get('booking').statusByReference({ reference: 'r' })).rejects.toMatchObject({ status: 503, code: 'PORT_NETWORK' });
    await expect(dead.get('booking').statusByReference({ reference: 'r' })).rejects.toMatchObject({ status: 503 });
    await expect(dead.get('booking').statusByReference({ reference: 'r' })).rejects.toMatchObject({ code: 'PORT_CIRCUIT_OPEN' });
    const k = `capture:bk_dead_${Date.now()}`;
    const q = await dead.get('pay').capture({ bookingId: 'bk_dead' }, { idempotencyKey: k });
    expect(q).toMatchObject({ queued: true });
    const ev = await prisma.outboxEvent.findFirst({ where: { type: 'svc.port.pay.capture', aggregateId: k } });
    expect(ev?.payload).toMatchObject({ key: k, input: { bookingId: 'bk_dead' } });
    await dead.get('pay').capture({ bookingId: 'bk_dead' }, { idempotencyKey: k }); // same key again: still one outbox row
    expect(await prisma.outboxEvent.count({ where: { type: 'svc.port.pay.capture', aggregateId: k } })).toBe(1);
  });
});
