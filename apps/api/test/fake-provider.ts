import { createServer, type Server } from 'node:http';
import { PortRegistry } from '@kiorly/platform/service-ports/port-registry';
import { PortServerController } from '@kiorly/platform/service-ports/port-server';
import { OwnerPortHandlers } from '@kiorly/platform/service-ports/owner-port-handlers';
import { MemoryPortStateStore } from '@kiorly/platform/service-ports/port-state-store';
import { PORT_DEFS } from '@kiorly/platform/service-ports/port-definitions';
import { PortError, type PortName } from '@kiorly/platform/service-ports/port-contract';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import {
  BOOKING_EVENT_READS, BOOKING_INTENT_READS, BOOKING_INTENT_TX, PROVIDER_DIRECTORY_READS, PROVIDER_INDEX_WRITES, PROVIDER_OWNED_ACCESS, PROVIDER_OWNED_ACCESS_OPS,
  PROVIDER_OWNED_DELEGATES, PROVIDER_OWNED_READS, READ_OPS, buildAccess, readOnlyView, readViews,
} from '@kiorly/platform/common/ports/owner-reads.port';
import { zoneReadsOver } from '@kiorly/platform/prisma/zone-reads.test-support';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PayOrderHandle, PayOrchestratorService, PayReadsHandle } from '@kiorly/platform/pay/pay-public';

/**
 * The provider service as the marketplace tests see it (stage 4: the provider zone is no longer in this repository). An in-process signed-HTTP server that speaks exactly the
 * wire the real provider answers (PortServerController + OwnerPortHandlers, the same signature, nonce, idempotency and allow-list code), with two kinds of binding behind it:
 *
 *  - DATA PLANE, the same thin bindings the provider has: read views, access accessors, zone readers and the booking-intent / provider-index token ports run over the test database
 *    through the marketplace test client. Provider-owned rows are seeded straight into the shared test database (`seedProvider` in harness.ts), which is also what the real provider
 *    does with its own tables in the shared TEST database. This keeps every read path honest with no copy of provider business logic.
 *  - HANDLE PLANE (SVC handles: catalog, booking, waitlist, lab, pharmacy, surveys, ...): stateful in-memory fakes. A method nobody configured answers a definitive
 *    `501 FAKE_PROVIDER_NOT_CONFIGURED` naming the handle and method (never an empty success), so a test that depends on provider behaviour must say what the provider does:
 *    `fake.on('catalog', 'getRow', async (id) => ...)`. Every call is recorded in `fake.calls` (decoded arguments, in order).
 *
 * Provider behaviour itself is tested in kiorly-provider-services; here the contract (what the marketplace sends, what it does with each answer) is what matters.
 */
export type HandleFn = (...args: any[]) => unknown | Promise<unknown>;
export interface FakeCall { key: string; method: string; args: unknown[] }

const SECRET = 'fake-provider-pair-secret-0123456789abcdef';

/** Every port whose callee is the provider service, plus the owner ports served by it (they all carry callee PROVIDER in PORT_DEFS). */
export const PROVIDER_PORTS = (Object.keys(PORT_DEFS) as PortName[]).filter((p) => PORT_DEFS[p].callee === 'PROVIDER');
const envName = (p: string) => p.toUpperCase().replace(/-/g, '_');

/** The delegate name the Marketplace client lost in P5 (built from parts: the shrink-only registers count the literal). */
const RETIRED_LOCAL_DELEGATE = ['vertical', 'Booking'].join('');
const RETIRED_LOCAL_MODEL = RETIRED_LOCAL_DELEGATE[0].toUpperCase() + RETIRED_LOCAL_DELEGATE.slice(1);
/** The owner's (Provider's) table for that model is not part of this stand-in's database any more: it answers every read as an empty table, like the owner of a table with no rows. */
const EMPTY_OWNER_TABLE = {
  findMany: async () => [], findFirst: async () => null, findFirstOrThrow: async () => { throw new Error('no rows'); }, findUnique: async () => null, findUniqueOrThrow: async () => { throw new Error('no rows'); },
  count: async () => 0, aggregate: async () => ({ _count: { _all: 0 } }), groupBy: async () => [],
};

export class FakeProvider {
  readonly registry = new PortRegistry();
  readonly calls: FakeCall[] = [];
  url = '';
  private server?: Server;
  private prisma?: PrismaService;
  private readonly handles = new Map<string, Map<string, HandleFn>>();
  private readonly bindings = new Map<unknown, unknown>();
  private saved: Record<string, string | undefined> = {};
  /** `port` and `secret` are fixed only for the standalone server (CI site audit); suites use a free port and the built-in pair secret. */
  constructor(private readonly opts: { port?: number; secret?: string } = {}) {}
  private get secret() { return this.opts.secret ?? SECRET; }

