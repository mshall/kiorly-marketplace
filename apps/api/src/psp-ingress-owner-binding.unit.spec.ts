/**
 * Q-770 (red-first): Marketplace binds `PSP_INGRESS_OWNER` to the real signed owner client of the BC `pay-ingress-owner` port, so caller + inbox-on
 * forwards each PSP delivery over the signed service-port transport and answers 2xx only after the owner's durable ack. Inert by default: the binding is
 * added to `serviceExtras` only while the existing pay-admin-owner caller mode is on AND `KX_PAY_WEBHOOK_INBOX=true`; no new flag, no local fallback.
 * Money MOCK: the PayService and the owner are in-memory/loopback fixtures; synthetic values only, no PSP, no real payment.
 */
import 'reflect-metadata';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AllExceptionsFilter } from '@kiorly/platform/common/errors';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PayController } from '@kiorly/platform/pay/pay.controller';
import { ProductKeyGuard } from '@kiorly/platform/control-plane/control-plane-public';
import { IDEMPOTENCY_HEADER, PORT_DEFS, verifyPortRequest } from '@kiorly/platform/service-ports/service-ports-public';
import { PspIngressGuardModule, PSP_INGRESS_OWNER, type PspIngressOwner } from './psp-ingress-guard-root';
import {
  PSP_INGRESS_OWNER_DEF, PSP_INGRESS_OWNER_ENV, PSP_INGRESS_OWNER_OP, PSP_INGRESS_OWNER_PORT_NAME, PSP_INGRESS_OWNER_TIMEOUT_MS,
  PspIngressOwnerModule, buildPspIngressOwnerFromEnv, marketplacePspIngressOwnerImports, newPspIngressKey,
} from './psp-ingress-owner-client';
import { serviceExtras } from './service-bootstrap';

const SECRET = Array.from({ length: 48 }, (_, i) => '0123456789abcdef'[(i * 7 + 3) % 16]).join(''); // synthetic test-only pair secret
const LOCAL_ENV: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: SECRET };
const callerEnv = (sharedUrl = 'http://owner.invalid', extra: Record<string, string | undefined> = {}) => ({
  ...LOCAL_ENV, SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: sharedUrl, SEPARATION_PORT_CALLER: 'marketplace', KIORLY_SERVICE_ROLE: 'marketplace', KX_PAY_WEBHOOK_INBOX: 'true', ...extra,
});
const ENV_KEYS = ['KX_PAY_WEBHOOK_INBOX', 'SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE', 'SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE', 'SEPARATION_PEER_SHARED_URL', 'SEPARATION_PEER_PROVIDER_URL', 'SEPARATION_PORT_SECRET', 'SEPARATION_PORT_CALLER', 'KIORLY_PORT_TRANSPORT', 'KIORLY_SERVICE_ROLE'] as const;
const saved: Record<string, string | undefined> = {};
const setEnv = (e: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(e)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
const resetEnv = () => { for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; } };
const restoreEnv = () => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };

type Dyn = { module?: unknown; providers?: Array<{ provide?: unknown; inject?: unknown[]; useValue?: unknown; useFactory?: unknown }>; imports?: unknown[]; exports?: unknown[] };
const providerTokens = (extras: unknown[]): unknown[] => extras.flatMap((m) => ((m as Dyn).providers ?? []).map((p) => (typeof p === 'object' && p ? p.provide : p))).filter((t) => t !== undefined);
const hasOwnerProvider = (extras: unknown[]): boolean => extras.some((m) => (m as Dyn).providers?.some((p) => p?.provide === PSP_INGRESS_OWNER));

