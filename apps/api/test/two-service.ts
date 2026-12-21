import { appendFileSync } from 'node:fs';
/**
 * Two-service mode of the integration harness (CI job `two-service`, jest project `two-service`).
 *
 * The marketplace runs in this jest process as the real marketplace service on a FIXED port (the provider calls it back), against the REAL provider service started by the job
 * (its own process, its own database on the shared Postgres, ports signed with the pair secret). No FakeProvider. Provider-owned tables are read and written through
 * `ctx.prisma` as before: the proxy below sends models that only the provider's schema owns to the provider database, everything else to the marketplace database.
 * Requests go through a gateway-style `http()`: paths in apps/api/boundaries/service-route-map.json providerRules reach the provider service, the rest the in-process marketplace.
 */
import * as net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { Client } from 'pg';
import { createPrismaClient } from '@kiorly/platform/prisma/client-factory';
import type { INestApplication } from '@nestjs/common';

export const twoServiceMode = (): boolean => process.env.TWO_SERVICE === '1';
export const MARKETPLACE_PORT = Number(process.env.TWO_SERVICE_MARKETPLACE_PORT ?? 4390);
export const providerUrl = (): string => process.env.TWO_SERVICE_PROVIDER_URL ?? 'http://127.0.0.1:4021';
export const providerDbUrl = (): string => process.env.TWO_SERVICE_PROVIDER_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5433/provider_two_service?schema=public';
export const PORT_SECRET = (): string => process.env.SEPARATION_PORT_SECRET ?? '';

/** The signing key the job's identity stub wrote (private JWK); the provider verifies against the stub's /jwks. */
export function loadKeyFile(): { jwk: Record<string, unknown> } {
  const f = process.env.TWO_SERVICE_KEY_FILE;
  if (!f) throw new Error('two-service: TWO_SERVICE_KEY_FILE is not set (the job starts apps/api/scripts/two-service-idp.mjs first)');
  return { jwk: JSON.parse(fs.readFileSync(f, 'utf8')) };
}

const modelsOf = (schema: string): string[] => [...fs.readFileSync(path.resolve(__dirname, `../prisma/split/${schema}/schema.prisma`), 'utf8').matchAll(/^model (\w+) /gm)].map((m) => m[1]);
/** Models that only the provider database owns (not in the marketplace or platform schema). */
export const providerExclusiveModels = (): Set<string> => {
  const others = new Set([...modelsOf('marketplace'), ...modelsOf('platform')]);
  return new Set(modelsOf('provider').filter((m) => !others.has(m)));
};
const lower = (m: string) => m.charAt(0).toLowerCase() + m.slice(1);

let providerClient: ReturnType<typeof createPrismaClient> | undefined;
export const providerPrisma = () => (providerClient ??= createPrismaClient(providerDbUrl()));

