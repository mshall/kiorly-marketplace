import { createServer, type Server } from 'node:http';
import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // the local bindings only need the injection token; the real service pulls ESM-only Nest into a unit run
import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { BOOKING_EVENT_READS, PROVIDER_DIRECTORY_READS, PROVIDER_INDEX_WRITES, READ_OPS, type BookingEventReads, type ProviderDirectoryReads, type ProviderIndexWritePort } from '@kiorly/platform/common/ports/owner-reads.port';
import { OWNER_READ_PROVIDERS, OWNER_READ_PROVIDERS_2, OWNER_READ_TOKENS, OWNER_READ_TOKENS_2 } from '../booking/owner-reads.providers';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { HttpPortTransport } from '@kiorly/platform/service-ports/http-port-transport';
import { MemoryPortStateStore } from '@kiorly/platform/service-ports/port-state-store';
import { PortRegistry } from '@kiorly/platform/service-ports/port-registry';
import { PortServerController } from '@kiorly/platform/service-ports/port-server';
import { OwnerPortHandlers } from '@kiorly/platform/service-ports/owner-port-handlers';
import { OwnerPortRemote, remoteBookingEventReads, remoteProviderDirectoryReads, remoteProviderIndexWrites } from '@kiorly/platform/service-ports/owner-port-clients';
import { OwnerClientsModule } from '@kiorly/platform/service-ports/owner-clients.module';
import { ServicePortsModule } from '@kiorly/platform/service-ports/service-ports.module';
import { PORT_DEFS } from '@kiorly/platform/service-ports/port-definitions';
import { isPortRemote, isPortServed } from '@kiorly/platform/service-ports/port-config';
import { encodeWire } from '@kiorly/platform/service-ports/port-wire-codec';
import { signPortRequest } from '@kiorly/platform/service-ports/port-signing';

const SECRET = 'owner-token-ports-pair-secret-0123456789abcdef-xyz';
const PORTS = ['owner-booking-event-reads', 'owner-provider-directory-reads', 'owner-provider-index-writes'] as const;
const SERVED = ['OWNER_BOOKING_EVENT_READS', 'OWNER_PROVIDER_DIRECTORY_READS', 'OWNER_PROVIDER_INDEX_WRITES'];

