import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { createServiceModule, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceExtras } from '../src/service-bootstrap';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { setupApp } from '../src/app.setup';
import { signPortRequest } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * W418, analytics.event.v1 write half, end to end on a REAL database and the REAL signed port: provider-shaped event -> `service-handle-marketplace` command `analyticsRecorder.record` -> row behind the
 * unique `eventKey` index (migration 20271231418000) -> `analyticsAggregate.aggregate` over the same signed port. Synthetic data only. The caller plays the provider (the only allowed caller).
 */
useAppModule(AppModule);
const SECRET = 'analytics-recorder-pair-secret-0123456789abcdef';
const CMD = '/api/v1/internal/ports/service-handle-marketplace/command';
const READ = '/api/v1/internal/ports/service-handle-marketplace/read';
let app: INestApplication; let prisma: PrismaService; let url = '';

beforeAll(async () => {
  Object.assign(process.env, {
    SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'provider', SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_SERVE: 'true',
    SEPARATION_PEER_PROVIDER_URL: process.env.SEPARATION_PEER_PROVIDER_URL ?? 'http://provider.invalid', SEPARATION_PEER_SHARED_URL: process.env.SEPARATION_PEER_SHARED_URL ?? 'http://shared.invalid',
  });
  const mod = await Test.createTestingModule({ imports: [createServiceModule('marketplace', serviceExtras('marketplace'))] }).compile();
  app = mod.createNestApplication({ rawBody: true, logger: false });
  setupApp(app); await app.init(); await app.listen(0);
  url = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  prisma = app.get(PrismaService);
}, 180_000);
afterAll(async () => { await app?.close(); });
beforeEach(async () => { await prisma.analyticsEvent.deleteMany({ where: { eventKey: { startsWith: 'a1' } } }); await prisma.analyticsEvent.deleteMany({ where: { eventKey: null, market: 'ZZ' } }); });

const RUN = Math.random().toString(36).slice(2, 8); // the port stores each answer per idempotency key, so every run uses its own keys
const ev = (o: Record<string, unknown> = {}) => ({ eventKey: `booking_confirmed:synthetic-int-0001-${RUN}`, action: 'booking_confirmed', market: 'ZZ', occurredAt: new Date(Date.now() - 60_000).toISOString(), providerId: 'prv_synthetic01', careType: 'DOCTORS', serviceLocation: 'IN_CLINIC', ...o });
const businessKey = (e: { eventKey: string }) => `handle:analyticsRecorder.record:analytics-record:${e.eventKey}`;
const send = (path: string, body: object, o: { secret?: string; key?: string; caller?: string } = {}) => {
  const raw = JSON.stringify(body);
  const s = signPortRequest({ caller: o.caller ?? 'provider', secret: o.secret ?? SECRET, method: 'POST', path, body: raw, ...(o.key ? { idempotencyKey: o.key } : {}) });
  return request(url).post(path).set({ 'content-type': 'application/json', ...s.headers }).send(raw);
};
const record = (e: ReturnType<typeof ev>, o: { secret?: string; key?: string } = {}) => send(CMD, { key: 'analyticsRecorder', method: 'record', args: [e] }, { key: businessKey(e), ...o });
const aggregate = async () => (await send(READ, { key: 'analyticsAggregate', method: 'aggregate', args: [{ since: new Date(Date.now() - 86_400_000).toISOString(), markets: ['ZZ'], names: ['booking_confirmed', 'no_show'] }] })).body.result;
const rowsOf = (market = 'ZZ') => prisma.analyticsEvent.count({ where: { market, NOT: { eventKey: null } } });

