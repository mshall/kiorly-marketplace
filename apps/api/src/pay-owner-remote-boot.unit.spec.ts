import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Global, Module, type DynamicModule } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { serviceExtras } from './service-bootstrap';

const SECRET = randomBytes(24).toString('hex');

type AnyPay = Record<string, (...args: never[]) => Promise<unknown>>;

function bookingReadsGlobalModule(bookings: Map<string, string>) {
  const stub: BookingIntentReads = {
    findUnique: async (args: { where: { id: string } }) => {
      const clinicId = bookings.get(args.where.id);
      return clinicId === undefined ? null : { clinicId };
    },
  } as unknown as BookingIntentReads;
  @Global()
  @Module({ providers: [{ provide: BOOKING_INTENT_READS, useValue: stub }], exports: [BOOKING_INTENT_READS] })
  class BookingReadsStubModule {}
  return BookingReadsStubModule;
}

async function bootMarketplacePayRoute(opts: { bookings: Map<string, string>; localCalls: string[]; ownerUrl: string }) {
  const fakePay: Record<string, (...args: never[]) => Promise<unknown>> = {};
  for (const name of [...payOwnerPort.ROUTED_METHODS, ...payOwnerPort.DENIED_METHODS]) {
    fakePay[name] = async (..._args: never[]) => { opts.localCalls.push(name); return 'LOCAL_EXECUTED'; };
  }
  const remoteEnv: Record<string, string | undefined> = {
    NODE_ENV: 'test',
    KIORLY_SERVICE_ROLE: 'marketplace',
    PAY_OWNER_PORT_REMOTE: 'true',
    SEPARATION_PEER_SHARED_URL: opts.ownerUrl,
    SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid',
    SEPARATION_PORT_SECRET: SECRET,
    SEPARATION_PORT_CALLER: 'marketplace',
  };
  const extras = serviceExtras('marketplace', remoteEnv);
  const payOwnerDyn = extras.find((m) => (m as { module?: unknown })?.module === payOwnerPort.PayOwnerPortModule) as DynamicModule;
  if (!payOwnerDyn) throw new Error('PayOwnerPortModule missing from serviceExtras');
  const mod: TestingModule = await Test.createTestingModule({
    imports: [bookingReadsGlobalModule(opts.bookings), payOwnerDyn],
    providers: [{ provide: PayService, useValue: fakePay }],
  }).compile();
  await mod.init();
  return { mod, pay: fakePay as AnyPay };
}

const codeOf = (e: unknown): string | undefined => (e as { code?: string; getResponse?: () => { code?: string } })?.code ?? (e as { getResponse?: () => { code?: string } })?.getResponse?.()?.code;
const statusOf = (e: unknown): number | undefined => (e as { status?: number; getStatus?: () => number })?.getStatus?.() ?? (e as { status?: number })?.status;