describe('DS-5c single-token owner ports over signed HTTP (contract)', () => {
  let server: Server; let baseUrl: string; let transport: HttpPortTransport; let remote: OwnerPortRemote;
  const saved: Record<string, string | undefined> = {};
  const bookingEventFindMany = jest.fn(async (_a?: unknown) => [{ id: 'be1', startsAt: new Date('2026-12-21T09:00:00.000Z'), fee: new Prisma.Decimal('99.90'), createdAt: new Date('2026-12-20T09:00:00.000Z') }]);
  const bookingEventFindUnique = jest.fn(async () => ({ id: 'be1' }));
  const providerFindUnique = jest.fn(async (_a?: unknown) => ({ id: 'p1', nameEn: 'Dr A', createdAt: new Date('2026-01-01T00:00:00.000Z') }));
  const providerCount = jest.fn(async () => 7);
  const providerUpdateMany = jest.fn(async (_a?: unknown) => ({ count: 3 }));
  const bookingEventView = { findMany: bookingEventFindMany, findFirst: jest.fn(), findUnique: bookingEventFindUnique, count: jest.fn(), groupBy: jest.fn(), aggregate: jest.fn() };
  const providerView = { findMany: jest.fn(), findFirst: jest.fn(), findUnique: providerFindUnique, count: providerCount, groupBy: jest.fn(), aggregate: jest.fn() };
  const bindings = new Map<unknown, unknown>([
    [BOOKING_EVENT_READS, bookingEventView],
    [PROVIDER_DIRECTORY_READS, providerView],
    [PROVIDER_INDEX_WRITES, { updateMany: providerUpdateMany }],
  ]);
  const env = (over: object = {}) => ({ SEPARATION_PEER_PROVIDER_URL: baseUrl, SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'marketplace', ...over });
  const mk = (over: object = {}, o: object = {}) => { transport = new HttpPortTransport({ env: env(over), retries: 0, sleep: async () => {}, ...o }); remote = new OwnerPortRemote(transport); return remote; };

  beforeAll(async () => {
    for (const k of ['SEPARATION_PORT_SECRET', ...SERVED.map((n) => `SEPARATION_PORT_${n}_SERVE`)]) saved[k] = process.env[k];
    process.env.SEPARATION_PORT_SECRET = SECRET;
    for (const n of SERVED) process.env[`SEPARATION_PORT_${n}_SERVE`] = 'true';
    const registry = new PortRegistry();
    new OwnerPortHandlers(registry, { get: (t: unknown) => bindings.get(t) } as never, new ZoneReads()).onModuleInit();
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
  beforeEach(() => jest.clearAllMocks());

  it('BOOKING_EVENT_READS: round trip restores Date and Decimal; args with a Date reach the owner binding decoded', async () => {
    const r = remoteBookingEventReads(mk()) as unknown as { findMany: (a?: unknown) => Promise<Array<{ id: string; startsAt: Date; fee: Prisma.Decimal }>> };
    const since = new Date('2026-12-01T00:00:00.000Z');
    const rows = await r.findMany({ where: { startsAt: { gte: since } } });
    expect(rows[0]!.id).toBe('be1');
    expect(rows[0]!.startsAt).toEqual(new Date('2026-12-21T09:00:00.000Z'));
    expect(rows[0]!.fee.toString()).toBe('99.9');
    expect(bookingEventFindMany).toHaveBeenCalledWith({ where: { startsAt: { gte: since } } });
  });

  it('PROVIDER_DIRECTORY_READS: round trip has the same READ_OPS surface as readOnlyView; reads only, no write member', async () => {
    const r = remoteProviderDirectoryReads(mk()) as unknown as Record<string, unknown> & { findUnique: (a?: unknown) => Promise<{ id: string; createdAt: Date }>; count: () => Promise<number> };
    expect(Object.keys(r).sort()).toEqual([...READ_OPS].sort());
    expect(r['update']).toBeUndefined(); expect(r['updateMany']).toBeUndefined(); expect(r['deleteMany']).toBeUndefined();
    expect(Object.keys(PORT_DEFS['owner-provider-directory-reads'].ops).sort()).toEqual([...READ_OPS].sort());
    const row = await r.findUnique({ where: { id: 'p1' } });
    expect(row).toEqual({ id: 'p1', nameEn: 'Dr A', createdAt: new Date('2026-01-01T00:00:00.000Z') });
    expect(providerFindUnique).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(await r.count()).toBe(7);
  });

  it('PROVIDER_INDEX_WRITES: updateMany round-trips and every logical call carries its own idempotency key', async () => {
    const captured: Array<{ url: string; headers: Record<string, string> }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => { captured.push({ url: String(url), headers: init?.headers as Record<string, string> }); return fetch(url, init); }) as typeof fetch;
    const w = remoteProviderIndexWrites(mk({}, { fetchImpl: f }));
    const args = { where: { id: { in: ['p1'] } }, data: { nextSlotAt: null } };
    expect(await w.updateMany(args as never)).toEqual({ count: 3 });
    expect(providerUpdateMany).toHaveBeenCalledWith(args);
    await w.updateMany(args as never);
    expect(providerUpdateMany).toHaveBeenCalledTimes(2);
    expect(captured[0]!.url).toMatch(/\/api\/v1\/internal\/ports\/owner-provider-index-writes\/updateMany$/);
    expect(captured[0]!.headers['idempotency-key']).toMatch(/^provider-index:updateMany:/);
    expect(captured[1]!.headers['idempotency-key']).toBeTruthy();
    expect(captured[1]!.headers['idempotency-key']).not.toBe(captured[0]!.headers['idempotency-key']);
  });

  it('PROVIDER_INDEX_WRITES: an answer lost after the owner ran updateMany is retried with the SAME key and executed once', async () => {
    let attempts = 0; const keys: string[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      attempts++; keys.push((init?.headers as Record<string, string>)['idempotency-key']!);
      const res = await fetch(url, init);
      if (attempts === 1) throw new Error('answer lost on the way back'); // the owner stored the result; the caller never saw it
      return res;
    }) as typeof fetch;
    const w = remoteProviderIndexWrites(mk({}, { fetchImpl: f, retries: 1 }));
    const args = { where: { id: { in: ['p1'] } }, data: { nextSlotAt: null } };
    expect(await w.updateMany(args as never)).toEqual({ count: 3 });
    expect(attempts).toBe(2);
    expect(keys[0]).toBeTruthy(); expect(keys[1]).toBe(keys[0]); // retry reuses the key
    expect(providerUpdateMany).toHaveBeenCalledTimes(1); // the replay answered from the idempotency store
  });

  it('definitive errors map to the typed exceptions the callers already handle: 404 NotFound, 409 Conflict, unreachable 503', async () => {
    bookingEventFindUnique.mockRejectedValueOnce(Object.assign(new Error('record not found'), { code: 'P2025' }));
    const e404 = await remoteBookingEventReads(mk()).findUnique({ where: { id: 'missing' } } as never).catch((e) => e);
    expect(e404).toBeInstanceOf(NotFoundException);
    expect(e404.getResponse()).toMatchObject({ code: 'RECORD_NOT_FOUND' });

    providerUpdateMany.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    const e409 = await remoteProviderIndexWrites(mk()).updateMany({ where: { id: 'p1' }, data: {} } as never).catch((e) => e);
    expect(e409).toBeInstanceOf(ConflictException);
    expect(e409.getResponse()).toMatchObject({ code: 'UNIQUE_VIOLATION' });

    const e503 = await remoteProviderDirectoryReads(mk({ SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:1' })).count().catch((e) => e);
    expect(e503).toBeInstanceOf(ServiceUnavailableException);
    expect(e503.getResponse()).toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE', reason: 'PORT_NETWORK', port: 'owner-provider-directory-reads' });
  });

  it('exposes exactly the token operations: a write sent to a read port and a read sent to the write port are refused (404, nothing executed)', async () => {
    // client side: the transport refuses an op that is not in the port definition before anything is sent
    await expect(mk().call('owner-booking-event-reads', 'updateMany', { args: { where: {}, data: { startsAt: new Date() } } }, 'k-1')).rejects.toMatchObject({ status: 404, response: { code: 'PORT_UNKNOWN_OP' } });
    await expect(mk().call('owner-provider-index-writes', 'findMany', { args: {} })).rejects.toMatchObject({ status: 404, response: { code: 'PORT_UNKNOWN_OP' } });
    await expect(mk().call('owner-booking-event-reads', 'findUniqueOrThrow', { args: { where: { id: 'x' } } })).rejects.toMatchObject({ status: 404, response: { code: 'PORT_UNKNOWN_OP' } }); // ZoneReads-only op, not part of the token
    // server side: a correctly signed request naming a disallowed op is refused too, never dispatched to the binding
    const post = async (port: string, op: string, body: string) => {
      const path = `/api/v1/internal/ports/${port}/${op}`;
      const s = signPortRequest({ caller: 'marketplace', secret: SECRET, method: 'POST', path, body, idempotencyKey: 'k-raw', now: Date.now(), nonce: `nonce-${Math.random().toString(36).slice(2)}-${Date.now()}` });
      return fetch(`${baseUrl}${path}`, { method: 'POST', headers: { ...s.headers, 'content-type': 'application/json' }, body });
    };
    const wrongReadOp = await post('owner-booking-event-reads', 'updateMany', JSON.stringify({ args: { where: {}, data: { startsAt: new Date().toISOString() } } }));
    expect(wrongReadOp.status).toBe(404); expect(await wrongReadOp.json()).toEqual({ code: 'PORT_NOT_SERVED' });
    const wrongWriteOp = await post('owner-provider-index-writes', 'findMany', JSON.stringify({ args: {} }));
    expect(wrongWriteOp.status).toBe(404); expect(await wrongWriteOp.json()).toEqual({ code: 'PORT_NOT_SERVED' });
    expect(providerUpdateMany).not.toHaveBeenCalled(); expect(bookingEventFindMany).not.toHaveBeenCalled();
  });

  it('the three ports default to in process; a per-port flag or http mode for a non-owner is what makes them remote', () => {
    const base = { SEPARATION_PORT_SECRET: SECRET, SEPARATION_PEER_PROVIDER_URL: 'http://provider.test' };
    for (const p of PORTS) {
      expect(PORT_DEFS[p].callee).toBe('PROVIDER');
      expect(PORT_DEFS[p].name).toBe(p);
      expect(isPortRemote(p, {})).toBe(false); expect(isPortServed(p, {})).toBe(false);
    }
    expect(PORT_DEFS['owner-booking-event-reads'].ops['findMany']).toMatchObject({ mutating: false });
    expect(PORT_DEFS['owner-provider-index-writes'].ops['updateMany']).toMatchObject({ mutating: true });
    expect(isPortRemote('owner-booking-event-reads', { ...base, SEPARATION_PORT_OWNER_BOOKING_EVENT_READS_REMOTE: 'true' })).toBe(true);
    expect(isPortRemote('owner-booking-event-reads', { ...base, SEPARATION_PORT_OWNER_BOOKING_EVENT_READS_REMOTE: 'false' })).toBe(false);
    const http = { ...base, KIORLY_PORT_TRANSPORT: 'http' };
    for (const p of PORTS) expect(isPortRemote(p, { ...http, KIORLY_SERVICE_ROLE: 'marketplace' })).toBe(true); // PROVIDER-owned: remote for the marketplace service
    for (const p of PORTS) expect(isPortRemote(p, { ...http, KIORLY_SERVICE_ROLE: 'provider' })).toBe(false); // still local for its owner
  });
});

describe('DI switch: the local binding is the default, the signed HTTP client takes over per remote flag', () => {
  const transportCall = jest.fn();
  const fakeTransport = { call: transportCall } as unknown as HttpPortTransport;

  const delegate = (over: Record<string, jest.Mock> = {}) => ({
    findMany: jest.fn(async () => [{ id: 'local' }]), findFirst: jest.fn(async () => null), findUnique: jest.fn(async () => null), count: jest.fn(async () => 0), groupBy: jest.fn(async () => []), aggregate: jest.fn(async () => ({ _count: 0 })),
    updateMany: jest.fn(async () => ({ count: 0 })), ...over,
  });
  const freshPrisma = () => ({
    bookingEvent: delegate({ findMany: jest.fn(async () => [{ id: 'be-local' }]) }),
    provider: delegate({ findUnique: jest.fn(async () => ({ id: 'p-local' })), count: jest.fn(async () => 2), updateMany: jest.fn(async () => ({ count: 5 })) }),
  });
  type FakePrisma = ReturnType<typeof freshPrisma>;

  /** A caller module of the marketplace zone: it injects the three tokens, exactly as growth / passport / public-site services do. */
  @Injectable()
  class Consumer {
    constructor(
      @Inject(BOOKING_EVENT_READS) readonly events: BookingEventReads,
      @Inject(PROVIDER_DIRECTORY_READS) readonly directory: ProviderDirectoryReads,
      @Inject(PROVIDER_INDEX_WRITES) readonly index: ProviderIndexWritePort,
    ) {}
  }
  @Module({ providers: [Consumer], exports: [Consumer] })
  class ConsumerModule {}

  let localPrisma: FakePrisma;
  @Global()
  @Module({
    providers: [{ provide: PrismaService, useFactory: () => localPrisma }, ZoneReads, ...OWNER_READ_PROVIDERS, ...OWNER_READ_PROVIDERS_2],
    exports: [PrismaService, ZoneReads, ...OWNER_READ_TOKENS, ...OWNER_READ_TOKENS_2], // PrismaService: OwnerAccessOutbox (DS-5f durable outbox) injects it
  })
  class LocalOwnerModule {}
  @Global()
  @Module({ providers: [{ provide: HttpPortTransport, useValue: fakeTransport }], exports: [HttpPortTransport] })
  class FakeTransportModule {}

  const baseEnv = { SEPARATION_PORT_SECRET: SECRET, SEPARATION_PEER_PROVIDER_URL: 'http://provider.test', SEPARATION_PORT_CALLER: 'marketplace' };
  const build = async (env: Record<string, string | undefined>, prisma: FakePrisma) => {
    localPrisma = prisma;
    const ref = await Test.createTestingModule({ imports: [OwnerClientsModule.register(env), LocalOwnerModule, ConsumerModule] })
      .overrideModule(ServicePortsModule).useModule(FakeTransportModule)
      .compile();
    return { ref, consumer: ref.get(Consumer) };
  };
  beforeEach(() => jest.clearAllMocks());

  it('flags OFF: the injected tokens are the local readOnlyView / provider bindings and no HTTP transport is touched', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build(baseEnv, prisma);
    expect(await consumer.events.findMany({ where: { id: 'b1' } })).toEqual([{ id: 'be-local' }]);
    expect(prisma.bookingEvent.findMany).toHaveBeenCalledWith({ where: { id: 'b1' } });
    expect(await consumer.directory.findUnique({ where: { id: 'p1' } })).toEqual({ id: 'p-local' });
    expect(await consumer.directory.count()).toBe(2);
    expect(await consumer.index.updateMany({ where: { id: 'p1' }, data: { nextSlotAt: null } } as never)).toEqual({ count: 5 });
    expect(prisma.provider.updateMany).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { nextSlotAt: null } });
    expect(Object.keys(consumer.events).sort()).toEqual([...READ_OPS].sort());
    expect(transportCall).not.toHaveBeenCalled();
    await ref.close();
  });

  it('each token switches independently: BOOKING_EVENT_READS remote leaves the other two on their local bindings', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build({ ...baseEnv, SEPARATION_PORT_OWNER_BOOKING_EVENT_READS_REMOTE: 'true' }, prisma);
    transportCall.mockResolvedValueOnce(encodeWire([{ id: 'be-remote', startsAt: new Date('2026-12-21T09:00:00.000Z') }]));
    const rows = await consumer.events.findMany({ where: { id: 'b1' } });
    expect(rows).toEqual([{ id: 'be-remote', startsAt: new Date('2026-12-21T09:00:00.000Z') }]); // wire codec restores the Date
    expect(transportCall).toHaveBeenCalledWith(PORT_DEFS['owner-booking-event-reads'], 'findMany', { args: { where: { id: 'b1' } } }, undefined);
    expect(prisma.bookingEvent.findMany).not.toHaveBeenCalled();
    expect(await consumer.directory.count()).toBe(2);
    expect(prisma.provider.count).toHaveBeenCalled();
    expect(await consumer.index.updateMany({ where: { id: 'p1' }, data: { nextSlotAt: null } } as never)).toEqual({ count: 5 });
    expect(prisma.provider.updateMany).toHaveBeenCalled();
    await ref.close();
  });

  it('PROVIDER_DIRECTORY_READS remote: the remote read view decodes the answer and encodes args on the way out', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build({ ...baseEnv, SEPARATION_PORT_OWNER_PROVIDER_DIRECTORY_READS_REMOTE: 'true' }, prisma);
    transportCall.mockResolvedValueOnce(encodeWire({ id: 'p-remote', createdAt: new Date('2026-01-01T00:00:00.000Z') }));
    const row = await consumer.directory.findUnique({ where: { createdAt: { gte: new Date('2025-12-01T00:00:00.000Z') } } } as never);
    expect(row).toEqual({ id: 'p-remote', createdAt: new Date('2026-01-01T00:00:00.000Z') });
    const [def, op, input, key] = transportCall.mock.calls[0]!;
    expect(def.name).toBe('owner-provider-directory-reads'); expect(op).toBe('findUnique');
    expect(input).toEqual({ args: encodeWire({ where: { createdAt: { gte: new Date('2025-12-01T00:00:00.000Z') } } }) }); // Dates travel tagged; the owner decodes them (contract test above)
    expect(key).toBeUndefined(); // a read carries no idempotency key
    expect(prisma.provider.findUnique).not.toHaveBeenCalled();
    await ref.close();
  });

  it('PROVIDER_INDEX_WRITES remote: a signed updateMany with an idempotency key, and the local updateMany is not run', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build({ ...baseEnv, SEPARATION_PORT_OWNER_PROVIDER_INDEX_WRITES_REMOTE: 'true' }, prisma);
    transportCall.mockResolvedValueOnce(encodeWire({ count: 4 }));
    const args = { where: { id: { in: ['p1', 'p2'] } }, data: { nextSlotAt: null, updatedAt: new Date('2026-12-20T10:00:00.000Z') } };
    expect(await consumer.index.updateMany(args as never)).toEqual({ count: 4 });
    const [def, op, input, key] = transportCall.mock.calls[0]!;
    expect(def.name).toBe('owner-provider-index-writes'); expect(op).toBe('updateMany');
    expect(input).toEqual({ args: encodeWire(args) }); // the Date went over the wire tagged and was decoded by the owner in the contract test
    expect(key).toMatch(/^provider-index:updateMany:/);
    expect(prisma.provider.updateMany).not.toHaveBeenCalled();
    await ref.close();
  });
});
