import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { seedBooking } from './growth-helpers';
import { DAY, setReferralRules, setRewardRules, unlockAll } from './growth-rewards-helpers';
import { ReferralQualificationService } from '../src/growth/referral/referral-public';

type Auth = { Authorization: string };
const BASE = '/api/v1/growth/v1/referral';

/**
 * AH-C1 P1 (referral): "was the referee's booking refunded or charged back" is answered by the Pay owner through SVC.payReads.countRefundedByBooking. Shared by the marketplace-only suite
 * (payments in the one test database, answered by the fake provider's real PayReadsHandle over the signed wire) and the two-service suite (payments exist ONLY in the provider database,
 * so a local table read would see none and a chargeback would never reject the referral). Synthetic data only.
 */
export function referralPaymentFactsCases(name: string, seedPrisma: (c: TestCtx) => any) {
  describe(name, () => {
    let c: TestCtx;
    const qual = () => c.get(ReferralQualificationService);
    const as = async (sub: string, phone?: string): Promise<Auth> => ({ Authorization: `Bearer ${await c.token({ sub, phone })}` });
    beforeAll(async () => { c = await createCtx(); });
    afterAll(async () => { await c.close(); });
    beforeEach(async () => {
      await c.reset(); c.flags.invalidate();
      await unlockAll(c, ['growth.rewards', 'growth.patient_referral']); await setRewardRules(c); await setReferralRules(c);
      c.kiorly.slots = [futureSlot(72)]; await seedProvider(c, { depositAmount: 150 });
    });

    const referrer = async (sub: string, phone: string) => {
      const a = await as(sub, phone);
      await c.http().put('/api/v1/me/profile').set(a).send({ nameEn: 'Referrer' }).expect(200);
      await c.prisma.patientProfile.update({ where: { sub }, data: { createdAt: new Date(Date.now() - 30 * DAY) } });
      const b = await seedBooking(c, { sub }); await c.prisma.bookingIntent.update({ where: { id: b.id }, data: { status: 'COMPLETED', terminalAt: new Date(Date.now() - 20 * DAY) } });
      return (await c.http().get(`${BASE}/me`).set(a).expect(200)).body.code as string;
    };
    const referee = async (sub: string, phone: string, code: string) => {
      const a = await as(sub, phone);
      await c.http().put('/api/v1/me/profile').set(a).send({ nameEn: 'Friend' }).expect(200);
      expect((await c.http().post(`${BASE}/claim`).set(a).send({ code })).status).toBe(200);
    };
    const completedVisit = async (sub: string) => {
      const b = await seedBooking(c, { sub });
      await c.prisma.bookingIntent.update({ where: { id: b.id }, data: { status: 'COMPLETED', terminalAt: new Date() } });
      await c.prisma.bookingEvent.create({ data: { bookingId: b.id, kind: 'STATE', fromStatus: 'CONFIRMED', toStatus: 'COMPLETED' } });
      await qual().onBookingCompleted(b.id);
      return b.id as string;
    };
    const rel = (refereeSub: string) => c.prisma.referralRelationship.findUniqueOrThrow({ where: { market_refereeSub: { market: 'EG', refereeSub } } });
    const payment = (id: string, bookingId: string, o: Record<string, unknown>) => seedPrisma(c).paymentIntent.create({ data: { id, bookingId, sub: 'sub_f', clinicId: 'cl_1', amountMinor: 15000, psp: 'mock', capturedAt: new Date(), ...o } });
    const evaluate = async () => qual().evaluate((await rel('sub_f')).id, { now: new Date(Date.now() + 8 * DAY) });

    it('a lost dispute on the booking payment (held by the Pay owner) rejects the referral and issues no reward', async () => {
      const code = await referrer('sub_r1', '+201000000001');
      await referee('sub_f', '+201000000010', code);
      const bookingId = await completedVisit('sub_f');
      await payment('pay_rf_lost', bookingId, { status: 'CAPTURED', disputeState: 'LOST' });
      expect(await evaluate()).toMatchObject({ result: 'REJECTED', reason: 'REFUNDED_OR_DISPUTED' });
      expect(await c.prisma.rewardLot.count()).toBe(0);
    });

    it('a clean captured payment and a won dispute are not a refund: the referral is not rejected for it', async () => {
      const code = await referrer('sub_r1', '+201000000001');
      await referee('sub_f', '+201000000010', code);
      const bookingId = await completedVisit('sub_f');
      await payment('pay_rf_ok', bookingId, { status: 'CAPTURED' });
      await payment('pay_rf_won', bookingId, { status: 'CAPTURED', disputeState: 'WON' });
      expect((await evaluate()).reason).not.toBe('REFUNDED_OR_DISPUTED');
    });

    it('a partial refund of the booking payment also rejects', async () => {
      const code = await referrer('sub_r1', '+201000000001');
      await referee('sub_f', '+201000000010', code);
      const bookingId = await completedVisit('sub_f');
      await payment('pay_rf_part', bookingId, { status: 'PARTIALLY_REFUNDED', refundedMinor: 5000 });
      expect(await evaluate()).toMatchObject({ result: 'REJECTED', reason: 'REFUNDED_OR_DISPUTED' });
    });
  });
}
