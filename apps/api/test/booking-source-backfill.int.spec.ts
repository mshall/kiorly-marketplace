import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCtx, TestCtx } from './harness';
import { rawInsert } from './helpers/raw-insert';

const SQL = readFileSync(join(__dirname, '../prisma/migrations/20271231160000_booking_source_kiorly/migration.sql'), 'utf8');

/** Libs hard cutover: the marketplace booking source moves from the legacy spelling to KIORLY_MARKETPLACE in storage; additive, idempotent, a clash stops it. */
describe('booking source backfill (contracts 2.0.0)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const run = () => c.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(SQL); }, { timeout: 120_000 });
  const rules = () => c.prisma.$queryRawUnsafe<Array<{ ruleKey: string; bookingSource: string }>>(`SELECT "ruleKey", "bookingSource" FROM "MarketplaceCommissionRule" ORDER BY id`);

  it('rewrites the rule source and key segment, leaves other sources alone, and a second run changes nothing', async () => {
    await rawInsert(c, 'MarketplaceCommissionRule', { id: 'mcr1', ruleKey: 'EG:CLINIC_IN_PERSON:KIOREX_MARKETPLACE:ANY', bookingSource: 'KIOREX_MARKETPLACE' });
    await rawInsert(c, 'MarketplaceCommissionRule', { id: 'mcr2', ruleKey: 'EG:CLINIC_IN_PERSON:KIORLY_DIRECT:ANY', bookingSource: 'KIORLY_DIRECT' });
    await run();
    expect(await rules()).toEqual([
      { ruleKey: 'EG:CLINIC_IN_PERSON:KIORLY_MARKETPLACE:ANY', bookingSource: 'KIORLY_MARKETPLACE' },
      { ruleKey: 'EG:CLINIC_IN_PERSON:KIORLY_DIRECT:ANY', bookingSource: 'KIORLY_DIRECT' },
    ]);
    const before = JSON.stringify(await rules());
    await run();
    expect(JSON.stringify(await rules())).toBe(before);
  });

  it('a rule that exists under both spellings stops the migration and rolls back', async () => {
    await rawInsert(c, 'MarketplaceCommissionRule', { id: 'mcr1', ruleKey: 'EG:CLINIC_IN_PERSON:KIOREX_MARKETPLACE:ANY', bookingSource: 'KIOREX_MARKETPLACE' });
    await rawInsert(c, 'MarketplaceCommissionRule', { id: 'mcr2', ruleKey: 'EG:CLINIC_IN_PERSON:KIORLY_MARKETPLACE:ANY', bookingSource: 'KIORLY_MARKETPLACE' });
    await expect(run()).rejects.toThrow(/holds both spellings|holds both/);
    expect((await rules()).map((r) => r.bookingSource)).toEqual(['KIOREX_MARKETPLACE', 'KIORLY_MARKETPLACE']);
  });
});
