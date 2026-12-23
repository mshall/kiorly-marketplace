import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import { Prisma } from '@kiorly/prisma-client';
import { MARKETPLACE_OWNED_ACCESS, PROVIDER_OWNED_ACCESS, PROVIDER_OWNED_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { HttpPortTransport } from '@kiorly/platform/service-ports/http-port-transport';
import { MemoryPortStateStore } from '@kiorly/platform/service-ports/port-state-store';
import { PortRegistry } from '@kiorly/platform/service-ports/port-registry';
import { PortServerController } from '@kiorly/platform/service-ports/port-server';
import { OwnerPortHandlers } from '@kiorly/platform/service-ports/owner-port-handlers';
import { OwnerPortRemote, remoteAccess, remoteOwnedReads, remoteServiceHandle, remoteZoneReader } from '@kiorly/platform/service-ports/owner-port-clients';
import { ZONE_READ_OWNER } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { assertPortTransportConfig, isPortRemote, portTransportMode } from '@kiorly/platform/service-ports/port-config';
import { signPortRequest } from '@kiorly/platform/service-ports/port-signing';
import { decodeWire, encodeWire } from '@kiorly/platform/service-ports/port-wire-codec';

const SECRET = 'owner-ports-pair-secret-0123456789abcdef-xyz';
const SERVED = ['OWNER_READ_PROVIDER', 'OWNER_WRITE_PROVIDER', 'SERVICE_HANDLE_PROVIDER'];

describe('wire codec', () => {
  it('restores Date, bigint, Decimal and bytes, drops undefined members and escapes a payload that uses the tag key', () => {
    const v = { at: new Date('2026-12-20T10:00:00.000Z'), n: 12345678901234567890n, price: new Prisma.Decimal('12.50'), raw: Buffer.from('abc'), list: [new Date(0), null, 3], gone: undefined, nested: { $t: 'D', v: 'not a date' } };
    const back = decodeWire(JSON.parse(JSON.stringify(encodeWire(v)))) as typeof v;
    expect(back.at).toEqual(v.at); expect(back.n).toBe(v.n); expect(back.price.toString()).toBe('12.5'); expect(Buffer.from(back.raw).toString()).toBe('abc');
    expect(back.list).toEqual([new Date(0), null, 3]); expect('gone' in back).toBe(false); expect(back.nested).toEqual({ $t: 'D', v: 'not a date' });
  });
});

describe('transport switch (fail closed, default in process)', () => {
  const peer = { SEPARATION_PEER_PROVIDER_URL: 'http://p', SEPARATION_PEER_MARKETPLACE_URL: 'http://m', SEPARATION_PEER_SHARED_URL: 'http://s', SEPARATION_PORT_SECRET: SECRET };
  it('defaults to in process and keeps every port local', () => {
    expect(portTransportMode({})).toBe('inprocess'); expect(isPortRemote('owner-read-provider', {})).toBe(false); expect(assertPortTransportConfig({})).toEqual([]);
  });
  it('refuses an unknown mode, the monolith in http mode, and http without a peer URL or secret (names only)', () => {
    expect(() => portTransportMode({ KIORLY_PORT_TRANSPORT: 'grpc' })).toThrow(/inprocess or http/);
    expect(() => assertPortTransportConfig({ KIORLY_PORT_TRANSPORT: 'http' })).toThrow(/KIORLY_SERVICE_ROLE/);
    expect(() => assertPortTransportConfig({ KIORLY_PORT_TRANSPORT: 'http', KIORLY_SERVICE_ROLE: 'marketplace' })).toThrow(/SEPARATION_PEER_PROVIDER_URL.*SEPARATION_PORT_SECRET/);
    expect(() => assertPortTransportConfig({ KIORLY_PORT_TRANSPORT: 'http', KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PORT_SECRET: 'short' })).toThrow(/SEPARATION_PORT_SECRET/);
    try { assertPortTransportConfig({ KIORLY_PORT_TRANSPORT: 'http', KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PORT_SECRET: SECRET }); } catch (e) { expect((e as Error).message).not.toContain(SECRET); }
  });
  it('http mode makes the other zone ports remote, never the own or served ones; an explicit per-port flag wins', () => {
    const env = { ...peer, KIORLY_PORT_TRANSPORT: 'http', KIORLY_SERVICE_ROLE: 'marketplace' };
    expect(isPortRemote('owner-read-provider', env)).toBe(true); expect(isPortRemote('owner-read-marketplace', env)).toBe(false);
    expect(isPortRemote('owner-read-provider', { ...env, SEPARATION_PORT_OWNER_READ_PROVIDER_REMOTE: 'false' })).toBe(false);
    expect(isPortRemote('pay', { ...env, SEPARATION_PORT_PAY_SERVE: 'true' })).toBe(false);
    expect(assertPortTransportConfig(env)).toContain('owner-read-provider');
    expect(assertPortTransportConfig({ ...peer, SEPARATION_PORT_BOOKING_REMOTE: 'true' })).toEqual(['booking']);
  });
});

describe('owner ports over signed HTTP (contract)', () => {
  let server: Server; let baseUrl: string; let transport: HttpPortTransport; let remote: OwnerPortRemote;
  const saved: Record<string, string | undefined> = {};
  const calls: string[] = [];
  const labOrderCreate = jest.fn(async (a: unknown) => { calls.push('create'); return { id: 'lo1', ...(a as { data: object }).data, createdAt: new Date('2026-12-20T09:00:00.000Z') }; });
  const bookingFindMany = jest.fn(async (_a?: unknown) => [{ id: 'b1', startsAt: new Date('2026-12-21T09:00:00.000Z'), fee: new Prisma.Decimal('99.90') }]);
  const bookingFindUniqueOrThrow = jest.fn(async () => { throw Object.assign(new Error('nf'), { code: 'P2025' }); });
  const catalogGetRow = jest.fn(async (id: string) => ({ id, nameEn: 'Dr A', createdAt: new Date('2026-01-01T00:00:00.000Z') }));
  const catalogSlots = jest.fn(async (_p: unknown, _t: string, from: Date, to: Date) => [{ startsAt: from, endsAt: to }]);
  const catalogCareTypeEnabled = jest.fn(async (ct: string, market?: string) => ({ ct, market: market ?? 'EG', enabled: true }));
  const surveysVerify = jest.fn(async (token: string) => ({ ok: token === 't1' }));
  const surveysDisplayName = jest.fn(async (id: string) => `name:${id}`);
  const labQuoteFor = jest.fn(async () => ({ total: new Prisma.Decimal('120.50'), at: new Date('2026-12-21T08:00:00.000Z') }));
  const bindings = new Map<unknown, unknown>([
    [PROVIDER_OWNED_READS, { labOrder: { findMany: jest.fn(async () => [{ id: 'lo1' }]) } }],
    [PROVIDER_OWNED_ACCESS, { labOrder: () => ({ findFirst: jest.fn(async () => ({ id: 'lo1' })), create: labOrderCreate, update: jest.fn() }) }],
    [SVC.catalog, { getRow: catalogGetRow, search: jest.fn(), slots: catalogSlots, careTypeEnabled: catalogCareTypeEnabled }],
    [SVC.surveys, { verify: surveysVerify, displayName: surveysDisplayName, recordFromReview: jest.fn() }],
    [SVC.lab, { quoteFor: labQuoteFor, searchTests: jest.fn(async () => [{ code: 'CBC' }]) }],
    [SVC.pharmacy, { pharmacies: jest.fn(async () => [{ id: 'ph1' }]), erxHandoffState: jest.fn(async () => ({ state: 'READY' })) }],
  ]);
  const env = (over: object = {}) => ({ SEPARATION_PEER_PROVIDER_URL: baseUrl, SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'marketplace', ...over });
  const mk = (over: object = {}, o: object = {}) => { transport = new HttpPortTransport({ env: env(over), retries: 0, sleep: async () => {}, ...o }); remote = new OwnerPortRemote(transport); return remote; };

  beforeAll(async () => {
    for (const k of ['SEPARATION_PORT_SECRET', ...SERVED.map((n) => `SEPARATION_PORT_${n}_SERVE`)]) saved[k] = process.env[k];
    process.env.SEPARATION_PORT_SECRET = SECRET;
    for (const n of SERVED) process.env[`SEPARATION_PORT_${n}_SERVE`] = 'true';
    const zr = new ZoneReads();
    zr.provide('BookingIntent', { findMany: bookingFindMany, findUniqueOrThrow: bookingFindUniqueOrThrow } as never);
    const registry = new PortRegistry();
    new OwnerPortHandlers(registry, { get: (t: unknown) => bindings.get(t) } as never, zr).onModuleInit();
    const ctl = new PortServerController(registry, new MemoryPortStateStore());
    server = createServer((rq, rs) => {
      const chunks: Buffer[] = []; rq.on('data', (c) => chunks.push(c)); rq.on('end', async () => {
        const [port, op] = (rq.url ?? '').replace('/api/v1/internal/ports/', '').split('/');
        const raw = Buffer.concat(chunks);
        const res = { status(n: number) { rs.statusCode = n; return res; }, json(b: unknown) { rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify(b)); }, setHeader: (k: string, v: string) => rs.setHeader(k, v) };
        await ctl.handle(port, op, { rawBody: raw, headers: rq.headers, body: raw.length ? JSON.parse(raw.toString()) : {} }, res);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  beforeEach(() => { calls.length = 0; jest.clearAllMocks(); });

  it('zone read: success restores Date and Decimal; args (with a Date) reach the owner decoded', async () => {
    const r = remoteZoneReader(mk(), 'BookingIntent') as unknown as { findMany: (a?: unknown) => Promise<Array<{ startsAt: Date; fee: Prisma.Decimal }>> };
    const since = new Date('2026-12-01T00:00:00.000Z');
    const rows = await r.findMany({ where: { startsAt: { gte: since } } });
    expect(rows[0].startsAt).toEqual(new Date('2026-12-21T09:00:00.000Z')); expect(rows[0].fee.toString()).toBe('99.9');
    expect(bookingFindMany).toHaveBeenCalledWith({ where: { startsAt: { gte: since } } });
  });
  it('zone read: an empty table is an empty array, a missing owner reader is a typed 503 (never empty data)', async () => {
    bookingFindMany.mockResolvedValueOnce([]);
    const r = remoteZoneReader(mk(), 'BookingIntent') as unknown as { findMany: () => Promise<unknown[]>; count: () => Promise<number> };
    expect(await r.findMany()).toEqual([]);
    const lab = remoteZoneReader(remote, 'LabBooking') as unknown as { findMany: () => Promise<unknown> };
    await expect(lab.findMany()).rejects.toMatchObject({ response: { code: 'OWNER_PORT_UNAVAILABLE' } }); // no local reader at the owner: ZONE_READ_UNAVAILABLE 503
  });
  it('zone read: OrThrow on a missing row is a 404 with a stable code', async () => {
    const r = remoteZoneReader(mk(), 'BookingIntent') as unknown as { findUniqueOrThrow: (a: unknown) => Promise<unknown> };
    await expect(r.findUniqueOrThrow({ where: { id: 'x' } })).rejects.toMatchObject({ status: 404 }); // package #58: ApiError carrying the owner's status
    await expect(r.findUniqueOrThrow({ where: { id: 'x' } })).rejects.toBeInstanceOf(ApiError);
  });
  it('refuses a model the owner does not own, and an operation that is not a read', async () => {
    const wrongZone = remoteZoneReader(mk(), 'GrowthCampaign') as unknown as { findMany: () => Promise<unknown> }; // marketplace-owned, sent to the provider port
    expect(ZONE_READ_OWNER.GrowthCampaign).toBe('MARKETPLACE');
    await expect(remote.call('owner-read-provider', 'zoneRead', { model: 'GrowthCampaign', op: 'findMany' })).rejects.toMatchObject({ status: 403 });
    await expect(remote.call('owner-read-provider', 'zoneRead', { model: 'BookingIntent', op: 'deleteMany' })).rejects.toMatchObject({ status: 403 });
    await expect(remote.call('owner-read-provider', 'ownedRead', { delegate: 'bookingIntent', op: 'findMany' })).rejects.toMatchObject({ status: 403 });
    await expect(remote.call('owner-read-provider', 'accessRead', { delegate: 'labOrder', op: 'create' })).rejects.toMatchObject({ status: 403 }); // a write through the read port
    await expect(remote.call('owner-write-provider', 'accessWrite', { delegate: 'labOrder', op: 'findFirst' }, 'k-w1')).rejects.toMatchObject({ status: 403 });
    await expect(remote.call('owner-write-provider', 'accessWrite', { delegate: 'labOrder', op: 'delete' }, 'k-w2')).rejects.toMatchObject({ status: 403 });
    void wrongZone;
  });
  it('owner reads and access reads go through the owner binding', async () => {
    const owned = remoteOwnedReads(mk(), 'PROVIDER') as unknown as { labOrder: { findMany: () => Promise<unknown> } };
    expect(await owned.labOrder.findMany()).toEqual([{ id: 'lo1' }]);
    const access = remoteAccess(remote, 'PROVIDER') as unknown as { labOrder: (tx?: unknown) => { findFirst: (a?: unknown) => Promise<unknown> } };
    expect(await access.labOrder().findFirst({ where: { id: 'lo1' } })).toEqual({ id: 'lo1' });
  });
  it('access write: needs no caller key, replays a retry with the same key once, and runs a caller transaction as a non-transaction-bound intent (DS-5f, no 501)', async () => {
    const access = remoteAccess(mk(), 'PROVIDER') as unknown as { labOrder: (tx?: unknown) => { create: (a: unknown) => Promise<{ createdAt: Date; id: string }> } };
    const row = await access.labOrder().create({ data: { note: 'x' } });
    expect(row.createdAt).toEqual(new Date('2026-12-20T09:00:00.000Z')); expect(calls).toEqual(['create']);
    const viaTx = await access.labOrder({ tx: true }).create({ data: { note: 'z' } }); // a truthy db is accepted: idempotent intent, never the old TX_NOT_SUPPORTED_REMOTE 501
    expect(viaTx.createdAt).toEqual(new Date('2026-12-20T09:00:00.000Z')); expect(calls).toEqual(['create', 'create']);
    // the same key and body twice = one execution (what the transport does when an answer is lost and it retries)
    const body = JSON.stringify({ delegate: 'labOrder', op: 'create', args: { data: { note: 'y' } } });
    const post = async (key: string, now = Date.now(), nonce = randomUUID(), secret = SECRET) => {
      const path = '/api/v1/internal/ports/owner-write-provider/accessWrite';
      const s = signPortRequest({ caller: 'marketplace', secret, method: 'POST', path, body, idempotencyKey: key || undefined, now, nonce });
      return fetch(`${baseUrl}${path}`, { method: 'POST', headers: { ...s.headers, 'content-type': 'application/json' }, body });
    };
    calls.length = 0;
    const a = await post('k-1'), b = await post('k-1');
    expect(a.status).toBe(200); expect(b.status).toBe(200); expect(b.headers.get('x-idempotent-replay')).toBe('true'); expect(calls).toEqual(['create']);
    expect((await post('')).status).toBe(400); // state change without a key
    // bad signature, stale timestamp, replayed nonce
    expect((await post('k-2', Date.now(), randomUUID(), 'another-secret-another-secret-another-1')).status).toBe(401);
    const stale = await post('k-3', Date.now() - 120_000); expect(stale.status).toBe(401); expect(await stale.json()).toEqual({ code: 'STALE_TIMESTAMP' });
    const n = randomUUID(); expect((await post('k-4', Date.now(), n)).status).toBe(200); expect((await post('k-5', Date.now(), n)).status).toBe(409);
    expect(calls).toEqual(['create', 'create']); // k-1 once, k-4 once; nothing from the rejected requests
  });
  it('client errors map to typed exceptions: bad signature (401), stale timestamp (401), peer down (503)', async () => {
    const r = remoteZoneReader(mk({ SEPARATION_PORT_SECRET: 'wrong-secret-wrong-secret-wrong-secret-1' }), 'BookingIntent') as unknown as { count: () => Promise<number> };
    await expect(r.count()).rejects.toMatchObject({ status: 401, response: { code: 'BAD_SIGNATURE' } });
    const stale = remoteZoneReader(mk({}, { now: () => Date.now() - 120_000 }), 'BookingIntent') as unknown as { count: () => Promise<number> };
    await expect(stale.count()).rejects.toMatchObject({ status: 401, response: { code: 'STALE_TIMESTAMP' } });
    const down = remoteZoneReader(mk({ SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:1' }), 'BookingIntent') as unknown as { count: () => Promise<number> };
    const e = await down.count().catch((x) => x); expect(e).toBeInstanceOf(ApiError); expect(e.getStatus()).toBe(503); expect(e.getResponse()).toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE', reason: 'PORT_NETWORK' });
    const unset = remoteZoneReader(mk({ SEPARATION_PEER_PROVIDER_URL: '' }), 'BookingIntent') as unknown as { count: () => Promise<number> };
    await expect(unset.count()).rejects.toMatchObject({ response: { code: 'OWNER_PORT_UNAVAILABLE', reason: 'PORT_NOT_CONFIGURED' } });
  });
  it('service handle: an exposed read method works with Dates restored; anything else is a typed 501 or 403', async () => {
    const h = remoteServiceHandle(mk(), 'catalog') as { getRow: (id: string) => Promise<{ createdAt: Date }>; deleteEverything: () => unknown };
    expect((await h.getRow('p1')).createdAt).toEqual(new Date('2026-01-01T00:00:00.000Z')); expect(catalogGetRow).toHaveBeenCalledWith('p1');
    expect(() => h.deleteEverything()).toThrow(HttpException);
    await expect(remote.call('service-handle-provider', 'read', { key: 'catalog', method: 'search_all', args: [] })).rejects.toMatchObject({ status: 403 });
    await expect(remote.call('service-handle-provider', 'command', { key: 'catalog', method: 'getRow', args: ['x'] }, 'k-cmd')).rejects.toMatchObject({ status: 403 }); // a read method is not a command
  });
  it('provider removal stage 1: the new read handles (catalog.slots/careTypeEnabled, surveys, lab, pharmacy) cross the wire with Dates and Decimals restored; an unexposed method stays refused', async () => {
    const from = new Date('2026-12-22T09:00:00.000Z'), to = new Date('2026-12-22T17:00:00.000Z');
    const catalog = remoteServiceHandle(mk(), 'catalog') as { slots: (p: unknown, t: string, f: Date, t2: Date) => Promise<Array<{ startsAt: Date; endsAt: Date }>>; careTypeEnabled: (c: string, m?: string) => Promise<{ enabled: boolean }> };
    const slots = await catalog.slots({ id: 'p1' }, 'ct1', from, to);
    expect(slots[0]!.startsAt).toEqual(from); expect(slots[0]!.endsAt).toEqual(to); expect(catalogSlots).toHaveBeenCalledWith({ id: 'p1' }, 'ct1', from, to);
    expect(await catalog.careTypeEnabled('CLINIC', 'AE')).toMatchObject({ enabled: true, market: 'AE' });
    const surveys = remoteServiceHandle(mk(), 'surveys') as { verify: (t: string) => Promise<{ ok: boolean }>; displayName: (id: string) => Promise<string> };
    expect(await surveys.verify('t1')).toEqual({ ok: true }); expect(await surveys.displayName('x')).toBe('name:x');
    const lab = remoteServiceHandle(mk(), 'lab') as { quoteFor: () => Promise<{ total: Prisma.Decimal; at: Date }>; searchTests: () => Promise<unknown[]> };
    const q = await lab.quoteFor(); expect(new Prisma.Decimal(q.total).toString()).toBe('120.5'); expect(q.at).toEqual(new Date('2026-12-21T08:00:00.000Z'));
    expect(await lab.searchTests()).toEqual([{ code: 'CBC' }]);
    const pharmacy = remoteServiceHandle(mk(), 'pharmacy') as { pharmacies: () => Promise<unknown[]>; erxHandoffState: () => Promise<unknown> };
    expect(await pharmacy.pharmacies()).toEqual([{ id: 'ph1' }]); expect(await pharmacy.erxHandoffState()).toEqual({ state: 'READY' });
    // the stage 2 commands (recordFromReview, track, updateRating) are covered by service-handle-commands.unit.spec.ts; a method nobody exposed stays refused:
    await expect(remote.call('service-handle-provider', 'read', { key: 'surveys', method: 'deleteEverything', args: [] })).rejects.toMatchObject({ status: 403 });
  });
  it('a port that is not served here answers 404 (same as no route)', async () => {
    await expect(mk().call('owner-read-marketplace', 'zoneRead', { model: 'GrowthCampaign', op: 'findMany' })).rejects.toBeDefined();
    const res = await fetch(`${baseUrl}/api/v1/internal/ports/owner-read-marketplace/zoneRead`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
  });
  it('marketplace-zone access has the same table list as the in-process port', () => {
    expect(Object.keys(remoteAccess(new OwnerPortRemote(new HttpPortTransport()), 'MARKETPLACE')).sort()).toEqual(Object.keys((MARKETPLACE_OWNED_ACCESS as unknown as object) && require('@kiorly/platform/service-ports/owner-port-catalogue').ACCESS_OPS.MARKETPLACE).sort());
  });
});

describe('ZoneReads remote fallback', () => {
  const reader = { findMany: async () => [1] };
  it('without a resolver the 503 stays; a local reader always wins; a resolver fills only the gap', () => {
    const z = new ZoneReads();
    expect(() => z.of('BookingIntent')).toThrow(ServiceUnavailableException);
    z.useRemote(() => reader);
    expect(z.of('BookingIntent')).toBe(reader); expect(z.has('BookingIntent')).toBe(false); expect(z.local('BookingIntent')).toBeUndefined();
    const local = { findMany: async () => [2] }; z.provide('BookingIntent', local as never);
    expect(z.of('BookingIntent')).toBe(local);
    z.useRemote(() => undefined); expect(() => z.of('LabBooking')).toThrow(ServiceUnavailableException);
  });
});

describe('ZONE_READ_OWNER stays equal to the zone of the module that registers each reader', () => {
  const src = join(__dirname, '..');
  const zones = (JSON.parse(readFileSync(join(src, '..', 'boundaries', 'classification.json'), 'utf8')) as { modules: Record<string, { zone: string }> }).modules;
  it('matches every adapter', () => {
    const seen = new Set<string>();
    for (const dir of readdirSync(src)) {
      for (const f of existsSync(join(src, dir)) && !dir.includes('.') ? readdirSync(join(src, dir)).filter((x) => x.endsWith('-zone-reads.ts')) : []) {
        for (const m of readFileSync(join(src, dir, f), 'utf8').matchAll(/\.provide\('([A-Za-z]+)'/g)) { seen.add(m[1]); expect([m[1], ZONE_READ_OWNER[m[1] as keyof typeof ZONE_READ_OWNER]]).toEqual([m[1], zones[dir].zone]); }
      }
    }
    // Stage 4: the PROVIDER-owned readers are registered by modules that now live in kiorly-provider-services (its own copy of this check compares them there);
    // here every MARKETPLACE-owned reader must have its adapter, and no adapter may register a model another zone owns.
    expect([...seen].sort()).toEqual(Object.entries(ZONE_READ_OWNER).filter(([, z]) => z === 'MARKETPLACE').map(([m]) => m).sort());
  });
});
