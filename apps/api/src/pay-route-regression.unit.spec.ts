import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import { isRouteMissing, loadRouteMap, misroutedPayRoutes, PAY_ROUTE_SAMPLES, servedBy, verifyPayRoutes, type PayFixture, type Resp, type RouteMap, type Send } from '../test/pay-route-contract';

/**
 * Permanent regression for the 22 Dec 2026 pay-route 404 (unit scope; the real two-service run is test-two-service/pay-route-regression.int.spec.ts).
 *
 * Positive control: the contract (`verifyPayRoutes`) passes against an in-process stand-in provider that implements the documented pay semantics, reached through a gateway built from
 * the REAL committed `boundaries/service-route-map.json`. Negative fixtures: the same contract MUST fail when a pay route is unregistered, when the provider does not hold the payment
 * (the 22 Dec defect), when the route-map rule for pay is removed, and when a completion is acknowledged without capturing. A contract that cannot fail would prove nothing.
 * The stand-in is a test double of the semantics, never evidence of the real provider (that is the two-service spec). All ids are synthetic.
 */
const V1 = '/api/v1';
const OWNER = { Authorization: 'Bearer owner' }; const OTHER = { Authorization: 'Bearer other' };

interface Flaws { unregistered?: boolean; unknownPayment?: boolean; noCapture?: boolean }
const notFoundRoute = (rs: ServerResponse, method: string, p: string) => { rs.statusCode = 404; rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify({ statusCode: 404, message: `Cannot ${method} ${p}`, error: 'Not Found' })); };
const json = (rs: ServerResponse, status: number, body: unknown) => { rs.statusCode = status; rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify(body)); };

