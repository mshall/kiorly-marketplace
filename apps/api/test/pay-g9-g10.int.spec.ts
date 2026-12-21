import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService, PspConfigService } from '@kiorly/platform/pay/pay-public';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { resolveSettings } from '@kiorly/platform/pay/psp-config';
import { PayUnifiedService } from '@kiorly/platform/pay/pay-unified.service';

/** WS2: G10 deposit checkout through the unified routing order, G9 capture at booking confirmation. Both behind default-off flags. */
describe('Kiorly Pay G9 and G10', () => {
  let c: TestCtx;
  const flush = async () => { for (let i = 0; i < 3; i++) await c.get(OutboxService).processBatch(200); };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_DEPOSIT_ROUTING; delete process.env.KX_PAY_CAPTURE_ON_CONFIRM; await c.close(); });
  beforeEach(async () => { await c.reset(); jest.restoreAllMocks(); });
  const twoPsps = () => jest.spyOn(c.get(PspConfigService), 'candidates').mockResolvedValue([{ psp: 'paymob', settings: resolveSettings('paymob', 'EG') }, { psp: 'fawry', settings: resolveSettings('fawry', 'EG') }]);
  const deposit = (bookingId: string) => c.get(PayService).createDepositIntent({ bookingId, sub: 'sub_x', clinicId: 'cl_1', amountMinor: 15000, currency: 'EGP' });

  it('G10: with KX_PAY_DEPOSIT_ROUTING the organisation preference orders the deposit PSPs; off, the platform order stands', async () => {
    twoPsps();
    await c.get(PayUnifiedService).setOrgPreference('cl_1', { order: ['fawry', 'paymob'] }, 'super_1');
    delete process.env.KX_PAY_DEPOSIT_ROUTING;
    expect((await deposit('bk_off')).psp).toBe('paymob');
    process.env.KX_PAY_DEPOSIT_ROUTING = 'true';
    expect((await deposit('bk_on')).psp).toBe('fawry');
    await c.get(PayUnifiedService).setOrgPreference('cl_1', { order: ['paymob'], blocked: ['fawry'] }, 'super_1');
    expect((await deposit('bk_blocked')).psp).toBe('paymob'); // a blocked PSP is never offered
  });

  it('G9: a confirmed booking queues ONE capture of its authorised deposit; off, nothing happens', async () => {
    const p = await deposit('bk_auth');
    const ev = JSON.stringify({ eventId: 'auth1', type: 'payment.authorized', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(ev)).send(ev).expect(200);
    delete process.env.KX_PAY_CAPTURE_ON_CONFIRM;
    expect(await c.get(PayService).captureOnConfirmation('bk_auth')).toBe('OFF');
    process.env.KX_PAY_CAPTURE_ON_CONFIRM = 'true';
    expect(await c.get(PayService).captureOnConfirmation('bk_auth')).toBe('QUEUED');
    expect(await c.get(PayService).captureOnConfirmation('bk_auth')).toBe('QUEUED'); // a second confirmation event
    await flush();
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.capture_requested', resourceId: p.id } })).toBe(1);
    expect(await c.get(PayService).captureOnConfirmation('bk_none')).toBe('NOTHING_TO_CAPTURE');
  });
});