/** A model the provider database does not have (table missing: P2021) is a marketplace-only model: no second answer. */
async function inProvider<T>(fn: () => Promise<T>, none: T): Promise<T> {
  try { return await fn(); } catch (e) { if ((e as { code?: string }).code === 'P2021') return none; throw e; }
}
/** DEFECT-10 (scoped exception): the runtime has no platform database connection, so each service carries the platform tables in its own database. A FIXTURE write the test makes through `ctx.prisma` to a platform-schema model (patient profile, staff contact, product registration, identity mapping ...) is applied to both databases with the same ids; writes the services make themselves (HTTP-driven) are never mirrored. */
const PLATFORM_MODELS = new Set(modelsOf('platform').map((m) => m.charAt(0).toLowerCase() + m.slice(1)));
const MIRROR_WRITES = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);
const READ_FALLBACK = new Set(['findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow']);
const READ_MERGE = new Set(['findMany']);
/** A model both databases hold (payments, refunds, ledger, audit, shared records): the row lives in the database of the service that wrote it, so a read tries the marketplace first and then the provider; a list is the union; a count is the sum. Writes stay on the marketplace. */
function sharedDelegate(model: string, delegate: Record<string, unknown>): unknown {
  return new Proxy(delegate, {
    // a write (jest.spyOn, mockImplementation) lands on the REAL delegate, so the application's own PrismaService sees it
    set: (t, op, v) => Reflect.set(t, op, v, t),
    get: (t, op) => {
      const f = Reflect.get(t, op, t) as ((...a: unknown[]) => Promise<unknown>) | undefined;
      if (typeof op !== 'string' || typeof f !== 'function') return f;
      if ((f as { _isMockFunction?: boolean })._isMockFunction) return f; // an installed spy answers as itself
      const other = (): boolean => !!(providerPrisma() as any)[model];
      const softFn = (Reflect.get(t, op.replace('OrThrow', ''), t) as (...x: unknown[]) => Promise<unknown>).bind(t); // captured now: a spy installed later must not be re-entered by this wrapper
      if (READ_FALLBACK.has(op)) return async (...a: unknown[]) => {
        const soft = op.replace('OrThrow', '');
        const first = await softFn(...a);
        if (first != null) return first;
        const fb = other() ? await inProvider(() => (providerPrisma() as any)[model][soft](...a), null) : null;
        if (fb != null || !op.endsWith('OrThrow')) return fb;
        return f.apply(t, a); // raises the original not-found error
      };
      if (READ_MERGE.has(op)) return async (...a: unknown[]) => {
        const mine = (await f.apply(t, a)) as unknown[];
        const theirs = other() ? await inProvider<unknown[]>(() => (providerPrisma() as any)[model][op](...a), []) : [];
        return [...mine, ...theirs];
      };
      if (PLATFORM_MODELS.has(model) && MIRROR_WRITES.has(op)) return async (...a: unknown[]) => {
        const res = (await f.apply(t, a)) as Record<string, unknown> | null;
        const dest = (providerPrisma() as any)[model];
        if (!dest) return res;
        const arg = (a[0] ?? {}) as { where?: unknown; data?: unknown; create?: unknown; update?: unknown };
        const row = res && typeof res === 'object' && !('count' in res) ? res : null; // the written row with its generated id and defaults
        await inProvider(async () => {
          if (op === 'create' && row) return dest.create({ data: row });
          if (op === 'upsert' && row) return dest.upsert({ where: arg.where, create: row, update: arg.update });
          return dest[op](...a);
        }, null as never).catch(() => undefined); // a mirror failure never changes the marketplace answer (the row may legitimately exist only in one database)
        return res;
      };
      if (op === 'count') return async (...a: unknown[]) => {
        const mine = (await f.apply(t, a)) as number;
        return mine + (other() ? await inProvider<number>(() => (providerPrisma() as any)[model].count(...a), 0) : 0);
      };
      return f.bind(t);
    },
  });
}

/** The SQL text of a raw call ($executeRawUnsafe(sql, ...), or a tagged template: strings array first). */
const sqlOf = (a: unknown[]): string => (typeof a[0] === 'string' ? a[0] : Array.isArray(a[0]) ? (a[0] as string[]).join('?') : String((a[0] as { sql?: string } | undefined)?.sql ?? ''));
const RAW = new Set(['$executeRaw', '$executeRawUnsafe', '$queryRaw', '$queryRawUnsafe']);