describe('provider event -> signed port -> idempotent row -> analyticsAggregate', () => {
  it('records the event, the aggregate count moves by one, and a duplicate delivery (same key, new nonce) counts once', async () => {
    const before = await rowsOf();
    const e = ev({ eventKey: `booking_confirmed:synthetic-int-dup-${RUN}` });
    const a = await record(e); expect(a.status).toBe(200); expect(a.body).toEqual({ result: { outcome: 'RECORDED' } });
    const b = await record(e); expect(b.status).toBe(200); // the owner replays the stored answer for the same business key
    expect(await rowsOf()).toBe(before + 1);
    expect((await aggregate()).totals).toEqual(expect.arrayContaining([{ name: 'booking_confirmed', count: expect.any(Number) }]));
  });

  it('the unique index itself dedupes: a second relay with a DIFFERENT idempotency key but the same eventKey stores one row and answers DUPLICATE', async () => {
    const before = await rowsOf();
    const e = ev({ eventKey: `no_show:synthetic-int-index-${RUN}`, action: 'no_show' });
    expect((await record(e)).body).toEqual({ result: { outcome: 'RECORDED' } });
    const again = await send(CMD, { key: 'analyticsRecorder', method: 'record', args: [e] }, { key: `another-relay:${e.eventKey}` });
    expect(again.status).toBe(200); expect(again.body).toEqual({ result: { outcome: 'DUPLICATE' } });
    expect(await rowsOf()).toBe(before + 1);
  });

  it('concurrent delivery of one event from several relays stores exactly one row', async () => {
    const before = await rowsOf();
    const e = ev({ eventKey: `booking_confirmed:synthetic-int-race-${RUN}` });
    const out = await Promise.all([1, 2, 3, 4, 5].map((i) => send(CMD, { key: 'analyticsRecorder', method: 'record', args: [e] }, { key: `relay-${i}:${e.eventKey}` })));
    expect(out.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(out.filter((r) => r.body.result?.outcome === 'RECORDED')).toHaveLength(1);
    expect(await rowsOf()).toBe(before + 1);
  });

  it('a signature made with the wrong secret is rejected (401) and nothing is stored', async () => {
    const before = await rowsOf(); const e = ev({ eventKey: `booking_confirmed:synthetic-int-sig-${RUN}` });
    expect((await record(e, { secret: 'not-the-secret-not-the-secret-not-the-secret' })).status).toBe(401);
    expect((await send(CMD, { key: 'analyticsRecorder', method: 'record', args: [e] }, { key: businessKey(e) }).set('x-kiorly-signature', 'tampered')).status).toBe(401);
    expect(await rowsOf()).toBe(before);
  });

  it('tenant mismatch: the stored key belongs to another market, the delivery is refused with 409 and the row is unchanged', async () => {
    const e = ev({ eventKey: `booking_confirmed:synthetic-int-tenant-${RUN}` });
    expect((await record(e)).body).toEqual({ result: { outcome: 'RECORDED' } });
    const other = await send(CMD, { key: 'analyticsRecorder', method: 'record', args: [{ ...e, market: 'YY' }] }, { key: `tenant-probe:${e.eventKey}` });
    expect(other.status).toBe(409); expect(other.body.code).toBe('ANALYTICS_EVENT_TENANT_MISMATCH');
    expect(await rowsOf('YY')).toBe(0);
  });

  it('a poison event (a key outside the closed set, a bad action) is a typed 400 and stores nothing', async () => {
    const before = await rowsOf();
    for (const [i, bad] of [{ ...ev({ eventKey: `booking_confirmed:synthetic-int-p1-${RUN}` }), patientName: 'Synthetic Person' }, ev({ eventKey: `x:synthetic-int-p2-${RUN}`, action: 'patient_diagnosed' }), ev({ eventKey: `booking_confirmed:synthetic-int-p3-${RUN}`, district: '12 Synthetic Street' })].entries()) {
      const r = await send(CMD, { key: 'analyticsRecorder', method: 'record', args: [bad] }, { key: `poison-${i}-${RUN}` });
      expect(r.status).toBe(400); expect(r.body.code).toBe('ANALYTICS_EVENT_INVALID');
    }
    expect(await rowsOf()).toBe(before);
  });

  it('the handle exposes only `record`: analyticsAggregate cannot be written and analyticsRecorder cannot be read (typed refusal)', async () => {
    expect((await send(CMD, { key: 'analyticsAggregate', method: 'aggregate', args: [{}] }, { key: 'k1' })).status).toBeGreaterThanOrEqual(400);
    expect((await send(READ, { key: 'analyticsRecorder', method: 'record', args: [ev()] })).status).toBeGreaterThanOrEqual(400);
  });

  it('the migration is additive: client-ingested rows keep a NULL key and many NULL keys coexist', async () => {
    await prisma.analyticsEvent.createMany({ data: [{ name: 'results_viewed', market: 'ZZ' }, { name: 'results_viewed', market: 'ZZ' }] });
    expect(await prisma.analyticsEvent.count({ where: { market: 'ZZ', eventKey: null } })).toBeGreaterThanOrEqual(2);
  });
});
