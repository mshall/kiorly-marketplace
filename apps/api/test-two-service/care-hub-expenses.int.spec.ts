import { createCtx, TestCtx } from '../test/harness';
import { providerPrisma } from '../test/two-service';

/**
 * AH-C1 P1 (care-hub): the patient's expenses are read from the Pay owner (the provider service) through SVC.payReads, over the signed port, against the REAL provider.
 * The payments exist only in the provider database; the marketplace database holds none. Synthetic data only.
 */
describe('care hub expenses read the Pay owner, not the marketplace database', () => {
  let c: TestCtx;
  const tok = async (sub: string, roles = ['patient'], stepUp = false) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: stepUp ? { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } : {} })}` });
  beforeAll(async () => { c = await createCtx(); }, 120_000);
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    const admin = await tok('root_1', ['super_admin'], true);
    for (const key of ['kiorly.resolution_center', 'kiorly.patient_care_hub']) await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'GCARE1', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    c.flags.invalidate();
  });

  it('totals, refunds and pending refunds come from the owner; other subjects and uncaptured payments never appear', async () => {
    const pp = providerPrisma();
    const pay = (id: string, sub: string, status: string, amountMinor: number, refundedMinor = 0) => pp.paymentIntent.create({ data: { id, sub, clinicId: 'cl1', amountMinor, refundedMinor, psp: 'mock', status, ...(status === 'CAPTURED' || status.endsWith('REFUNDED') ? { capturedAt: new Date() } : {}) } as never });
    await pay('pay_tc1', 'sub_a', 'CAPTURED', 5000);
    await pay('pay_tc2', 'sub_a', 'PARTIALLY_REFUNDED', 3000, 1000);
    await pay('pay_tc3', 'sub_a', 'FAILED', 9999);
    await pay('pay_tc4', 'sub_b', 'CAPTURED', 7777);
    await pp.refund.create({ data: { id: 'rf_tc1', paymentId: 'pay_tc2', amountMinor: 1000, reason: 'patient request', status: 'SETTLED', idempotencyKey: 'tc-rf-1', settledAt: new Date() } as never });
    await pp.refund.create({ data: { id: 'rf_tc2', paymentId: 'pay_tc1', amountMinor: 500, reason: 'patient request', status: 'REQUESTED', idempotencyKey: 'tc-rf-2' } as never });
    const e = (await c.http().get('/api/v1/me/care/expenses').set(await tok('sub_a')).expect(200)).body;
    expect(e.coverage).toBe('KIORLY_PAYMENTS_ONLY');
    expect(e.totals.EGP).toEqual({ paidMinor: 8000, refundedMinor: 1000, netMinor: 7000, pendingRefundMinor: 500 });
    expect(e.items.map((i: { id: string }) => i.id).sort()).toEqual(['pay_tc1', 'pay_tc2']);
    expect(e.items.find((i: { id: string }) => i.id === 'pay_tc2').refunds).toEqual([expect.objectContaining({ amountMinor: 1000, status: 'SETTLED' })]);
    expect(JSON.stringify(e)).not.toContain('sub_b');
    const other = (await c.http().get('/api/v1/me/care/expenses').set(await tok('sub_b')).expect(200)).body;
    expect(other.items.map((i: { id: string }) => i.id)).toEqual(['pay_tc4']);
  });
});