/** `ctx.prisma` in two-service mode: provider-owned models go to the provider database; raw SQL goes to the database of the tables it names (DDL such as CREATE/DROP TRIGGER or FUNCTION goes to both, so a fault injected on a shared table such as AuditLog hits whichever service writes it). */
export function splitPrisma<T extends object>(marketplace: T): T {
  const exclusive = providerExclusiveModels();
  const routed = new Set([...exclusive].map(lower));
  return new Proxy(marketplace, {
    get: (target, prop) => {
      if (typeof prop === 'string' && routed.has(prop)) return (providerPrisma() as unknown as Record<string, unknown>)[prop];
      const v = Reflect.get(target, prop, target);
      if (typeof prop === 'string' && !prop.startsWith('$') && v && typeof v === 'object') return sharedDelegate(prop, v as Record<string, unknown>);
      if (typeof prop === 'string' && RAW.has(prop)) {
        return async (...a: unknown[]) => {
          const sql = sqlOf(a);
          const names = [...sql.matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
          const prov = providerPrisma() as unknown as Record<string, (...x: unknown[]) => Promise<unknown>>;
          if (/^\s*(CREATE|DROP|ALTER)\b/i.test(sql)) {
            const mine = await (v as (...x: unknown[]) => Promise<unknown>).apply(target, a);
            try { await prov[prop](...a); } catch { /* the object does not exist in the provider database (a table only the marketplace owns) */ }
            return mine;
          }
          if (names.some((n) => exclusive.has(n))) return prov[prop](...a);
          return (v as (...x: unknown[]) => Promise<unknown>).apply(target, a);
        };
      }
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

/** providerRules plus the `unresolved` entries: the gateway (Caddy) sends unresolved paths to the provider service, every method. */
const providerRules = (): RegExp[] => {
  const m = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../boundaries/service-route-map.json'), 'utf8')) as { providerRules: Array<{ regex: string }>; unresolved?: string[] };
  return [...m.providerRules.map((r) => new RegExp(r.regex)), ...(m.unresolved ?? []).map((u) => new RegExp(`^/api/v1/${u.replace(/:[A-Za-z]*/g, '[^/]+')}$`))];
};
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;

/** SHARED mutating routes the provider keeps its OWN copy of (flags and the patient profile, consents and dependants): the gateway sends the request to the marketplace, and the test harness repeats it on the provider (same token, shared identity stub) so both copies agree. */
const DUAL_WRITE = /^\/api\/v1\/(admin\/flags\/|me\/(profile|consents|dependants))/;

type Chain = Record<string, (...a: unknown[]) => unknown> & PromiseLike<unknown>;
/** A supertest request that runs on the marketplace (its response is the answer) and then, for DUAL_WRITE paths, again on the provider (failures there are ignored: a route the provider lacks answers 404). */
function dualRequest(local: ReturnType<typeof request>, remote: ReturnType<typeof request>, method: string, p: string, rest: unknown[]) {
  const calls: Array<[string, unknown[]]> = [];
  const apply = (req: any, withExpect: boolean) => { for (const [m, a] of calls) if (withExpect || m !== 'expect') req = req[m](...a); return req; };
  const open = (base: any) => base[method](p, ...rest);
  const proxy: any = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'then') return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => (async () => {
        const primary = await apply(open(local), true);
        try { await apply(open(remote), false); } catch { /* the provider has no such route or refused: the marketplace answer stands */ }
        return primary;
      })().then(res, rej);
      return (...a: unknown[]) => { calls.push([String(prop), a]); return proxy; };
    },
  });
  return proxy as Chain;
}


/** Applies the recorded `.expect(...)` calls (status, header, function) to a finished response; throws a supertest-style message. */
function checkExpectations(calls: Array<[string, unknown[]]>, res: any) {
  for (const [m, a] of calls) {
    if (m !== 'expect') continue;
    const [x, y] = a as [unknown, unknown];
    if (typeof x === 'number') { if (res.status !== x) throw new Error(`expected ${x} "${require('node:http').STATUS_CODES[x]}", got ${res.status} "${require('node:http').STATUS_CODES[res.status]}"`); }
    else if (typeof x === 'function') { const e = (x as (r: unknown) => unknown)(res); if (e instanceof Error) throw e; }
    else if (typeof x === 'string' && y !== undefined) { const h = String(res.headers[x.toLowerCase()] ?? ''); if (y instanceof RegExp ? !y.test(h) : h !== String(y)) throw new Error(`expected "${x}" header to match ${String(y)}, got "${h}"`); }
  }
  return res;
}

/** A Clinic webhook delivery: both services receive it and each applies the event types it owns; the answer is the marketplace's unless it IGNORED the type and the provider did not. */
function webhookRequest(local: ReturnType<typeof request>, remote: ReturnType<typeof request>, method: string, p: string, rest: unknown[]) {
  const calls: Array<[string, unknown[]]> = [];
  const run = (base: any) => { let req = base[method](p, ...rest); for (const [m, a] of calls) if (m !== 'expect') req = req[m](...a); return req; };
  const proxy: any = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'then') return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => (async () => {
        const theirs = await run(remote).then((r: unknown) => r, () => undefined);
        const mine = await run(local);
        const ignored = (r: any) => !r || r.body?.status === 'IGNORED' || (r.status === 404 && /\/webhooks\/(pharmacy|lab)\b/.test(p)); // a partner (Lab / Pharmacy) endpoint is one URL with consumers in both services
        return checkExpectations(calls, ignored(mine) && theirs && !ignored(theirs) ? theirs : mine);
      })().then(res, rej);
      return (...a: unknown[]) => { calls.push([String(prop), a]); return proxy; };
    },
  });
  return proxy as Chain;
}