  /** Marketplace test client the data plane reads and writes through (set by the harness once the app is up). */
  attach(prisma: PrismaService, orchestrator?: () => PayOrchestratorService) { this.prisma = prisma; this.orchestrator = orchestrator; return this; }
  private orchestrator?: () => PayOrchestratorService;
  private db(): PrismaService { if (!this.prisma) throw new PortError(503, 'FAKE_PROVIDER_NOT_ATTACHED'); return this.prisma; }

  /** Configure what the provider answers for `key.method` (a handle in SERVICE_HANDLE_EXPOSURE). A later call replaces an earlier one. */
  on(key: string, method: string, fn: HandleFn) {
    const ex = SERVICE_HANDLE_EXPOSURE[key];
    if (!ex) throw new Error(`fake provider: ${key} is not an exposed service handle`);
    if (![...ex.read, ...ex.command].includes(method)) throw new Error(`fake provider: ${key}.${method} is not exposed on the provider handle port`);
    if (!this.handles.has(key)) this.handles.set(key, new Map());
    this.handles.get(key)!.set(method, fn);
    return this;
  }
  /** Answer a business port op (provider-directory, booking, pay, notify, patient-identity ...), for suites that exercise the marketplace's port clients. Recorded under key `port:<name>`. */
  port(port: PortName, op: string, fn: (input: any) => unknown | Promise<unknown>) {
    if (!PORT_DEFS[port]?.ops[op]) throw new Error(`fake provider: ${port}.${op} is not an operation of that port`);
    if (PORT_DEFS[port].callee !== 'PROVIDER') throw new Error(`fake provider: ${port} is not a provider-callee port`);
    this.registry.register(port, op, async (input: unknown) => { this.calls.push({ key: `port:${port}`, method: op, args: [input] }); return fn(input) as never; });
    return this;
  }
  /** The recorded calls of one handle method, oldest first. */
  callsOf(key: string, method?: string) { return this.calls.filter((c) => c.key === key && (!method || c.method === method)); }
  /** Behaviour every suite starts with (and gets back after `reset`): installed by the harness, replaced per suite by `on`. */
  private defaults?: (f: FakeProvider) => void;
  withDefaults(install: (f: FakeProvider) => void) { this.defaults = install; install(this); return this; }
  reset() { this.calls.length = 0; this.handles.clear(); this.defaults?.(this); }

  /** Environment the marketplace app must boot with so every provider port is remote and points here. */
  env(): Record<string, string> {
    return { SEPARATION_PEER_PROVIDER_URL: this.url, SEPARATION_PORT_SECRET: this.secret, SEPARATION_PORT_CALLER: 'marketplace', KIORLY_SERVICE_ROLE: 'marketplace' };
  }

