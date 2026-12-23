/**
 * Permanent regression contract for the 22 Dec 2026 pay-route 404 (revenue-assurance.int.spec.ts:187: `POST /api/v1/pay/fake-checkout/:id/complete` answered 404 from the provider
 * because the payment lived in the other service's database). A bare "not 404" check cannot catch that class: a missing ROUTE and a missing PAYMENT both answer 404, and a route that
 * answers 200 without moving the payment is just as broken. So this contract asserts the business outcome of every step (status code, error code, body shape, state change, auth).
 *
 * The same `verifyPayRoutes` runs in two places:
 *  - `test-two-service/pay-route-regression.int.spec.ts`: against the REAL marketplace + REAL provider wiring (the two-service CI job), through the gateway the harness builds from
 *    `boundaries/service-route-map.json`, and straight at the provider process.
 *  - `src/pay-route-regression.unit.spec.ts`: against an in-process stand-in provider, plus NEGATIVE fixtures (pay routes unregistered, payment unknown to the provider, route-map rule
 *    removed, capture not applied) that prove this contract fails on exactly the defects it exists to catch.
 *
 * Pure: no `@kiorly/platform` import, so it loads in the unit project. Every id here is synthetic.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface Resp { status: number; body: any; text: string; headers: Record<string, string> }
export type Send = (method: 'GET' | 'POST', path: string, o?: { headers?: Record<string, string>; body?: unknown; form?: boolean }) => Promise<Resp>;

/** What the contract needs from the fixture: two CREATED payments of `owner` (one is completed, one is failed) and a second patient. */
export interface PayFixture {
  paymentId: string; failPaymentId: string; bookingId?: string; amountMinor: number; currency: string;
  owner: Record<string, string>; other: Record<string, string>;
}

const V1 = '/api/v1';
/** Nest's own "no such route" answer, as opposed to a domain error from a controller that did run. */
export const isRouteMissing = (r: Resp): boolean => r.status === 404 && /^Cannot (GET|POST|PUT|PATCH|DELETE) /.test(String(r.body?.message ?? r.text ?? ''));

const must = (cond: unknown, what: string, r?: Resp): void => {
  if (!cond) throw new Error(`pay-route contract: ${what}${r ? ` (got ${r.status} ${String(r.text).slice(0, 200)})` : ''}`);
};