describe('CP-11 PayOwnerPort REMOTE wiring (PAY_OWNER_PORT_REMOTE=true, money stays MOCK)', () => {
  it('T-A8 (boot wiring scope): Marketplace serviceExtras PayOwner module boots in REMOTE on Nest module graph with DI route options and routes smoke calls with no local execution and no 42P01/42703', async () => {
    const wire = await payOwnerPort.startFixturePayOwnerServer({ secret: SECRET });
    const localCalls: string[] = [];
    let app: TestingModule | undefined;
    try {
      const booted = await bootMarketplacePayRoute({ bookings: new Map([['bk_smoke', 'clinic_a']]), localCalls, ownerUrl: wire.url });
      app = booted.mod;
      const installer = app.get(payOwnerPort.PayOwnerRouteInstaller) as { installed?: { routed: string[]; denied: string[] } };
      expect(installer.installed).toBeDefined();
      expect([...installer.installed!.routed].sort()).toEqual([...payOwnerPort.ROUTED_METHODS].sort());
      expect([...installer.installed!.denied].sort()).toEqual([...payOwnerPort.DENIED_METHODS].sort());
      expect(app.get(payOwnerPort.PAY_OWNER_PORT)).toBeInstanceOf(payOwnerPort.RemotePayOwnerPort);

      const smoke = await booted.pay.createDepositIntent({ bookingId: 'bk_smoke', sub: 'sub_smoke', clinicId: 'clinic_a', amountMinor: 5000, currency: 'EGP' } as never);
      expect(smoke).toMatchObject({ bookingId: 'bk_smoke', clinicId: 'clinic_a', amountMinor: 5000, status: 'CREATED' });
      const readBack = await booted.pay.getIntent((smoke as { id: string }).id as never);
      expect(readBack).toMatchObject({ id: (smoke as { id: string }).id, status: 'CREATED' });
      expect(localCalls).toEqual([]);
    } catch (e) {
      expect(codeOf(e)).not.toMatch(/42P01|42703/);
      throw e;
    } finally {
      await app?.close();
      await wire.close();
    }
  });

  it('T-B3 (fixture wiring scope): all 11 routed methods reach owner over signed HTTP, all denied methods give typed 503 with 0 owner calls, same key gives 1 refund and balanced ledger, 0 local calls', async () => {
    expect(payOwnerPort.ROUTED_METHODS.length).toBe(11);
    const wire = await payOwnerPort.startFixturePayOwnerServer({ secret: SECRET });
    const localCalls: string[] = [];
    let app: TestingModule | undefined;
    try {
      const bookings = new Map([
        ['bk_a', 'clinic_a'], ['bk_b', 'clinic_a'], ['bk_c', 'clinic_a'], ['bk_d', 'clinic_a'],
      ]);
      const booted = await bootMarketplacePayRoute({ bookings, localCalls, ownerUrl: wire.url });
      app = booted.mod;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pay = booted.pay as unknown as Record<string, (...args: any[]) => Promise<any>>;

      // Deposit intent via booking id + booking-tenant read-back
      const a = (await pay.createDepositIntent({ bookingId: 'bk_a', sub: 'sub_1', clinicId: 'clinic_a', amountMinor: 10000, currency: 'EGP' } as never)) as unknown as { id: string; amountMinor: number };
      expect(a.amountMinor).toBe(10000);
      expect((await pay.intentForBooking('bk_a' as never)) as unknown as { id: string }).toMatchObject({ id: a.id });
      expect(await pay.intentForBooking('bk_unknown' as never)).toBeNull();
      expect((await pay.getIntent(a.id as never)) as unknown as { id: string }).toMatchObject({ id: a.id });

      // captureOnConfirmation routes to owner capture (authorize first on fixture PSP)
      wire.owner.simulateAuthorize(a.id);
      expect(await pay.captureOnConfirmation('bk_a' as never)).toBe('QUEUED');

      // refund by paymentId with tenant resolved by getPaymentTenant + idempotent retry with same key
      const reqCountBeforeRefund = wire.requests.filter((r) => r.op === 'refund').length;
      const r1 = (await pay.refund(a.id, { reason: 'partial refund', amountMinor: 1500, idempotencyKey: 'refund:bk_a:unit:1' } as never)) as unknown as { refundId: string; amountMinor: number };
      const r2 = (await pay.refund(a.id, { reason: 'partial refund', amountMinor: 1500, idempotencyKey: 'refund:bk_a:unit:1' } as never)) as unknown as { refundId: string; amountMinor: number };
      expect(r1.refundId).toBe(r2.refundId);
      expect(wire.owner.refunds.size).toBe(1);
      expect(wire.requests.filter((r) => r.op === 'refund').length).toBe(reqCountBeforeRefund + 2);
      expect(wire.owner.executed.refund).toBe(1);
      expect(codeOf(await pay.refund('pay_does_not_exist', { reason: 'x', idempotencyKey: 'refund:missing:1' } as never).then(() => null, (e: unknown) => e))).toBe('PAY_OWNER_NOT_FOUND');
      expect(statusOf(await pay.refund('pay_does_not_exist', { reason: 'x', idempotencyKey: 'refund:missing:1' } as never).then(() => null, (e: unknown) => e))).toBe(404);

      // holdForReview by booking
      const b = (await pay.createDepositIntent({ bookingId: 'bk_b', sub: 'sub_2', clinicId: 'clinic_a', amountMinor: 6000, currency: 'EGP' } as never)) as unknown as { id: string };
      wire.owner.simulateCapture(b.id);
      expect(await pay.holdForReview('bk_b', 'review' as never)).toMatchObject({ id: b.id });

      // releaseForBooking (booking tenant) and releaseOrder (payment tenant via getPaymentTenant)
      const c = (await pay.createDepositIntent({ bookingId: 'bk_c', sub: 'sub_3', clinicId: 'clinic_a', amountMinor: 7000, currency: 'EGP' } as never)) as unknown as { id: string };
      wire.owner.simulateCapture(c.id);
      expect(await pay.releaseForBooking('bk_c', 'COMPLETED' as never)).toBe('COMPLETED');

      const d = (await pay.createDepositIntent({ bookingId: 'bk_d', sub: 'sub_4', clinicId: 'clinic_a', amountMinor: 8000, currency: 'EGP' } as never)) as unknown as { id: string };
      wire.owner.simulateCapture(d.id);
      expect(await pay.releaseOrder(d.id as never, { feeMinor: 500 } as never)).toBe('RELEASED');

      // createOrderIntent + refundOrder on the order payment (tenant from getPaymentTenant alone)
      const ord = (await pay.createOrderIntent({ orderRef: 'ord_1', purpose: 'PHARMACY', sub: 'sub_5', partnerId: 'pharm_1', amountMinor: 3000, currency: 'EGP' } as never)) as unknown as { id: string; orderRef: string };
      expect(ord.orderRef).toBe('ord_1');
      wire.owner.simulateCapture(ord.id);
      const ro = (await pay.refundOrder(ord.id as never, 'ORDER_CLOSED' as never)) as unknown as { paymentId: string };
      expect(ro).toMatchObject({ paymentId: ord.id });

      // every denied method answers typed 503 PAY_OWNER_ROUTE_NOT_AVAILABLE and makes ZERO owner calls and ZERO local calls
      const reqBeforeDenied = wire.requests.length;
      for (const name of payOwnerPort.DENIED_METHODS) {
        const err = await pay[name]('pay_x' as never, 'arg' as never).then(() => null, (e: unknown) => e);
        expect({ name, status: statusOf(err), code: codeOf(err) }).toEqual({ name, status: 503, code: 'PAY_OWNER_ROUTE_NOT_AVAILABLE' });
      }
      expect(wire.requests.length).toBe(reqBeforeDenied);

      // owner ledger invariants (double-entry difference 0) and nothing executed on local PayService
      const inv = wire.owner.invariants();
      expect(inv).toMatchObject({ balanced: true, trialBalanceZero: true, refundedOk: true, refundRowsMatch: true });
      expect(localCalls).toEqual([]);
    } finally {
      await app?.close();
      await wire.close();
    }
  });
});
