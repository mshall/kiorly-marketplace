import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCtx, TestCtx } from './harness';

const SQL = readFileSync(join(__dirname, '../prisma/migrations/20271231110000_psp_kiorly_pay_backfill/migration.sql'), 'utf8');
const TABLES = ['PaymentIntent', 'PspSettlementLine', 'PspSettlementFile', 'PaymentDispute', 'PspSetting', 'PayMatchSignal', 'PayWebhookInbox'];

/** Reconciliation of the psp backfill: legacy rows move, nothing else changes (amounts, references, other psps), a second run is a no-op, a key clash stops it, and a re-run after fixing resumes. */
describe('psp kiorly_pay backfill (reconciliation)', () => {
  let c: TestCtx; let n = 0;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  type Col = { column_name: string; data_type: string };
  async function insert(table: string, psp: string, extra: Record<string, string | number> = {}) {
    const cols = await c.prisma.$queryRawUnsafe<Col[]>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL`, table);
    const names: string[] = [], vals: string[] = [];
    for (const col of cols) {
      const v = col.column_name === 'psp' ? `'${psp}'` : extra[col.column_name] !== undefined ? (typeof extra[col.column_name] === 'number' ? String(extra[col.column_name]) : `'${extra[col.column_name]}'`)
        : /int|numeric|bigint/.test(col.data_type) ? (/mount|inor/i.test(col.column_name) ? '12345' : '1')
        : /timestamp|date/.test(col.data_type) ? 'now()' : col.data_type === 'jsonb' ? `'{}'::jsonb` : col.data_type === 'boolean' ? 'false' : `'v${++n}_${col.column_name}'`;
      names.push(`"${col.column_name}"`); vals.push(v);
    }
    await c.prisma.$executeRawUnsafe(`INSERT INTO "${table}" (${names.join(',')}) VALUES (${vals.join(',')})`);
  }
  const amounts = async () => { const out: Record<string, unknown> = {}; for (const t of TABLES) { const cols = await c.prisma.$queryRawUnsafe<Array<{ column_name: string }>>(`SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND data_type IN ('integer','bigint','numeric') `, t); for (const { column_name } of cols) out[`${t}.${column_name}`] = (await c.prisma.$queryRawUnsafe<Array<{ s: unknown }>>(`SELECT COALESCE(SUM("${column_name}"),0)::text AS s FROM "${t}"`))[0]!.s; } return out; };
  const counts = async (psp: string) => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, Number((await c.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${t}" WHERE psp = $1`, psp))[0]!.n)])));
  const run = () => c.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(SQL.replace(/^SET LOCAL.*$/m, '')); }, { timeout: 60_000 });

  it('moves legacy rows in all 7 tables, leaves other psps and every amount untouched, and a second run changes nothing', async () => {
    await insert('PaymentIntent', 'kiorex_pay', { id: 'pi_k' }); await insert('PaymentIntent', 'paymob', { id: 'pi_p' });
    for (const t of TABLES.filter((x) => x !== 'PaymentIntent')) { const fk: Record<string, string> = t === 'PaymentDispute' ? { paymentId: 'pi_k' } : {}; await insert(t, 'kiorex_pay', fk); await insert(t, 'paymob', t === 'PaymentDispute' ? { paymentId: 'pi_p' } : {}); }
    const before = await amounts();
    await run();
    expect(await counts('kiorex_pay')).toEqual(Object.fromEntries(TABLES.map((t) => [t, 0])));
    expect(await counts('kiorly_pay')).toEqual(Object.fromEntries(TABLES.map((t) => [t, 1])));
    expect(await counts('paymob')).toEqual(Object.fromEntries(TABLES.map((t) => [t, 1])));
    expect(await amounts()).toEqual(before);
    await run();
    expect(await counts('kiorly_pay')).toEqual(Object.fromEntries(TABLES.map((t) => [t, 1])));
    expect(await amounts()).toEqual(before);
  });

  it('rewrites the psp embedded in the match dedupe key and nothing else in it', async () => {
    await insert('PayMatchSignal', 'kiorex_pay', { dedupeKey: 'ipn:kiorex_pay:ref_9:CAPTURED' });
    await insert('PayMatchSignal', 'paymob', { dedupeKey: 'ipn:paymob:ref_8:CAPTURED' });
    await run();
    const keys = (await c.prisma.$queryRawUnsafe<Array<{ k: string }>>(`SELECT "dedupeKey" AS k FROM "PayMatchSignal" ORDER BY 1`)).map((r) => r.k);
    expect(keys).toEqual(['ipn:kiorly_pay:ref_9:CAPTURED', 'ipn:paymob:ref_8:CAPTURED']);
  });

  it('a clash with an existing new-value row stops the whole migration (nothing half applied), and it resumes after the clash is resolved', async () => {
    await insert('PspSetting', 'kiorex_pay', { market: '*' });
    await insert('PspSetting', 'kiorly_pay', { market: '*' });
    await insert('PayWebhookInbox', 'kiorex_pay');
    await expect(run()).rejects.toThrow(/holds both the legacy and the new psp value/);
    expect(await counts('kiorex_pay')).toMatchObject({ PspSetting: 1, PayWebhookInbox: 1 }); // rolled back as one transaction
    await c.prisma.$executeRawUnsafe(`DELETE FROM "PspSetting" WHERE psp = 'kiorex_pay'`); // the operator reconciles the clash
    await run();
    expect(await counts('kiorex_pay')).toMatchObject({ PspSetting: 0, PayWebhookInbox: 0 });
    expect(await counts('kiorly_pay')).toMatchObject({ PspSetting: 1, PayWebhookInbox: 1 });
  });

  it('more rows than one batch are all converted (batches of 5000 loop until none are left)', async () => {
    await c.prisma.$executeRawUnsafe(`INSERT INTO "PspSetting"(psp, market, settings, "updatedBy", "updatedAt") SELECT 'kiorex_pay', 'm' || g, '{}', 't', now() FROM generate_series(1, 5200) g`);
    await run();
    expect(await counts('kiorex_pay')).toMatchObject({ PspSetting: 0 });
    expect(await counts('kiorly_pay')).toMatchObject({ PspSetting: 5200 });
  });
});