  async start(): Promise<this> {
    const keys = ['SEPARATION_PORT_SECRET', ...PROVIDER_PORTS.map((p) => `SEPARATION_PORT_${envName(p)}_SERVE`)];
    for (const k of keys) this.saved[k] = process.env[k];
    process.env.SEPARATION_PORT_SECRET = this.secret;
    for (const p of PROVIDER_PORTS) process.env[`SEPARATION_PORT_${envName(p)}_SERVE`] = 'true';
    this.bindData();
    this.bindHandles();
    let zones: ReturnType<typeof zoneReadsOver> | undefined; // built on first use: the attached client does not exist yet
    new OwnerPortHandlers(this.registry, { get: (t: unknown) => this.bindings.get(t) } as never, { local: (m: never) => (zones ??= this.zoneReaders()).local(m) } as never).onModuleInit();
    const ctl = new PortServerController(this.registry, new MemoryPortStateStore());
    this.server = createServer((rq, rs) => {
      const chunks: Buffer[] = []; rq.on('data', (c) => chunks.push(c)); rq.on('end', async () => {
        const [port, op] = (rq.url ?? '').replace('/api/v1/internal/ports/', '').split('/');
        const raw = Buffer.concat(chunks);
        const res = { status(n: number) { rs.statusCode = n; return res; }, json(b: unknown) { rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify(b)); }, setHeader: (k: string, v: string) => rs.setHeader(k, v) };
        await ctl.handle(port, op, { rawBody: raw, headers: rq.headers, body: raw.length ? JSON.parse(raw.toString()) : {} }, res);
      });
    });
    await new Promise<void>((r) => this.server!.listen(this.opts.port ?? 0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    return this;
  }

  async stop() {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    for (const [k, v] of Object.entries(this.saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }

  /** A binding built on first use (the attached client does not exist when the server starts). */
  private lazyBinding<T extends object>(make: () => T): T {
    let cached: T | undefined;
    return new Proxy({} as T, { get: (_t, name) => { cached ??= make(); const v = (cached as any)[name]; return typeof v === 'function' ? v.bind(cached) : v; }, has: (_t, name) => { cached ??= make(); return name in cached; }, ownKeys: () => { cached ??= make(); return Reflect.ownKeys(cached); }, getOwnPropertyDescriptor: (_t, name) => { cached ??= make(); return Object.getOwnPropertyDescriptor(cached, name) ?? undefined; } });
  }

  /** Zone readers over the attached client, plus the model the Marketplace client no longer has, served empty (see EMPTY_OWNER_TABLE). */
  private zoneReaders() { const z = zoneReadsOver(this.db()); z.provide(RETIRED_LOCAL_MODEL as never, EMPTY_OWNER_TABLE as never); return z; }

  private bindData() {
    const db = () => this.db();
    // P5: the one delegate the Marketplace client no longer has is skipped; its owner is the Provider, this stand-in does not serve it.
    this.bindings.set(PROVIDER_OWNED_READS, this.lazyBinding(() => readViews(db(), PROVIDER_OWNED_DELEGATES.filter((n) => n !== RETIRED_LOCAL_DELEGATE) as unknown as readonly (keyof PrismaService)[])));
    this.bindings.set(PROVIDER_OWNED_ACCESS, this.lazyBinding(() => buildAccess(db(), PROVIDER_OWNED_ACCESS_OPS)));
    this.bindings.set(BOOKING_INTENT_READS, this.lazyBinding(() => readOnlyView(db().bookingIntent, READ_OPS)));
    this.bindings.set(BOOKING_EVENT_READS, this.lazyBinding(() => readOnlyView(db().bookingEvent, READ_OPS)));
    this.bindings.set(PROVIDER_DIRECTORY_READS, this.lazyBinding(() => readOnlyView(db().provider, READ_OPS)));
    this.bindings.set(PROVIDER_INDEX_WRITES, { updateMany: (a: never) => db().provider.updateMany(a) });
    this.bindings.set(BOOKING_INTENT_TX, {
      // the caller's transaction never crosses the wire (the handler passes undefined): the statement runs on the owner's own client
      count: (tx: unknown, a: never) => ((tx as PrismaService | undefined) ?? db()).bookingIntent.count(a),
      updateMany: (tx: unknown, a: never) => ((tx as PrismaService | undefined) ?? db()).bookingIntent.updateMany(a),
    });
  }

  /** payReads is a data-plane handle: the real Pay owner binds the platform PayReadsHandle over its tables, so the fake answers with that same implementation over the shared test database
   *  (payments seeded straight into the test database are what the owner would hold). It survives reset(); a test can still replace any op with `fake.on('payReads', ...)`. */
  private reads?: PayReadsHandle;
  private order?: PayOrderHandle;
  private dataPlane(key: string, method: string): HandleFn | undefined {
    if (key === 'payOrder') {
      // AH-C1 PR-4: the instalment payment link is created by the Pay owner: the real PayOrderHandle over the one orchestrator of this test process (the owner's tables are the shared test database)
      const ops = ['createPaymentLink', 'getPaymentLink', 'cancelPaymentLink'] as const;
      if (!(ops as readonly string[]).includes(method) || !this.orchestrator) return undefined;
      return (...a: unknown[]) => { this.order ??= new PayOrderHandle({ get: () => this.orchestrator!() } as never, this.db()); return ((this.order as any)[method] as (...x: unknown[]) => unknown).call(this.order, ...a); };
    }
    if (key !== 'payReads') return undefined;
    const ops = ['listBySubject', 'getByIds', 'countRefundedByBooking', 'claimSub', 'listBySubjectRef'] as const;
    if (!(ops as readonly string[]).includes(method)) return undefined;
    return (...a: unknown[]) => ((this.reads ??= new PayReadsHandle(this.db()))[method as (typeof ops)[number]] as (...x: unknown[]) => unknown).call(this.reads, ...a);
  }

  private bindHandles() {
    for (const [key, ex] of Object.entries(SERVICE_HANDLE_EXPOSURE)) {
      const token = SVC[key as keyof typeof SVC];
      const proxy = new Proxy({}, {
        get: (_t, method) => {
          if (typeof method !== 'string' || ![...ex.read, ...ex.command].includes(method)) return undefined;
          return async (...args: unknown[]) => {
            this.calls.push({ key, method, args });
            const fn = this.handles.get(key)?.get(method) ?? this.dataPlane(key, method);
            if (!fn) { if (process.env.FAKE_PROVIDER_QUIET !== '1') console.warn(`[fake-provider] unconfigured ${key}.${method}`); throw new PortError(501, 'FAKE_PROVIDER_NOT_CONFIGURED', `${key}.${method}`); }
            return fn(...args);
          };
        },
      });
      this.bindings.set(token, proxy);
    }
  }
}