/** Stand-in provider: pay routes with the semantics `verifyPayRoutes` expects, with optional flaws. */
function standInProvider(flaws: Flaws = {}): Server {
  const pays = new Map<string, { status: string; owner: string; amountMinor: number }>();
  if (!flaws.unknownPayment) for (const id of ['pay_ok_1', 'pay_fail_1']) pays.set(id, { status: 'CREATED', owner: 'owner', amountMinor: 15000 });
  const who = (rq: IncomingMessage) => /^Bearer (\w+)$/.exec(String(rq.headers.authorization ?? ''))?.[1];
  return createServer((rq, rs) => {
    const url = new URL(rq.url ?? '/', 'http://x'); const p = url.pathname; const m = rq.method ?? 'GET';
    const payFamily = /^\/api\/v1\/(pay|kiorly-pay|admin\/payments|admin\/payouts)(\/|$)/.test(p);
    if (payFamily && flaws.unregistered) return notFoundRoute(rs, m, p);
    let mm: RegExpExecArray | null;
    if (m === 'GET' && (mm = /^\/api\/v1\/pay\/intents\/([^/]+)$/.exec(p))) {
      const caller = who(rq); if (!caller) return json(rs, 401, { statusCode: 401, message: 'Unauthorized' });
      const pay = pays.get(mm[1]!);
      if (!pay || pay.owner !== caller) return json(rs, 404, { statusCode: 404, code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
      return json(rs, 200, { id: mm[1], bookingId: 'bk_1', status: pay.status, checkoutUrl: `http://x/api/v1/pay/fake-checkout/${mm[1]}`, amountMinor: pay.amountMinor, currency: 'EGP', refundedMinor: 0 });
    }
    if (m === 'GET' && (mm = /^\/api\/v1\/pay\/fake-checkout\/([^/]+)$/.exec(p))) { rs.setHeader('content-type', 'text/html; charset=utf-8'); return void rs.end(`<form><input name="returnUrl" value="${url.searchParams.get('returnUrl') ?? ''}"></form>`); }
    if (m === 'POST' && (mm = /^\/api\/v1\/pay\/fake-checkout\/([^/]+)\/complete$/.exec(p))) {
      const chunks: Buffer[] = [];
      rq.on('data', (c) => chunks.push(c));
      rq.on('end', () => {
        const pay = pays.get(mm![1]!); if (!pay) return json(rs, 404, { statusCode: 404, code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
        const outcome = JSON.parse(Buffer.concat(chunks).toString() || '{}').outcome;
        if (outcome === 'fail') { pay.status = 'FAILED'; return json(rs, 200, { status: 'FAILED_RECORDED' }); }
        if (pay.status === 'CAPTURED') return json(rs, 200, { status: 'ALREADY_CAPTURED' });
        if (!flaws.noCapture) pay.status = 'CAPTURED';
        return json(rs, 200, { status: 'CAPTURED' });
      });
      return;
    }
    if (m === 'POST' && /^\/api\/v1\/pay\/webhooks\/\w+$/.test(p)) return json(rs, 400, { statusCode: 400, code: 'PSP_SIGNATURE_INVALID' });
    if (m === 'GET' && p === '/api/v1/kiorly-pay/v1/methods') return json(rs, 401, { statusCode: 401, message: 'Unauthorized' });
    if (m === 'GET' && p === '/api/v1/admin/payments/dashboard') return json(rs, 403, { statusCode: 403, message: 'Forbidden' });
    return notFoundRoute(rs, m, p);
  });
}

/** The marketplace of this repository serves no pay route but the receipt carve-out: anything else is the router's own 404. */
const marketplaceStub = (): Server => createServer((rq, rs) => notFoundRoute(rs, rq.method ?? 'GET', new URL(rq.url ?? '/', 'http://x').pathname));

const listen = (s: Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const close = (s: Server) => new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()); });

/** Gateway-style client: each request goes where `servedBy(map, path)` says, exactly like the harness gateway and Caddy. */
const gateway = (map: RouteMap, urls: { provider: string; marketplace: string }): Send => async (method, p, o = {}) => {
  const r = await fetch(`${urls[servedBy(map, p)]}${p}`, { method, headers: { ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.headers ?? {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  const text = await r.text(); let body: any; try { body = JSON.parse(text); } catch { body = undefined; }
  return { status: r.status, body, text, headers: Object.fromEntries(r.headers.entries()) } as Resp;
};

const fixture: PayFixture = { paymentId: 'pay_ok_1', failPaymentId: 'pay_fail_1', bookingId: 'bk_1', amountMinor: 15000, currency: 'EGP', owner: OWNER, other: OTHER };

describe('pay-route regression contract (22 Dec 2026 pay-route 404), unit scope', () => {
  const realMap = loadRouteMap();
  const servers: Server[] = [];
  afterAll(async () => { await Promise.all(servers.map(close)); });
  const run = async (flaws: Flaws, map: RouteMap = realMap) => {
    const provider = standInProvider(flaws); const marketplace = marketplaceStub(); servers.push(provider, marketplace);
    const urls = { provider: await listen(provider), marketplace: await listen(marketplace) };
    return verifyPayRoutes(gateway(map, urls), fixture);
  };

  describe('route map (the real committed file)', () => {
    it('routes every pay route family to the provider, and only the receipt carve-out to the marketplace', () => {
      expect(misroutedPayRoutes(realMap)).toEqual([]);
    });

    it('routes every pay, kiorly-pay and admin payment operation of the committed marketplace OpenAPI the same way', () => {
      const doc = JSON.parse(fs.readFileSync(`${__dirname}/../openapi/kiorly-api.v1.openapi.json`, 'utf8')) as { paths: Record<string, unknown> };
      const pay = Object.keys(doc.paths).filter((p) => /^\/api\/v1\/(pay|kiorly-pay|admin\/payments|admin\/payouts)(\/|$)/.test(p));
      expect(pay.length).toBeGreaterThan(20); // the inventory exists; an empty list would make this check vacuous
      const wrong = pay.map((p) => [p, servedBy(realMap, p.replace(/\{[^}]+\}/g, 'x'))] as const)
        .filter(([p, owner]) => owner !== (/\/receipt\.pdf$/.test(p) ? 'marketplace' : 'provider')).map(([p, o]) => `${p} -> ${o}`);
      expect(wrong).toEqual([]);
    });

    it('fails when the pay rule is removed from the map (negative fixture)', () => {
      const without: RouteMap = { ...realMap, providerRules: realMap.providerRules.filter((r) => r.pattern !== 'pay') };
      const bad = misroutedPayRoutes(without);
      expect(bad.length).toBeGreaterThan(0);
      expect(bad.join('\n')).toContain('/pay/fake-checkout/pay_x/complete -> marketplace');
    });
  });

  describe('business semantics through the gateway', () => {
    it('passes against a provider that implements the pay semantics (positive control)', async () => {
      await expect(run({})).resolves.toBeUndefined();
    });

    it('FAILS when the pay routes are unregistered on the provider (the router answers 404 "Cannot POST")', async () => {
      await expect(run({ unregistered: true })).rejects.toThrow(/pay-route contract/);
    });

    it('FAILS when the provider does not hold the payment (the 22 Dec defect: a domain 404 on complete)', async () => {
      await expect(run({ unknownPayment: true })).rejects.toThrow(/pay-route contract/);
    });

    it('FAILS when completion is acknowledged 200 without capturing the payment (a bare status check would pass)', async () => {
      await expect(run({ noCapture: true })).rejects.toThrow(/reads back CAPTURED|acknowledges CAPTURED|CAPTURED/);
    });

    it('FAILS when the pay rule is missing from the route map (the request reaches the marketplace, which has no such route)', async () => {
      const without: RouteMap = { ...realMap, providerRules: realMap.providerRules.filter((r) => r.pattern !== 'pay') };
      await expect(run({}, without)).rejects.toThrow(/pay-route contract/);
    });
  });

  describe('what counts as a missing route', () => {
    const resp = (status: number, body: unknown): Resp => ({ status, body, text: JSON.stringify(body), headers: {} });
    it('tells the router 404 from a controller 404', () => {
      expect(isRouteMissing(resp(404, { statusCode: 404, message: 'Cannot POST /api/v1/pay/fake-checkout/x/complete', error: 'Not Found' }))).toBe(true);
      expect(isRouteMissing(resp(404, { statusCode: 404, code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' }))).toBe(false);
      expect(isRouteMissing(resp(200, { status: 'CAPTURED' }))).toBe(false);
    });
    it('the sample list covers every route family of the pay domain', () => {
      const families = new Set(PAY_ROUTE_SAMPLES.map((s) => /^\/api\/v1\/(pay\/webhooks|pay\/fake-checkout|pay\/intents|pay\/links|pay\/l|kiorly-pay|admin\/payments|admin\/payouts)\b/.exec(s.path)?.[1]));
      expect([...families].sort()).toEqual(['admin/payments', 'admin/payouts', 'kiorly-pay', 'pay/fake-checkout', 'pay/intents', 'pay/l', 'pay/links', 'pay/webhooks']);
    });
  });
});
