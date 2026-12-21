import { createCtx, TestCtx } from './harness';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { postLedgerTx } from '@kiorly/platform/pay/pay-ledger';
import { capture, release } from '@kiorly/platform/pay/ledger';
import { stepUp } from './pay-orchestration-fixtures';

/** WS2: payout lifecycle with a simulated payout-file rail (G3) and dispute intake (G8). SIMULATED: no bank or provider is contacted. */
describe('Kiorly Pay payouts (KX_PAY_PAYOUT_LIFECYCLE) and dispute intake', () => {
  let c: TestCtx;
  const fin = (s: string) => c.as(s, { roles: ['ops_admin'] });
  const bal = async (account: string) => { const r = (await c.prisma.ledgerEntry.aggregate({ where: { account }, _sum: { debitMinor: true, creditMinor: true } }))._sum; return (r.creditMinor ?? 0) - (r.debitMinor ?? 0); };
  const released = async (id: string, n: number) => {
    await c.prisma.paymentIntent.create({ data: { id, clinicId: 'cl_9', amountMinor: n, currency: 'EGP', psp: 'paymob', pspRef: `r_${id}`, status: 'CAPTURED', capturedAt: new Date(), releasedAt: new Date(), releaseKind: 'COMPLETED' } });
    // Under full-suite lock contention the default 5s interactive timeout expires mid-commit (CI flake).
    await c.prisma.$transaction(
      async (tx) => {
        await postLedgerTx(tx, { key: `capture:${id}`, kind: 'CAPTURE', postings: capture('cl_9', n), paymentId: id });
        await postLedgerTx(tx, { key: `release:${id}`, kind: 'RELEASE', postings: release('cl_9', n), paymentId: id });
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
  };
  beforeAll(async () => { process.env.KX_PAY_PAYOUT_LIFECYCLE = 'true'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_PAYOUT_LIFECYCLE; await c.close(); });
  beforeEach(async () => { await c.reset(); });

  it('REQUESTED -> APPROVED -> SUBMITTED -> CONFIRMED -> RECONCILED with two people, a beneficiary reference, and the ledger moving only when money moves', async () => {
    await released('pay_p1', 10000); await released('pay_p2', 5000);
    const run = await c.get(PayService).runPayouts(new Date('2026-12-06T06:00:00Z'));
    expect(run.payouts).toHaveLength(1);
    const po = await c.prisma.payout.findFirstOrThrow();
    expect(po).toMatchObject({ status: 'REQUESTED', amountMinor: 15000 });
    expect(await bal('PAYABLE:cl_9')).toBe(15000); // nothing posted at request
    const B = '/api/v1/admin/payments/payouts';
    await c.http().post(`${B}/${po.id}/approve`).set(await stepUp(c, 'fin_a', ['ops_admin'])).send({ beneficiaryRef: 'EG12345' }).expect(400); // an account number is refused
    await c.http().post(`${B}/${po.id}/approve`).set(await stepUp(c, 'fin_a', ['ops_admin'])).send({ beneficiaryRef: 'ben_cl9_main' }).expect(200);
    // FINAL-015: batches is @StepUp (financialMutations); maker-checker 403 still after fresh MFA
    await c.http().post(`${B}/batches`).set(await stepUp(c, 'fin_a', ['ops_admin'])).send({ payoutIds: [po.id] }).expect(403); // the approver cannot submit
    const batch = await c.http().post(`${B}/batches`).set(await stepUp(c, 'fin_b', ['ops_admin'])).send({ payoutIds: [po.id] }).expect(201);
    expect(batch.body.file.content).toContain('ben_cl9_main'); expect(batch.body.file.content).toContain(',EGP,15000');
    await c.http().post(`${B}/batches`).set(await stepUp(c, 'fin_b', ['ops_admin'])).send({ payoutIds: [po.id] }).expect(409); // never in two batches
    expect(await bal('PAYABLE:cl_9')).toBe(0); expect(await bal('PAYOUT_IN_TRANSIT')).toBe(15000);
    expect(await c.prisma.outboxEvent.count({ where: { type: 'kiorly.payout_recorded' } })).toBe(0); // SUBMITTED is not receipt: the clinic is not told yet
    await c.http().post(`${B}/${po.id}/confirm`).set(await fin('fin_b')).send({ evidenceRef: 'stmt:2026-12-07:line-14' }).expect(200);
    expect(await bal('PAYOUT_IN_TRANSIT')).toBe(0);
    expect(await c.prisma.outboxEvent.count({ where: { type: 'kiorly.payout_recorded' } })).toBe(1);
    await c.http().post(`${B}/${po.id}/reconciled`).set(await fin('fin_b')).expect(200);
    await c.http().post(`${B}/${po.id}/confirm`).set(await fin('fin_b')).send({ evidenceRef: 'again-1' }).expect(409);
    const g = await c.prisma.ledgerEntry.groupBy({ by: ['currency'], _sum: { debitMinor: true, creditMinor: true } });
    for (const x of g) expect(x._sum.debitMinor).toBe(x._sum.creditMinor);
  });

  it('a payout returned by the bank is owed again; a failed request frees its deposits for the next run', async () => {
    await released('pay_r1', 7000);
    await c.get(PayService).runPayouts(new Date('2026-12-06T06:00:00Z'));
    const po = await c.prisma.payout.findFirstOrThrow();
    const B = '/api/v1/admin/payments/payouts';
    await c.http().post(`${B}/${po.id}/approve`).set(await stepUp(c, 'fin_a', ['ops_admin'])).send({ beneficiaryRef: 'ben_cl9_main' }).expect(200);
    await c.http().post(`${B}/batches`).set(await stepUp(c, 'fin_b', ['ops_admin'])).send({ payoutIds: [po.id] }).expect(201);
    await c.http().post(`${B}/${po.id}/confirm`).set(await fin('fin_b')).send({ evidenceRef: 'stmt:line-1' }).expect(200);
    await c.http().post(`${B}/${po.id}/returned`).set(await fin('fin_b')).send({ code: 'ACCOUNT_CLOSED' }).expect(200);
    expect(await bal('PAYABLE:cl_9')).toBe(7000); expect(await bal('PAYOUT_IN_TRANSIT')).toBe(0);
    await released('pay_r2', 3000);
    await c.get(PayService).runPayouts(new Date('2026-12-13T06:00:00Z'));
    const po2 = await c.prisma.payout.findFirstOrThrow({ where: { NOT: { id: po.id } } });
    await c.http().post(`${B}/${po2.id}/failed`).set(await fin('fin_a')).send({ code: 'HOLD' }).expect(200);
    expect(await c.prisma.paymentIntent.count({ where: { id: 'pay_r2', payoutId: null } })).toBe(1);
  });

  it('G8: dispute intake records its source, evidence once, liability, and the evidence deadline list', async () => {
    await c.prisma.paymentIntent.create({ data: { id: 'pay_d1', clinicId: 'cl_9', amountMinor: 9000, currency: 'EGP', psp: 'paymob', pspRef: 'r_d1', status: 'CAPTURED', capturedAt: new Date() } });
    const ops = await fin('fin_a');
    await c.http().post('/api/v1/admin/payments/pay_d1/dispute').set(ops).send({ state: 'OPEN', reference: 'cb-001', evidenceDueAt: new Date(Date.now() + 86400_000).toISOString() }).expect(200);
    const d = await c.prisma.paymentDispute.findFirstOrThrow();
    expect(d).toMatchObject({ source: 'MANUAL', liability: 'UNDECIDED' });
    expect((await c.http().get('/api/v1/admin/payments/disputes-due').set(ops).expect(200)).body).toHaveLength(1);
    await c.http().post(`/api/v1/admin/payments/disputes/${d.id}/evidence`).set(ops).send({ evidenceRef: 'docs:cb-001-pack' }).expect(200);
    await c.http().post(`/api/v1/admin/payments/disputes/${d.id}/evidence`).set(ops).send({ evidenceRef: 'docs:again' }).expect(409);
    await c.http().post(`/api/v1/admin/payments/disputes/${d.id}/liability`).set(await stepUp(c, 'fin_a', ['ops_admin'])).send({ liability: 'MERCHANT' }).expect(200);
    expect((await c.http().get('/api/v1/admin/payments/disputes-due').set(ops).expect(200)).body).toHaveLength(0);
  });
});