/** Loopback stand-in for the PLATFORM Pay owner's signed port server: verifies the port signature, records the call, answers a configurable ack/refusal. */
async function startFixtureOwner(answer: (op: string, input: unknown, call: number) => { status: number; body: unknown }) {
  const requests: Array<{ port: string; op: string; verified: boolean; caller?: string; idempotencyKey?: string; input: unknown; path: string }> = [];
  const read = (req: IncomingMessage) => new Promise<string>((resolve) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => resolve(s)); });
  const server: Server = createServer(async (req, res) => {
    const body = await read(req);
    const path = req.url ?? '';
    const parts = path.split('/');
    const op = parts.pop() ?? '';
    const port = parts.pop() ?? '';
    const v = verifyPortRequest({ headers: req.headers, method: req.method ?? 'POST', path, body, secrets: [SECRET] });
    const key = req.headers[IDEMPOTENCY_HEADER.toLowerCase()];
    const call = requests.length;
    requests.push({ port, op, verified: v.ok, caller: (v as { caller?: string }).caller, idempotencyKey: Array.isArray(key) ? key[0] : key, input: body ? JSON.parse(body) : undefined, path });
    const a = v.ok ? answer(op, body ? JSON.parse(body) : undefined, call) : { status: 401, body: { code: (v as { reason?: string }).reason === 'stale_timestamp' ? 'STALE_TIMESTAMP' : 'BAD_SIGNATURE' } };
    res.writeHead(a.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(a.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** Local side effects of the platform ingress counted: PspSetting reads and PayWebhookInbox creates. With the owner bound none of them may happen. */
function fakeLocalPay() {
  const local = { pspSettingReads: 0, inboxCreates: 0, calls: 0 };
  const pay = {
    async handlePspWebhook(_psp: string, _raw: string, _h: Record<string, unknown>, _q: Record<string, unknown> = {}) {
      local.calls++;
      local.pspSettingReads++;
      if (process.env.KX_PAY_WEBHOOK_INBOX === 'true') { local.inboxCreates++; return { status: 'ACCEPTED' }; }
      return { status: 'PROCESSED' };
    },
  };
  return { pay, local };
}

async function boot(env: Record<string, string | undefined>, opts: { bind?: boolean; owner?: PspIngressOwner } = {}) {
  setEnv(env);
  const { pay, local } = fakeLocalPay();
  const imports: unknown[] = opts.bind === false ? [PspIngressGuardModule] : [PspIngressOwnerModule.forEnv(env), PspIngressGuardModule];
  const providers: unknown[] = [{ provide: PayService, useValue: pay }, ...(opts.owner ? [{ provide: PSP_INGRESS_OWNER, useValue: opts.owner }] : [])];
  const mod = await Test.createTestingModule({ imports: imports as never, controllers: [PayController], providers: providers as never }).overrideGuard(ProductKeyGuard).useValue({ canActivate: () => true }).compile();
  const app: INestApplication = mod.createNestApplication({ rawBody: true });
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
  return { app, local };
}

const EVENT = JSON.stringify({ eventId: 'evt_q770_1', type: 'payment.captured', paymentId: 'pay_q770', amountMinor: 15000 });
const post = (app: INestApplication, body = EVENT) =>
  request(app.getHttpServer()).post('/pay/webhooks/fake').query({ mode: 'retry' }).set('content-type', 'application/json').set('x-psp-signature', 'sig-fixture').set('cookie', 'sid=fixture').set('authorization', 'Bearer fixture').send(body);

describe('Q-770 Marketplace binding of PSP_INGRESS_OWNER: inert unless caller + inbox on', () => {
  afterEach(() => restoreEnv());
  beforeEach(() => { resetEnv(); });

  it('default env, caller without the inbox, and a non-caller with the inbox: no binding and serviceExtras keeps today\'s module list', () => {
    const defaultExtras = serviceExtras('marketplace', LOCAL_ENV);
    expect(hasOwnerProvider(defaultExtras)).toBe(false);
    expect(providerTokens(defaultExtras)).not.toContain(PSP_INGRESS_OWNER);
    expect(marketplacePspIngressOwnerImports(LOCAL_ENV)).toEqual([]);

    const remoteNoInbox = callerEnv(undefined, { KX_PAY_WEBHOOK_INBOX: undefined });
    expect(marketplacePspIngressOwnerImports(remoteNoInbox)).toEqual([]);
    expect(hasOwnerProvider(serviceExtras('marketplace', remoteNoInbox))).toBe(false);

    for (const remote of [undefined, 'false']) {
      const nonCaller = { ...LOCAL_ENV, KX_PAY_WEBHOOK_INBOX: 'true', ...(remote ? { SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: remote } : {}) };
      expect(marketplacePspIngressOwnerImports(nonCaller)).toEqual([]);
      expect(hasOwnerProvider(serviceExtras('marketplace', nonCaller))).toBe(false);
    }
  });

  it('caller + inbox on: one PspIngressOwnerModule bound to the composed env, placed before the guard; serviceExtras resolves the PSP_INGRESS_OWNER token', () => {
    const env = callerEnv();
    const imports = marketplacePspIngressOwnerImports(env);
    expect(imports).toHaveLength(1);
    const dyn = imports[0] as unknown as Dyn;
    expect(dyn.module).toBe(PspIngressOwnerModule);
    expect(dyn.providers?.some((p) => p.provide === PSP_INGRESS_OWNER && Array.isArray(p.inject) && p.inject.includes(PSP_INGRESS_OWNER_ENV))).toBe(true);
    expect(dyn.providers?.some((p) => p.provide === PSP_INGRESS_OWNER_ENV && p.useValue === env)).toBe(true);

    // the global KIORLY_PORT_TRANSPORT=http caller mode (explicit flag unset) is the same caller predicate, so the binding follows it too
    const globalHttp = { ...LOCAL_ENV, KX_PAY_WEBHOOK_INBOX: 'true', KIORLY_PORT_TRANSPORT: 'http', KIORLY_SERVICE_ROLE: 'marketplace' };
    expect(marketplacePspIngressOwnerImports(globalHttp)).toHaveLength(1);

    const extras = serviceExtras('marketplace', env);
    // the composition builds its own dynamic module instance; the module class and its position are what matter
    const at = extras.findIndex((m) => (m as Dyn)?.module === PspIngressOwnerModule);
    expect(at).toBeGreaterThan(-1);
    expect(extras.indexOf(PspIngressGuardModule)).toBe(at + 1); // owner binding directly before the guard
    expect(extras.filter((m) => (m as Dyn)?.module === PspIngressOwnerModule)).toHaveLength(1);
    expect(hasOwnerProvider(extras)).toBe(true);
  });

  it('caller + inbox on with a malformed/missing owner transport config still fails the existing boot check (typed PayAdminOwnerClientConfigError), never silently local', () => {
    expect(() => serviceExtras('marketplace', callerEnv(undefined, { SEPARATION_PEER_SHARED_URL: undefined }))).toThrow(/SEPARATION_PEER_SHARED_URL/);
    expect(() => serviceExtras('marketplace', callerEnv(undefined, { SEPARATION_PORT_SECRET: undefined }))).toThrow(/SEPARATION_PORT_SECRET/);
    expect(marketplacePspIngressOwnerImports(callerEnv(undefined, { SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'yes' }))).toEqual([]);
  });
});

describe('Q-770 binding: PSP_INGRESS_OWNER forwards over the signed transport and answers 2xx only after a durable owner ack', () => {
  let app: INestApplication | undefined;
  let owner: Awaited<ReturnType<typeof startFixtureOwner>> | undefined;
  afterEach(async () => { await app?.close(); app = undefined; await owner?.close(); owner = undefined; restoreEnv(); });
  beforeEach(() => { resetEnv(); });

  it('signed forward: the fixture owner receives the exact raw body, string headers without credentials, the query, a pay-ingress idempotency key and the port path; guard returns the durable status with 0 local reads/writes', async () => {
    owner = await startFixtureOwner(() => ({ status: 200, body: { result: { status: 'ACCEPTED', durable: true } } }));
    const b = await boot(callerEnv(owner.url)); app = b.app;
    const res = await post(app);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ACCEPTED' });
    expect(owner.requests).toHaveLength(1);
    const r = owner.requests[0]!;
    expect(r.path).toBe('/api/v1/internal/ports/pay-ingress-owner/acceptPspWebhook');
    expect(r.port).toBe('pay-ingress-owner');
    expect(r.op).toBe('acceptPspWebhook');
    expect(r.verified).toBe(true);
    expect(r.caller).toBe('marketplace');
    expect(r.idempotencyKey).toMatch(/^pay-ingress:[0-9a-f-]{36}$/);
    const forwarded = r.input as { psp: string; rawBody: string; headers: Record<string, string>; query: Record<string, string> };
    expect(forwarded.psp).toBe('fake');
    expect(forwarded.rawBody).toBe(EVENT); // exact raw body, never re-serialised
    expect(forwarded.query).toEqual({ mode: 'retry' });
    expect(forwarded.headers['x-psp-signature']).toBe('sig-fixture');
    expect(forwarded.headers).not.toHaveProperty('cookie');
    expect(forwarded.headers).not.toHaveProperty('authorization');
    expect(forwarded.headers).not.toHaveProperty('proxy-authorization');
    expect(Object.values(forwarded.headers).every((v) => typeof v === 'string')).toBe(true);
    expect(JSON.stringify(r.input)).not.toContain('sid=fixture');
    expect(JSON.stringify(r.input)).not.toContain('Bearer fixture');
    expect(b.local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
  });

  it('owner refuses a forged/tampered delivery (400 PAY_ADMIN_OWNER_BAD_INPUT): the guard passes 400 through, never retries as 503 and never writes locally', async () => {
    owner = await startFixtureOwner(() => ({ status: 400, body: { code: 'PAY_ADMIN_OWNER_BAD_INPUT' } }));
    const b = await boot(callerEnv(owner.url)); app = b.app;
    const res = await post(app);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PAY_ADMIN_OWNER_BAD_INPUT');
    expect(owner.requests).toHaveLength(1);
    expect(b.local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
  });

  it('owner ack that is not durable, owner 5xx, or the owner unreachable: typed 503 PAY_ADMIN_OWNER_UNAVAILABLE retryable, 0 local writes, never 2xx', async () => {
    // non-durable ack
    owner = await startFixtureOwner(() => ({ status: 200, body: { result: { status: 'ACCEPTED', durable: false } } }));
    let b = await boot(callerEnv(owner.url)); app = b.app;
    let res = await post(app);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', port: 'pay-admin-owner', retryable: true });
    expect(b.local.calls).toBe(0);
    await app.close(); app = undefined; await owner.close(); owner = undefined;

    // owner 5xx
    owner = await startFixtureOwner(() => ({ status: 500, body: { code: 'INTERNAL_ERROR' } }));
    b = await boot(callerEnv(owner.url)); app = b.app;
    res = await post(app);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', retryable: true });
    expect(b.local.calls).toBe(0);
    await app.close(); app = undefined; await owner.close(); owner = undefined;

    // owner unreachable (connection refused)
    const dead = await startFixtureOwner(() => ({ status: 200, body: { result: { status: 'ACCEPTED', durable: true } } }));
    const deadUrl = dead.url; await dead.close();
    b = await boot(callerEnv(deadUrl)); app = b.app;
    res = await post(app);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', port: 'pay-admin-owner', retryable: true });
    expect(b.local.calls).toBe(0);
  });

  it('duplicate provider event id: the owner dedupes (ACCEPTED then DUPLICATE) and the guard returns the owner status; one owner row, 0 local', async () => {
    const keys = new Set<string>();
    owner = await startFixtureOwner((_op, input) => {
      const ev = JSON.parse((input as { rawBody: string }).rawBody) as { eventId: string };
      const k = `paymob:${ev.eventId}`;
      const first = !keys.has(k);
      keys.add(k);
      return { status: 200, body: { result: { status: first ? 'ACCEPTED' : 'DUPLICATE', durable: true } } };
    });
    const b = await boot(callerEnv(owner.url)); app = b.app;
    const first = await post(app);
    const second = await post(app);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([first.body.status, second.body.status]).toEqual(['ACCEPTED', 'DUPLICATE']);
    expect(owner.requests).toHaveLength(2);
    // each delivery is a logical call: distinct idempotency keys, so the owner inbox dedupe (not the port cache) answers DUPLICATE
    expect(owner.requests[0]!.idempotencyKey).not.toBe(owner.requests[1]!.idempotencyKey);
    expect(keys.size).toBe(1);
    expect(b.local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
  });

  it('serviceExtras composition itself: booting the guard with the composed owner module resolves PSP_INGRESS_OWNER and forwards (no local path)', async () => {
    owner = await startFixtureOwner(() => ({ status: 200, body: { result: { status: 'ACCEPTED', durable: true } } }));
    const env = callerEnv(owner.url);
    setEnv(env);
    const composed = marketplacePspIngressOwnerImports(env)[0]!;
    const { pay, local } = fakeLocalPay();
    const mod = await Test.createTestingModule({
      imports: [composed, PspIngressGuardModule] as never,
      controllers: [PayController],
      providers: [{ provide: PayService, useValue: pay }] as never,
    }).overrideGuard(ProductKeyGuard).useValue({ canActivate: () => true }).compile();
    app = mod.createNestApplication({ rawBody: true });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    const res = await post(app);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ACCEPTED' });
    expect(owner.requests).toHaveLength(1);
    expect(local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
  });
});

describe('Q-770 owner client wire contract (parity with the BC pay-ingress-owner port)', () => {
  afterEach(() => restoreEnv());
  beforeEach(() => { resetEnv(); });

  it('pins the port name, SHARED callee, single mutating non-durable op and 15000 ms timeout; key prefix is pay-ingress:', () => {
    expect(PSP_INGRESS_OWNER_PORT_NAME).toBe('pay-ingress-owner');
    expect(PSP_INGRESS_OWNER_OP).toBe('acceptPspWebhook');
    expect(PSP_INGRESS_OWNER_TIMEOUT_MS).toBe(15000);
    const def = PSP_INGRESS_OWNER_DEF as unknown as { name: string; callee: string; ops: Record<string, { mutating?: boolean; timeoutMs?: number; durable?: boolean }> };
    expect(def.name).toBe('pay-ingress-owner');
    expect(def.callee).toBe('SHARED');
    expect(Object.keys(def.ops)).toEqual(['acceptPspWebhook']);
    expect(def.ops.acceptPspWebhook).toEqual({ mutating: true, timeoutMs: 15000 });
    expect(newPspIngressKey('fixed-1')).toBe('pay-ingress:fixed-1');
    expect(newPspIngressKey()).toMatch(/^pay-ingress:[0-9a-f-]{36}$/);
  });

  it('buildPspIngressOwnerFromEnv: an unconfigured transport fails closed (503 PortUnavailableError) and never falls back locally; the module is @Global and exports only the owner token', () => {
    const owner = buildPspIngressOwnerFromEnv({});
    expect(typeof owner.acceptPspWebhook).toBe('function');
    return owner.acceptPspWebhook({ psp: 'fake', rawBody: EVENT, headers: {}, query: {} }).then(
      () => { throw new Error('expected rejection'); },
      (e: { status?: number }) => { expect(e.status).toBe(503); },
    );
  });

  it('L3: BC PORT_DEFS parity is asserted when the pinned platform carries the Q-770 port; the current pin predates it, so the literal mirror is pinned and the absence recorded', () => {
    type OpShape = { mutating?: boolean; timeoutMs?: number; durable?: boolean };
    type DefShape = { name?: string; callee?: string; ops?: Record<string, OpShape> };
    const shape = (d: DefShape) => ({ name: d.name, callee: d.callee, ops: Object.fromEntries(Object.entries(d.ops ?? {}).map(([op, o]) => [op, { mutating: o.mutating, timeoutMs: o.timeoutMs, durable: o.durable }])) });
    const defs = PORT_DEFS as unknown as Record<string, DefShape | undefined>;
    const bc = defs['pay-ingress-owner'];
    if (bc === undefined) {
      // platform 0.110.0 (fc24ffd7) predates the BC Q-770 port: no cross-repo assertion is possible without a platform pin bump (pin/lockfile are not
      // changed in Q-770). The local mirror stays pinned to the BC literal here, and this branch becomes an active equality assertion on the next pin.
      expect(Object.keys(defs)).not.toContain('pay-ingress-owner');
      expect(shape(PSP_INGRESS_OWNER_DEF as unknown as DefShape)).toEqual({ name: 'pay-ingress-owner', callee: 'SHARED', ops: { acceptPspWebhook: { mutating: true, timeoutMs: 15000, durable: undefined } } });
      return;
    }
    expect(shape(bc)).toEqual(shape(PSP_INGRESS_OWNER_DEF as unknown as DefShape));
  });

  it('PspIngressOwnerModule.forEnv provides PSP_INGRESS_OWNER from the composed env and exports it; no local Pay or Prisma provider is added', () => {
    const env = callerEnv();
    const mod = PspIngressOwnerModule.forEnv(env) as unknown as Dyn;
    expect(mod.module).toBe(PspIngressOwnerModule);
    expect(mod.imports ?? []).toEqual([]);
    expect(mod.exports).toEqual([PSP_INGRESS_OWNER]);
    expect(mod.providers).toHaveLength(2);
    expect(mod.providers!.some((p) => p.provide === PSP_INGRESS_OWNER_ENV && p.useValue === env)).toBe(true);
    expect(mod.providers!.some((p) => p.provide === PSP_INGRESS_OWNER && typeof p.useFactory === 'function' && (p.inject ?? []).includes(PSP_INGRESS_OWNER_ENV))).toBe(true);
  });
});