/** Every use of the route fallback is recorded (method, path, which service answered) in TWO_SERVICE_FALLBACK_LOG: before merge each recorded path must be a service-route-map.json entry, then the fallback is removed. */
const shape = (res: any): string => { try { const b = res?.body; const code = b && typeof b === 'object' ? (b.code ?? b.error?.code ?? b.error ?? b.message) : undefined; return String(code ?? (res?.text ?? '').slice(0, 70)).slice(0, 90); } catch { return '?'; } };
/** The framework's generic route miss: `NOT_FOUND` / `Cannot GET ...`, not an application code. */
const routeMiss = (res: any): boolean => { const b = res?.body; const code = b && typeof b === 'object' ? (b.code ?? b.error?.code ?? b.error) : undefined; const msg = String((b && typeof b === 'object' ? b.message : '') ?? '') + String(res?.text ?? ''); return code === undefined || code === 'NOT_FOUND' || code === 'Not Found' || /Cannot (GET|POST|PUT|PATCH|DELETE) /.test(msg); };
function recordFallback(method: string, path: string, answeredBy: string, via: string, bodies?: { first?: string; second?: string }): void {
  const file = process.env.TWO_SERVICE_FALLBACK_LOG;
  if (!file) return;
  try { appendFileSync(file, `${JSON.stringify({ method: method.toUpperCase(), path: path.split('?')[0], answeredBy, via, ...bodies })}\n`); } catch { /* the log is evidence, never a test input */ }
}

/** Pay routes (`/api/v1/pay/**`): a payment lives in the service that created it (both embed the pay module with their own copy), so the request goes to the provider first and, when that answers 404, to the marketplace. Expectations are evaluated on the final response. */
const PAY_FALLBACK = /^\/api\/v1\/(pay|admin\/payments)(\/|$)/;
function fallbackRequest(local: ReturnType<typeof request>, remote: ReturnType<typeof request>, method: string, p: string, rest: unknown[], names: { first: string; second: string; via: string; alwaysRecord?: boolean }) {
  const calls: Array<[string, unknown[]]> = [];
  const run = (base: any) => { let req = base[method](p, ...rest); for (const [m, a] of calls) if (m !== 'expect') req = req[m](...a); return req; };
  const check = (res: any) => checkExpectations(calls, res);
  const proxy: any = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'then') return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => (async () => {
        const first = await run(remote);
        let r = first;
        // a 404 that carries the application's own error code (RECORD_NOT_FOUND ...) is a real answer of a service that serves the route; only the framework's generic route miss (or any 404 on the pay routes, where the payment may live in the other service) is retried
        if (first.status === 404 && (names.via !== '404-retry' || routeMiss(first))) { const second = await run(local); r = second.status === 404 ? first : second; recordFallback(method, p, second.status === 404 ? 'none (404 on both)' : names.second, names.via, { first: shape(first), second: shape(second) }); } // both 404: the first service's own answer stands
        else if (names.alwaysRecord) recordFallback(method, p, names.first, names.via);
        return check(r);
      })().then(res, rej);
      return (...a: unknown[]) => { calls.push([String(prop), a]); return proxy; };
    },
  });
  return proxy as Chain;
}

/** Gateway: provider-served paths (and the unresolved ones) go to the provider service, everything else to the in-process marketplace; DUAL_WRITE mutations go to both. */
export function gatewayHttp(app: INestApplication): () => ReturnType<typeof request> {
  const rules = providerRules();
  const toProvider = (p: string) => p.startsWith('/v1/') || /^\/api\/v1\/webhooks\/(pharmacy|lab)(\/|$)/.test(p.split('?')[0]) || rules.some((re) => re.test(p.split('?')[0])); // /v1/* is the widget / embed host (provider)
  const mk = () => {
    const local = request(app.getHttpServer());
    const remote = request(providerUrl());
    return new Proxy(local, {
      get: (t, prop) => {
        if (typeof prop !== 'string' || !(METHODS as readonly string[]).includes(prop)) return Reflect.get(t, prop);
        return (p: string, ...rest: unknown[]) => {
          if (prop === 'post' && /^\/api\/v1\/webhooks\/(pharmacy|lab)(\/|$)/.test(p.split('?')[0])) return webhookRequest(local, remote, prop, p, rest); // partner webhooks: both services get the delivery, each applies the events it owns
          if (toProvider(p)) return (remote as any)[prop](p, ...rest);
          if (prop === 'post' && p.split('?')[0] === '/api/v1/webhooks/kiorly') return webhookRequest(local, remote, prop, p, rest);
          if (PAY_FALLBACK.test(p.split('?')[0])) return fallbackRequest(local, remote, prop, p, rest, { first: 'provider', second: 'marketplace', via: 'pay-provider-first', alwaysRecord: true }); // provider first, then the marketplace
          if (prop !== 'get' && prop !== 'head' && prop !== 'options' && DUAL_WRITE.test(p.split('?')[0])) return dualRequest(local, remote, prop, p, rest);
          // any other route: the marketplace first; a 404 means the route belongs to the other service (the provider serves routes the route map does not list), so it is tried there
          return fallbackRequest(remote, local, prop, p, rest, { first: 'marketplace', second: 'provider', via: '404-retry' });
        };
      },
    });
  };
  return mk as never;
}