/** Every step names the route family, the business outcome and the response semantics it expects. Throws (never silently passes) on the first deviation. */
export async function verifyPayRoutes(send: Send, fx: PayFixture): Promise<void> {
  const intent = (id: string, headers?: Record<string, string>) => send('GET', `${V1}/pay/intents/${id}`, { headers });
  const complete = (id: string, outcome: 'pay' | 'fail') => send('POST', `${V1}/pay/fake-checkout/${id}/complete`, { body: { outcome } });

  // 1. auth: a payment is read only by its owner. No token is refused by the guard (the route exists), another patient cannot tell the payment exists.
  const anon = await intent(fx.paymentId);
  must(anon.status === 401 && !isRouteMissing(anon), 'GET /pay/intents/:id without a token must be 401 from the auth guard', anon);
  const stranger = await intent(fx.paymentId, fx.other);
  must(stranger.status === 404 && !isRouteMissing(stranger) && typeof stranger.body?.code === 'string', 'GET /pay/intents/:id for another patient must be a DOMAIN 404 with an error code', stranger);
  must(!JSON.stringify(stranger.body).includes(fx.paymentId) || stranger.body.code === 'PAYMENT_NOT_FOUND', 'another patient\'s 404 must not describe the payment', stranger);

  // 2. owner read: body shape (PayIntentDto) and the CREATED state with the booking amount.
  const created = await intent(fx.paymentId, fx.owner);
  must(created.status === 200, 'GET /pay/intents/:id for the owner must be 200', created);
  must(created.body.id === fx.paymentId && created.body.status === 'CREATED', 'a new payment is CREATED and carries its own id', created);
  must(created.body.amountMinor === fx.amountMinor && created.body.currency === fx.currency && created.body.refundedMinor === 0, 'amount, currency and refundedMinor of the payment', created);
  must(typeof created.body.checkoutUrl === 'string' && created.body.checkoutUrl.includes(`/pay/fake-checkout/${fx.paymentId}`), 'checkoutUrl points at the sandbox checkout of THIS payment', created);
  if (fx.bookingId) must(created.body.bookingId === fx.bookingId, 'the payment names its booking', created);

  // 3. hosted sandbox page: served, HTML, carries the allow-listed return form.
  const page = await send('GET', `${V1}/pay/fake-checkout/${fx.paymentId}?returnUrl=${encodeURIComponent('http://localhost:5180/x')}`);
  must(page.status === 200 && /text\/html/.test(page.headers['content-type'] ?? '') && page.text.includes('name="returnUrl"'), 'GET /pay/fake-checkout/:id serves the sandbox page', page);

  // 4. the 22 Dec path: completing a payment CAPTURES it (200 ack AND the payment moves), a repeat is safe and does not capture twice.
  const paid = await complete(fx.paymentId, 'pay');
  must(paid.status === 200 && paid.body?.status === 'CAPTURED', 'POST /pay/fake-checkout/:id/complete {outcome:pay} acknowledges CAPTURED', paid);
  const after = await intent(fx.paymentId, fx.owner);
  must(after.status === 200 && after.body.status === 'CAPTURED' && after.body.amountMinor === fx.amountMinor && after.body.refundedMinor === 0, 'the completed payment reads back CAPTURED for the same amount', after);
  const again = await complete(fx.paymentId, 'pay');
  must(again.status === 200 && ['ALREADY_CAPTURED', 'DUPLICATE'].includes(again.body?.status), 'a repeated completion is acknowledged as already captured, never a second capture', again);
  const still = await intent(fx.paymentId, fx.owner);
  must(still.body.status === 'CAPTURED' && still.body.amountMinor === fx.amountMinor, 'a repeated completion changes nothing', still);

  // 5. failure outcome: acknowledged as recorded, payment FAILED (not captured).
  const failed = await complete(fx.failPaymentId, 'fail');
  must(failed.status === 200 && failed.body?.status === 'FAILED_RECORDED', 'POST /pay/fake-checkout/:id/complete {outcome:fail} acknowledges FAILED_RECORDED', failed);
  const failedRead = await intent(fx.failPaymentId, fx.owner);
  must(failedRead.status === 200 && failedRead.body.status === 'FAILED', 'the failed payment reads back FAILED', failedRead);

  // 6. a payment this service does not hold is a DOMAIN 404 with the error code. A router 404 ("Cannot POST ...") means the route is not registered; 404 on a payment that exists
  //    means the payment lives elsewhere (the 22 Dec defect). Both are caught above (steps 4 and 5 need 200); this step pins the semantics of the legitimate unknown id.
  const unknown = await complete('pay_does_not_exist_0001', 'pay');
  must(unknown.status === 404 && !isRouteMissing(unknown) && unknown.body?.code === 'PAYMENT_NOT_FOUND', 'completing an unknown payment is 404 PAYMENT_NOT_FOUND from the controller', unknown);
  const unknownRead = await intent('pay_does_not_exist_0001', fx.owner);
  must(unknownRead.status === 404 && !isRouteMissing(unknownRead), 'reading an unknown payment is a domain 404', unknownRead);

  // 7. the other pay route families are REGISTERED (answered by their guards, not by the router): PSP webhook, merchant API, admin payments.
  const webhook = await send('POST', `${V1}/pay/webhooks/paymob`, { body: {} });
  must(!isRouteMissing(webhook) && webhook.status >= 400 && webhook.status < 500, 'POST /pay/webhooks/:psp is registered and refuses an unsigned body', webhook);
  const merchant = await send('GET', `${V1}/kiorly-pay/v1/methods`);
  must(!isRouteMissing(merchant) && (merchant.status === 401 || merchant.status === 403), 'GET /kiorly-pay/v1/methods is registered and needs credentials', merchant);
  const admin = await send('GET', `${V1}/admin/payments/dashboard`, { headers: fx.owner });
  must(!isRouteMissing(admin) && admin.status === 403, 'GET /admin/payments/dashboard is registered and refuses a patient token with 403', admin);
}

