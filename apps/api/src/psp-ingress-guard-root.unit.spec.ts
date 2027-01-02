/**
 * Q-338 slice 1 (ruling 20261228T1217Z D-3, red-first): PSP webhook ingress `accept` on a Marketplace process that is a
 * pay-admin-owner CALLER (`payAdminOwnerRemoteMode`) with the durable inbox on (`KX_PAY_WEBHOOK_INBOX=true`).
 * `PayWebhookInbox` and `PspSetting` are PLATFORM tables: the caller must never write the inbox row or read the PSP settings
 * locally. With the owner unreachable the PSP gets a typed 503 (retryable, so it redelivers), never a 2xx without a durable owner row.
 * Money MOCK: the PayService and the owner are in-memory fakes; no PSP, no network, no flag value set outside this process.
 */
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AllExceptionsFilter } from '@kiorly/platform/common/errors';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PayController } from '@kiorly/platform/pay/pay.controller';
import { ProductKeyGuard } from '@kiorly/platform/control-plane/control-plane-public';
import { installPspIngressGuard, pspIngressRoutesToOwner, PSP_INGRESS_OWNER, PspIngressGuardModule, type PspIngressOwner } from './psp-ingress-guard-root';
import { serviceExtras } from './service-bootstrap';

const ENV_KEYS = ['KX_PAY_WEBHOOK_INBOX', 'SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE', 'KIORLY_PORT_TRANSPORT', 'KIORLY_SERVICE_ROLE', 'SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE'] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
const setEnv = (e: Partial<Record<(typeof ENV_KEYS)[number], string>>) => Object.assign(process.env, e);
const CALLER = { KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true' } as const;

/** Local side effects of the platform ingress, counted: the PspSetting read before verification and the PayWebhookInbox insert in `accept`. */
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

/** Owner fake: the durable row is keyed by provider event id (psp, eventId), like the owner table's unique index. */
function fakeOwner(opts: { fail?: unknown; ack?: (first: boolean) => unknown; gate?: Promise<void> } = {}) {
  const rows = new Map<string, number>();
  const calls: Array<{ psp: string; rawBody: string; headers: Record<string, string>; query: Record<string, string> }> = [];
  const owner: PspIngressOwner = {
    async acceptPspWebhook(input) {
      calls.push(input);
      if (opts.gate) await opts.gate;
      if (opts.fail) throw opts.fail;
      const key = `${input.psp}:${String((JSON.parse(input.rawBody) as { eventId?: string }).eventId)}`;
      const first = !rows.has(key);
      rows.set(key, (rows.get(key) ?? 0) + 1);
      return opts.ack ? opts.ack(first) : { status: first ? 'ACCEPTED' : 'DUPLICATE', durable: true };
    },
  };
  return { owner, rows, calls };
}

async function boot(opts: { owner?: PspIngressOwner } = {}) {
  const { pay, local } = fakeLocalPay();
  const mod = await Test.createTestingModule({
    imports: [PspIngressGuardModule],
    controllers: [PayController],
    providers: [{ provide: PayService, useValue: pay }, ...(opts.owner ? [{ provide: PSP_INGRESS_OWNER, useValue: opts.owner }] : [])],
  }).overrideGuard(ProductKeyGuard).useValue({ canActivate: () => true }).compile();
  const app: INestApplication = mod.createNestApplication({ rawBody: true });
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
  return { app, local, pay };
}

const EVENT = JSON.stringify({ eventId: 'evt_q338_1', type: 'payment.captured', paymentId: 'pay_q338', amountMinor: 15000 });
const post = (app: INestApplication, body = EVENT) =>
  request(app.getHttpServer()).post('/pay/webhooks/fake').set('content-type', 'application/json').set('x-psp-signature', 'sig-fixture').set('cookie', 'sid=fixture').set('authorization', 'Bearer fixture').send(body);

describe('Q-338 slice 1: PSP ingress accept fails closed on a pay-admin-owner caller', () => {
  let app: INestApplication | undefined;
  afterEach(async () => { await app?.close(); app = undefined; });

  it('owner not bound (unreachable): typed 503 PAY_ADMIN_OWNER_UNAVAILABLE, retryable, 0 local reads and 0 inbox writes', async () => {
    setEnv(CALLER);
    const b = await boot(); app = b.app;
    const res = await post(app);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', port: 'pay-admin-owner', retryable: true });
    expect(typeof res.body.reason).toBe('string');
    expect(b.local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
  });

  it('owner transport failure (connection refused): 503 retryable, never 2xx, 0 local', async () => {
    setEnv(CALLER);
    const o = fakeOwner({ fail: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const b = await boot({ owner: o.owner }); app = b.app;
    const res = await post(app);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', retryable: true });
    expect(o.calls).toHaveLength(1);
    expect(b.local.calls).toBe(0);
  });

  it('owner answers 5xx or times out: 503 retryable, 0 local', async () => {
    setEnv(CALLER);
    for (const fail of [{ status: 500, code: 'INTERNAL_ERROR' }, { status: 504, code: 'PORT_TIMEOUT' }, { status: 429, code: 'RATE_LIMITED' }]) {
      const o = fakeOwner({ fail });
      const b = await boot({ owner: o.owner }); app = b.app;
      const res = await post(app);
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', retryable: true });
      expect(b.local.calls).toBe(0);
      await app.close(); app = undefined;
    }
  });

  it('owner ack that is not durable or is malformed: 503, never a 2xx without a durable owner row', async () => {
    setEnv(CALLER);
    for (const ack of [{ status: 'ACCEPTED' }, { status: 'ACCEPTED', durable: 'yes' }, null, 'ACCEPTED', { durable: true }, { status: '', durable: true }, { status: 'x'.repeat(65), durable: true }]) {
      const o = fakeOwner({ ack: () => ack });
      const b = await boot({ owner: o.owner }); app = b.app;
      const res = await post(app);
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', retryable: true });
      expect(b.local.calls).toBe(0);
      await app.close(); app = undefined;
    }
  });

  it('owner reachable: 2xx only after the durable owner ack, the exact raw body is forwarded, credentials headers are not', async () => {
    setEnv(CALLER);
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const o = fakeOwner({ gate });
    const b = await boot({ owner: o.owner }); app = b.app;
    let answered = false;
    const pending = post(app).then((r) => { answered = true; return r; });
    for (let i = 0; i < 50 && o.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(o.calls).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(answered).toBe(false);
    open();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ACCEPTED' });
    expect(o.calls[0].psp).toBe('fake');
    expect(o.calls[0].rawBody).toBe(EVENT);
    expect(o.calls[0].headers['x-psp-signature']).toBe('sig-fixture');
    expect(o.calls[0].headers).not.toHaveProperty('cookie');
    expect(o.calls[0].headers).not.toHaveProperty('authorization');
    expect(o.rows.size).toBe(1);
    expect(b.local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
  });

  it('forwards the query and string headers only: multi-value values join with comma-space, non-strings and credentials are dropped', async () => {
    setEnv(CALLER);
    const { pay, local } = fakeLocalPay();
    const o = fakeOwner();
    const g = installPspIngressGuard(pay, { owner: o.owner });
    try {
      await pay.handlePspWebhook(
        'fake',
        EVENT,
        { 'x-psp-signature': 'sig-fixture', 'x-multi': ['one', 'two'], 'x-num': 7, cookie: 'sid=fixture', authorization: 'Bearer fixture', 'proxy-authorization': 'fixture' },
        { mode: 'retry', tag: ['a', 'b'], n: 3 },
      );
      expect(o.calls).toHaveLength(1);
      expect(o.calls[0].headers).toEqual({ 'x-psp-signature': 'sig-fixture', 'x-multi': 'one, two' });
      expect(o.calls[0].query).toEqual({ mode: 'retry', tag: 'a, b' });
      expect(local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
    } finally {
      g.uninstall();
    }
  });

  it('duplicate provider event id: one owner row, the second delivery is acknowledged as DUPLICATE, 0 local writes', async () => {
    setEnv(CALLER);
    const o = fakeOwner();
    const b = await boot({ owner: o.owner }); app = b.app;
    const first = await post(app);
    const second = await post(app);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([first.body.status, second.body.status]).toEqual(['ACCEPTED', 'DUPLICATE']);
    expect(o.rows.size).toBe(1);
    expect(o.rows.get('fake:evt_q338_1')).toBe(2);
    expect(b.local.inboxCreates).toBe(0);
  });

  it('owner refuses the delivery with 400 (signature or input): 400 passes through, not retried as 503, 0 local', async () => {
    setEnv(CALLER);
    const o = fakeOwner({ fail: { status: 400, code: 'PAY_ADMIN_OWNER_BAD_INPUT' } });
    const b = await boot({ owner: o.owner }); app = b.app;
    const res = await post(app);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PAY_ADMIN_OWNER_BAD_INPUT');
    expect(b.local.calls).toBe(0);
  });

  it('malformed remote flag: 503 at request time, never local, owner not called', async () => {
    setEnv({ KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'yes' });
    const o = fakeOwner();
    const b = await boot({ owner: o.owner }); app = b.app;
    const res = await post(app);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAY_ADMIN_OWNER_UNAVAILABLE');
    expect(o.calls).toHaveLength(0);
    expect(b.local.calls).toBe(0);
  });

  it('global http transport on the marketplace role (no explicit flag) is a caller, consistent with drain and list', async () => {
    setEnv({ KX_PAY_WEBHOOK_INBOX: 'true', KIORLY_PORT_TRANSPORT: 'http', KIORLY_SERVICE_ROLE: 'marketplace' });
    const b = await boot(); app = b.app;
    const res = await post(app);
    expect(res.status).toBe(503);
    expect(b.local.calls).toBe(0);
  });

  it('flags OFF: inbox on with remote unset or false keeps the existing local accept byte for byte', async () => {
    for (const remote of [undefined, 'false']) {
      setEnv({ KX_PAY_WEBHOOK_INBOX: 'true', ...(remote ? { SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: remote } : {}) });
      const o = fakeOwner();
      const b = await boot({ owner: o.owner }); app = b.app;
      const res = await post(app);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ACCEPTED' });
      expect(b.local).toEqual({ pspSettingReads: 1, inboxCreates: 1, calls: 1 });
      expect(o.calls).toHaveLength(0);
      await app.close(); app = undefined;
    }
  });

  it('Q-768: caller mode with KX_PAY_WEBHOOK_INBOX off is refused at boot (never the local PspSetting/WebhookReceipt path)', async () => {
    setEnv({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true' });
    await expect(boot()).rejects.toThrow(/KX_PAY_WEBHOOK_INBOX=true/);
  });

  it('Q-768: inbox off on a NON-caller (remote unset/false) still boots and keeps the local accept path (no over-block)', async () => {
    for (const remote of [undefined, 'false']) {
      setEnv({ ...(remote ? { SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: remote } : {}) });
      const b = await boot(); app = b.app;
      const res = await post(app);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'PROCESSED' });
      expect(b.local).toEqual({ pspSettingReads: 1, inboxCreates: 0, calls: 1 });
      await app.close(); app = undefined;
    }
  });

  it('Q-768: if inbox is turned off after boot on a caller, delivery answers 503 retryable with 0 local reads/writes and never the local path', async () => {
    setEnv(CALLER);
    const o = fakeOwner();
    const b = await boot({ owner: o.owner }); app = b.app;
    delete process.env.KX_PAY_WEBHOOK_INBOX;
    const res = await post(app);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAY_ADMIN_OWNER_UNAVAILABLE');
    expect(res.body.retryable).toBe(true);
    expect(b.local).toEqual({ pspSettingReads: 0, inboxCreates: 0, calls: 0 });
    expect(o.calls).toHaveLength(0);
  });

  it('Q-768: pspIngressRoutesToOwner refuses caller+inbox-off and malformed remote; keeps non-caller inbox-off local; caller+inbox-on routes true', () => {
    expect(pspIngressRoutesToOwner({ KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true' })).toBe(true);
    expect(pspIngressRoutesToOwner({ KX_PAY_WEBHOOK_INBOX: 'false' })).toBe(false);
    expect(pspIngressRoutesToOwner({})).toBe(false);
    expect(() => pspIngressRoutesToOwner({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true' })).toThrow();
    expect(() => pspIngressRoutesToOwner({ KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'yes' })).toThrow();
  });

  it('Q-769: caller + inbox on but the PayController.svc/handlePspWebhook seam missing (absent controller or renamed method) refuses to boot', async () => {
    setEnv(CALLER);
    // (a) PayController absent (composition/rename)
    const modA = await Test.createTestingModule({ imports: [PspIngressGuardModule] }).compile();
    const appA = modA.createNestApplication();
    await expect(appA.init()).rejects.toThrow(/PSP ingress guard/);
    await appA.close().catch(() => undefined);
    // (b) PayController present but the PayService method was renamed (no handlePspWebhook)
    const modB = await Test.createTestingModule({
      imports: [PspIngressGuardModule],
      controllers: [PayController],
      providers: [{ provide: PayService, useValue: { handleRenamedWebhook: async () => ({ status: 'ACCEPTED' }) } }],
    }).overrideGuard(ProductKeyGuard).useValue({ canActivate: () => true }).compile();
    const appB = modB.createNestApplication({ rawBody: true });
    await expect(appB.init()).rejects.toThrow(/PSP ingress guard/);
    await appB.close().catch(() => undefined);
  });

  it('install is reversible and a process without PayService boots with the guard inert', async () => {
    const { pay, local } = fakeLocalPay();
    const original = pay.handlePspWebhook;
    const g = installPspIngressGuard(pay, {});
    expect(g.installed).toBe(true);
    expect(pay.handlePspWebhook).not.toBe(original);
    g.uninstall();
    expect(pay.handlePspWebhook).toBe(original);
    expect(installPspIngressGuard({}, {}).installed).toBe(false);
    const mod = await Test.createTestingModule({ imports: [PspIngressGuardModule] }).compile();
    const bare = mod.createNestApplication();
    await expect(bare.init()).resolves.toBeDefined();
    await bare.close();
    expect(local.calls).toBe(0);
  });

  it('Q-1232 (Q-770 L1): the guard forwards the 5th handlePspWebhook argument (onVerifiedIgnored) on the local path, so a wrapped PayService does not lose the adapter-verified IGNORED content', async () => {
    const seen: Array<string | null> = [];
    const forwarded: string[] = [];
    const pay = {
      handlePspWebhook: async (_psp: string, _raw: string, _h: Record<string, unknown>, _q: Record<string, unknown> = {}, onVerifiedIgnored?: (verifiedContent: string | null) => void) => {
        forwarded.push(typeof onVerifiedIgnored);
        onVerifiedIgnored?.('core:verified-v1');
        return { status: 'IGNORED' };
      },
    };
    const g = installPspIngressGuard(pay, { env: () => ({}) });
    expect(g.installed).toBe(true);
    const result = await pay.handlePspWebhook('paymob', '{"signedCore":"v1","unsigned":"a"}', { 'x-psp-signature': 'sig' }, {}, (content) => { seen.push(content); });
    expect(result).toEqual({ status: 'IGNORED' });
    expect(forwarded).toEqual(['function']);
    expect(seen).toEqual(['core:verified-v1']);
    g.uninstall();
  });

  it('the marketplace service composition mounts the guard module', () => {
    const env = { NODE_ENV: 'test', KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: randomBytes(24).toString('hex'), SEPARATION_PORT_CALLER: 'marketplace' };
    expect(serviceExtras('marketplace', env)).toContain(PspIngressGuardModule);
  });
});
