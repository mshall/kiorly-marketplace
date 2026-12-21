import { createCtx, TestCtx } from './harness';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';

/** E32 wiring: bank statement feed into the existing settlement import (FIXTURE_TESTED). Off = nothing; on = incoming lines become PAYOUT settlement lines, idempotent. */
describe('bank feed wiring (KX_WIRE_BANK_FEED)', () => {
  let c: TestCtx; let svc: ProvidersService; let ops: { Authorization: string };
  const URL = '/api/v1/admin/payments/settlement/bank-feed';
  const body = { psp: 'paymob', accountRef: 'ACC-TEST-1', from: '2026-11-30', to: '2026-12-01' };
  beforeAll(async () => { c = await createCtx(); svc = c.get(ProvidersService); ops = await c.as('ops_bank', { roles: ['ops_admin'] }); });
  afterAll(async () => { delete process.env.KX_WIRE_BANK_FEED; await c.close(); });
  beforeEach(async () => { delete process.env.KX_WIRE_BANK_FEED; svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging' } as never, doc: null }); await c.prisma.providerAudit.deleteMany({}); });

  it('flag OFF (default): refused, the provider layer is not called, no settlement lines; the file import path is untouched', async () => {
    expect((await c.http().post(URL).set(ops).send(body).expect(400)).body.code).toBe('WIRING_OFF');
    expect(await c.prisma.providerAudit.count()).toBe(0);
    const csv = 'reference,type,amount,date,currency,payoutid,status\nREF-X1,payout,10.00,2026-12-01,EGP,PO-X1,paid\n';
    expect((await c.http().post('/api/v1/admin/payments/settlement/import').set(ops).send({ psp: 'paymob', filename: 's.csv', content: csv }).expect(200)).body).toMatchObject({ imported: 1, duplicate: false });
  });

  it('wiring ON but family OFF: refused by the provider layer, nothing imported', async () => {
    process.env.KX_WIRE_BANK_FEED = 'true';
    const before = await c.prisma.pspSettlementLine.count();
    const r = await c.http().post(URL).set(ops).send(body); expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await c.prisma.pspSettlementLine.count()).toBe(before);
  });

  it('wiring ON and family ON (fixture): credits import as PAYOUT lines, debits are ignored, a repeat is a duplicate, provenance is SIMULATED', async () => {
    process.env.KX_WIRE_BANK_FEED = 'true';
    svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging', PROVIDERS_BANK_FEED_ENABLED: '1' } as never, doc: null });
    const before = await c.prisma.pspSettlementLine.count({ where: { kind: 'PAYOUT' } });
    const r1 = (await c.http().post(URL).set(ops).send(body).expect(200)).body;
    expect(r1).toMatchObject({ duplicate: false, provenance: 'SIMULATED' }); expect(r1.imported).toBeGreaterThanOrEqual(1);
    expect(await c.prisma.pspSettlementLine.count({ where: { kind: 'PAYOUT' } })).toBe(before + r1.imported);
    const line = await c.prisma.pspSettlementLine.findFirstOrThrow({ where: { pspRef: 'fx-1' } }); expect(line).toMatchObject({ kind: 'PAYOUT', amountMinor: 150000, currency: 'EGP' });
    const r2 = (await c.http().post(URL).set(ops).send(body).expect(200)).body; expect(r2).toMatchObject({ duplicate: true, imported: 0 });
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.bank_feed_ingested' } })).toBe(2);
    await c.http().post(URL).set(await c.as('sub_amira')).send(body).expect(403);
  });
});