// ── route map: the gateway's own decision, from the committed file ─────────────────────────────────────────────────────────────────────────────

export interface RouteMap { providerRules: Array<{ pattern?: string; regex: string }>; unresolved?: string[]; marketplaceRules?: Array<{ pattern?: string; regex: string }> }
export const ROUTE_MAP_FILE = path.resolve(__dirname, '../boundaries/service-route-map.json');
export const loadRouteMap = (file: string = ROUTE_MAP_FILE): RouteMap => JSON.parse(fs.readFileSync(file, 'utf8')) as RouteMap;

/** The gateway decision (same rules the harness `gatewayHttp` and Caddy apply): marketplace carve-outs first, then provider rules and unresolved paths. */
export function servedBy(map: RouteMap, p: string): 'provider' | 'marketplace' {
  const clean = p.split('?')[0]!;
  if ((map.marketplaceRules ?? []).some((r) => new RegExp(r.regex).test(clean))) return 'marketplace';
  const rules = [...map.providerRules.map((r) => new RegExp(r.regex)), ...(map.unresolved ?? []).map((u) => new RegExp(`^/api/v1/${u.replace(/:[A-Za-z]*/g, '[^/]+')}$`))];
  return rules.some((re) => re.test(clean)) ? 'provider' : 'marketplace';
}

/** Pay route families the contract exercises (concrete, synthetic ids). Each must be served by the provider; the former receipt carve-out is gone (DEFECT-24: the Pay owner serves every receipt). */
export const PAY_ROUTE_SAMPLES: Array<{ method: 'GET' | 'POST'; path: string; owner: 'provider' | 'marketplace' }> = [
  { method: 'GET', path: `${V1}/pay/intents/pay_x`, owner: 'provider' },
  { method: 'GET', path: `${V1}/pay/intents/pay_x/instructions`, owner: 'provider' },
  { method: 'GET', path: `${V1}/pay/fake-checkout/pay_x`, owner: 'provider' },
  { method: 'POST', path: `${V1}/pay/fake-checkout/pay_x/complete`, owner: 'provider' },
  { method: 'POST', path: `${V1}/pay/webhooks/paymob`, owner: 'provider' },
  { method: 'POST', path: `${V1}/pay/links`, owner: 'provider' },
  { method: 'GET', path: `${V1}/pay/links/tok`, owner: 'provider' },
  { method: 'GET', path: `${V1}/pay/l/tok`, owner: 'provider' },
  { method: 'GET', path: `${V1}/kiorly-pay/v1/methods`, owner: 'provider' },
  { method: 'POST', path: `${V1}/kiorly-pay/v1/payment-intents`, owner: 'provider' },
  { method: 'GET', path: `${V1}/admin/payments/dashboard`, owner: 'provider' },
  { method: 'POST', path: `${V1}/admin/payments/refund`, owner: 'provider' },
  { method: 'POST', path: `${V1}/admin/payouts/run`, owner: 'provider' },
  { method: 'GET', path: `${V1}/pay/intents/pay_x/receipt.pdf`, owner: 'provider' },
  { method: 'GET', path: `${V1}/me/payments/pay_x`, owner: 'provider' }, { method: 'GET', path: `${V1}/me/refunds`, owner: 'provider' }, { method: 'GET', path: `${V1}/me/saved-methods`, owner: 'provider' },
];

/** The pay routes whose owner the route map no longer matches (empty = every pay route is routed where the contract expects). */
export const misroutedPayRoutes = (map: RouteMap): string[] => PAY_ROUTE_SAMPLES.filter((s) => servedBy(map, s.path) !== s.owner).map((s) => `${s.method} ${s.path} -> ${servedBy(map, s.path)}`);
