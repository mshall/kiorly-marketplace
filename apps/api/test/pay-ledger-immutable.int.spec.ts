import { createCtx, TestCtx } from './harness';
import { postLedgerTx, reverseLedgerTx } from '@kiorly/platform/pay/pay-ledger';

/** Kiorly Pay WS2, mandate section 19 / gap G16 (P0): the Kiorex Pay ledger is append-only at the database and balances per currency. */
describe('Kiorly Pay ledger is append-only (G16)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const post = (key: string, currency = 'EGP', n = 1000) => c.prisma.$transaction((tx) => postLedgerTx(tx, { key, kind: 'TEST', currency, postings: [{ account: 'PSP_CLEARING', debit: n, credit: 0 }, { account: 'HELD:cl_1', debit: 0, credit: n }] }));

  it('refuses UPDATE and DELETE of ledger transactions and entries', async () => {
    await post('t1');
    const tx = await c.prisma.ledgerTx.findUniqueOrThrow({ where: { idempotencyKey: 't1' }, include: { entries: true } });
    await expect(c.prisma.ledgerEntry.update({ where: { id: tx.entries[0].id }, data: { debitMinor: 1 } })).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    await expect(c.prisma.ledgerEntry.delete({ where: { id: tx.entries[0].id } })).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    await expect(c.prisma.ledgerTx.update({ where: { id: tx.id }, data: { memo: 'edited' } })).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    await expect(c.prisma.$executeRawUnsafe(`DELETE FROM "LedgerTx" WHERE id = '${tx.id}'`)).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "LedgerEntry" SET "creditMinor" = 0`)).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    expect(await c.prisma.ledgerEntry.count()).toBe(2);
  });

  it('the demo purge switch only frees demo-keyed rows, and only inside its own transaction', async () => {
    await post('demo:t1'); await post('real:t2');
    await expect(c.prisma.$executeRawUnsafe(`DELETE FROM "LedgerTx" WHERE "idempotencyKey" = 'demo:t1'`)).rejects.toThrow(/LEDGER_APPEND_ONLY/); // switch not set
    await expect(c.prisma.$transaction([c.prisma.$executeRawUnsafe(`SET LOCAL kiorly.ledger_demo_purge = 'on'`), c.prisma.$executeRawUnsafe(`DELETE FROM "LedgerEntry"`)])).rejects.toThrow(/LEDGER_APPEND_ONLY/); // a real row is in the set
    await c.prisma.$transaction([
      c.prisma.$executeRawUnsafe(`SET LOCAL kiorly.ledger_demo_purge = 'on'`),
      c.prisma.$executeRawUnsafe(`DELETE FROM "LedgerEntry" WHERE "txId" IN (SELECT id FROM "LedgerTx" WHERE "idempotencyKey" LIKE 'demo:%')`),
      c.prisma.$executeRawUnsafe(`DELETE FROM "LedgerTx" WHERE "idempotencyKey" LIKE 'demo:%'`),
    ]);
    expect((await c.prisma.ledgerTx.findMany()).map((t) => t.idempotencyKey)).toEqual(['real:t2']);
    await expect(c.prisma.$executeRawUnsafe(`DELETE FROM "LedgerTx" WHERE "idempotencyKey" = 'real:t2'`)).rejects.toThrow(/LEDGER_APPEND_ONLY/); // SET LOCAL ended with its transaction
  });

  it('a correction is a reversal: the original stays, the reversal is idempotent and nets the accounts to zero', async () => {
    await post('t1', 'EGP', 2500);
    expect(await c.prisma.$transaction((tx) => reverseLedgerTx(tx, 't1', 'posted to the wrong clinic'))).toBe(true);
    expect(await c.prisma.$transaction((tx) => reverseLedgerTx(tx, 't1', 'again'))).toBe(false);
    const sums = await c.prisma.ledgerEntry.groupBy({ by: ['account'], _sum: { debitMinor: true, creditMinor: true } });
    for (const s of sums) expect((s._sum.debitMinor ?? 0) - (s._sum.creditMinor ?? 0)).toBe(0);
    expect(await c.prisma.ledgerTx.count()).toBe(2);
    expect((await c.prisma.ledgerTx.findUniqueOrThrow({ where: { idempotencyKey: 'reversal:t1' } })).kind).toBe('REVERSAL:TEST');
  });

  it('balances per currency: debit in EGP against credit in SAR is refused', async () => {
    await expect(c.prisma.ledgerTx.create({ data: { idempotencyKey: 'fx', kind: 'X', entries: { create: [{ account: 'a', debitMinor: 100, currency: 'EGP' }, { account: 'b', creditMinor: 100, currency: 'SAR' }] } } })).rejects.toThrow(/unbalanced in/);
    await post('sar', 'SAR');
    expect(new Set((await c.prisma.ledgerEntry.findMany()).map((e) => e.currency))).toEqual(new Set(['SAR']));
  });

  it('a posting for a payment takes the payment currency', async () => {
    await c.prisma.paymentIntent.create({ data: { id: 'pay_sar1', clinicId: 'cl_1', amountMinor: 500, currency: 'SAR', psp: 'paymob' } });
    await c.prisma.$transaction((tx) => postLedgerTx(tx, { key: 'k', kind: 'CAPTURE', paymentId: 'pay_sar1', postings: [{ account: 'PSP_CLEARING', debit: 500, credit: 0 }, { account: 'HELD:cl_1', debit: 0, credit: 500 }] }));
    expect((await c.prisma.ledgerEntry.findMany()).every((e) => e.currency === 'SAR')).toBe(true);
  });
});