/** Empties the provider database between tests (everything but the migration table and the flag catalogue the provider synced at boot: its market list is read from those definitions). Fixtures come from the suites. */
export async function resetProviderDb(): Promise<void> {
  const cl = new Client({ connectionString: providerDbUrl().replace(/\?schema=.*$/, '') });
  await cl.connect();
  try {
    const tables = (await cl.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('_prisma_migrations', 'FlagDefinition')`)).rows.map((r) => `"${r.tablename}"`);
    if (tables.length) await cl.query(`TRUNCATE ${tables.join(',')} RESTART IDENTITY CASCADE`);
    // same as the provider's scripts/two-service-reset.mjs: the control-plane version counter must exist after a truncate
    await cl.query('INSERT INTO "ControlState" ("id", "version") VALUES (1, 1) ON CONFLICT ("id") DO NOTHING');
  } finally { await cl.end(); }
}

/** A TCP proxy between the marketplace and the real provider process, for the failure-matrix suites: `stop()` closes the listener (the marketplace gets connection refused, exactly as with a provider that is down), `start()` brings it back on the SAME port; `connections` counts what reached the provider. The provider process itself is never touched. */
export interface ProviderFault { url: string; stop(): Promise<void>; start(): Promise<void>; readonly connections: number }
export async function startProviderFault(): Promise<ProviderFault> {
  const target = new URL(providerUrl());
  const sockets = new Set<net.Socket>(); let count = 0;
  const mk = () => net.createServer((c) => {
    count++; sockets.add(c);
    const up = net.connect(Number(target.port), target.hostname);
    sockets.add(up); c.pipe(up); up.pipe(c);
    const end = () => { c.destroy(); up.destroy(); sockets.delete(c); sockets.delete(up); };
    c.on('error', end); up.on('error', end); c.on('close', end); up.on('close', end);
  });
  let srv = mk();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as net.AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    get connections() { return count; },
    stop: () => new Promise<void>((r) => { for (const x of sockets) x.destroy(); srv.close(() => r()); }),
    start: () => new Promise<void>((r) => { srv = mk(); srv.listen(port, '127.0.0.1', () => r()); }),
  };
}

/** Env the marketplace needs to reach the real provider (signed ports, remote by construction). */
export const twoServiceEnv = (peerUrl: string = providerUrl()): Record<string, string> => ({
  SEPARATION_PEER_PROVIDER_URL: peerUrl, SEPARATION_PORT_CALLER: 'marketplace', KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PORT_SECRET: PORT_SECRET(),
  // the marketplace answers the provider's calls to the marketplace-owned handles (the provider process has them REMOTE); the provider ports are REMOTE here (providerRemoteEnv)
  SEPARATION_PORT_OWNER_READ_MARKETPLACE_SERVE: 'true', SEPARATION_PORT_OWNER_WRITE_MARKETPLACE_SERVE: 'true', SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_SERVE: 'true',
});

/** Fixed ports of the fakes the provider process calls (its environment is fixed when it is spawned): Clinic 4391, pharmacy partner 4392, lab partner 4393. 0 = random (single-service mode). */
export const fakePort = (name: 'kiorly' | 'pharmacy' | 'lab'): number => (twoServiceMode() ? { kiorly: 4391, pharmacy: 4392, lab: 4393 }[name] + Number(process.env.TWO_SERVICE_PORT_OFFSET ?? 0) : 0); // TWO_SERVICE_PORT_OFFSET = 10 x shard index when several shards share one machine (each CI shard has its own runner)

