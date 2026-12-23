import request from 'supertest';
import { signPortRequest } from '@kiorly/platform/service-ports/service-ports-public';
import { createCtx, futureSlot, TestCtx } from '../test/harness';
import { book, marketplaceFixture, V1 } from '../test/control-center-ao-helpers';
import { PORT_SECRET, providerPrisma, providerUrl } from '../test/two-service';
import { isRouteMissing, loadRouteMap, misroutedPayRoutes, verifyPayRoutes, type PayFixture, type Resp, type Send } from '../test/pay-route-contract';

/**
 * Permanent regression for the 22 Dec 2026 pay-route 404 (`POST /api/v1/pay/fake-checkout/:id/complete` answered 404 from the provider in revenue-assurance.int.spec.ts:187;
 * Decision 12 Option E, section 1). REAL marketplace (this process) + REAL provider service (its own process and database), signed ports, no FakeProvider.
 *
 * The contract in test/pay-route-contract.ts asserts business outcomes and response semantics (status, error code, body shape, auth, the payment actually moving to CAPTURED / FAILED),
 * never just "not 404". It runs twice over real payments the provider created for a real deposit booking:
 *   1. through the gateway the harness builds from boundaries/service-route-map.json (the production routing rules), and
 *   2. straight at the provider process (the provider itself registers every pay route, independent of the gateway).
 * Its negative twin (the same contract FAILS when a pay route is unregistered, the payment is unknown, the map rule is gone or a capture is not applied) is the unit spec
 * src/pay-route-regression.unit.spec.ts, so a green here cannot be vacuous.
 */
describe('pay routes through the real two-service wiring (22 Dec pay-route 404 regression)', () => {
  let c: TestCtx;
  let patient: Record<string, string>; let stranger: Record<string, string>;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  /** A confirmed deposit booking and its CREATED payment; the checkout is requested through the gateway exactly like the app does. */
  const deposit = async (providerId: string, slot: number): Promise<{ paymentId: string; bookingId: string }> => {
    const bookingId = await book(c, patient, providerId, slot);
    const co = (await c.http().post(`${V1}/bookings/${bookingId}/deposit-checkout`).set(patient).expect(200)).body;
    expect(co.paymentId).toMatch(/^pay_/);
    return { paymentId: co.paymentId as string, bookingId };
  };

  const toResp = (r: request.Response): Resp => ({ status: r.status, body: r.body, text: r.text ?? '', headers: r.headers as Record<string, string> });
  const via = (base: () => ReturnType<typeof request>): Send => async (method, p, o = {}) => {
    let req = (base() as any)[method.toLowerCase()](p).set(o.headers ?? {});
    if (o.body !== undefined) req = req.send(o.body);
    return toResp(await req);
  };

  const fixtureFor = async (): Promise<{ one: PayFixture; two: PayFixture }> => {
    const { providerId, patient: p } = await marketplaceFixture(c, { depositAmount: 150 });
    patient = p; stranger = await c.as('sub_ao_stranger');
    c.kiorly.slots = [futureSlot(72), futureSlot(96), futureSlot(120), futureSlot(144)];
    const pays = [await deposit(providerId, 0), await deposit(providerId, 1), await deposit(providerId, 2), await deposit(providerId, 3)];
    const row = await providerPrisma().paymentIntent.findUniqueOrThrow({ where: { id: pays[0]!.paymentId } });
    const mk = (a: typeof pays[number], b: typeof pays[number]): PayFixture => ({ paymentId: a.paymentId, failPaymentId: b.paymentId, bookingId: a.bookingId, amountMinor: row.amountMinor, currency: row.currency, owner: patient, other: stranger });
    return { one: mk(pays[0]!, pays[1]!), two: mk(pays[2]!, pays[3]!) };
  };

  it('the route map sends every pay route family to the provider (receipt carve-out to the marketplace)', () => {
    expect(misroutedPayRoutes(loadRouteMap())).toEqual([]);
  });

  it('a provider-created payment lives only in the provider database (the marketplace holds no Pay row)', async () => {
    const { one } = await fixtureFor();
    const ids = [one.paymentId, one.failPaymentId];
    const mine = await c.prisma.$queryRawUnsafe<Array<{ n: number }>>('SELECT count(*)::int AS n FROM "PaymentIntent" WHERE id = ANY($1)', ids);
    expect(mine[0]!.n).toBe(0);
    expect(await providerPrisma().paymentIntent.count({ where: { id: { in: ids } } })).toBe(2);
  });

  it('GATEWAY: pay routes answer with the business semantics (auth, shape, capture, repeat, failure, unknown id, route families)', async () => {
    const { one } = await fixtureFor();
    await verifyPayRoutes(via(() => c.http()), one);
    expect((await providerPrisma().paymentIntent.findUniqueOrThrow({ where: { id: one.paymentId } })).status).toBe('CAPTURED'); // the provider row moved, not only the HTTP answer
    expect((await providerPrisma().paymentIntent.findUniqueOrThrow({ where: { id: one.failPaymentId } })).status).toBe('FAILED');
  });

  it('PROVIDER DIRECT: the provider process registers the same pay routes with the same semantics', async () => {
    const { two } = await fixtureFor();
    await verifyPayRoutes(via(() => request(providerUrl())), two);
  });

  it('a payment the provider does not hold is a controller 404 with its error code, not the router\'s "Cannot POST"', async () => {
    await fixtureFor();
    const r = toResp(await c.http().post(`${V1}/pay/fake-checkout/pay_never_created_0001/complete`).send({ outcome: 'pay' }));
    expect(r.status).toBe(404);
    expect(isRouteMissing(r)).toBe(false);
    expect(r.body).toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
  });

  describe('signed port between the services (provider side)', () => {
    const P = `${V1}/internal/ports/pay/capture`; const BODY = JSON.stringify({ bookingId: 'bk_synthetic_none' });
    const call = (headers: Record<string, string>, body = BODY) => request(providerUrl()).post(P).set({ 'content-type': 'application/json', ...headers }).send(body);

    it('refuses an unsigned call, a wrong pair secret and a body changed after signing with 401', async () => {
      const ok = signPortRequest({ caller: 'marketplace', secret: PORT_SECRET(), method: 'POST', path: P, body: BODY });
      expect((await call({})).status).toBe(401);
      expect((await call(signPortRequest({ caller: 'marketplace', secret: 'not-the-pair-secret-not-the-pair-secret-0', method: 'POST', path: P, body: BODY }).headers)).status).toBe(401);
      expect((await call(ok.headers, JSON.stringify({ bookingId: 'bk_changed' }))).status).toBe(401);
    });

    it('accepts the marketplace\'s signature (authenticated), then enforces the idempotency header on a command (400, not 401 or 404)', async () => {
      const ok = signPortRequest({ caller: 'marketplace', secret: PORT_SECRET(), method: 'POST', path: P, body: BODY });
      const r = await call(ok.headers);
      expect(r.status).toBe(400);
    });
  });
});
