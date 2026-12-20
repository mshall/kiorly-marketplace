import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCtx, TestCtx } from './harness';
import { rawInsert } from './helpers/raw-insert';

const SQL = readFileSync(join(__dirname, '../prisma/migrations/20271231150000_waitlist_source_default_kiorly/migration.sql'), 'utf8');

/** Rename round 2: WaitlistOffer.source default and stored rows end on KIORLY; the step is batched-idempotent and touches nothing else. */
describe('waitlist source default migration', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const run = () => c.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(SQL); }, { timeout: 120_000 });
  const sources = async () => (await c.prisma.$queryRawUnsafe<Array<{ id: string; source: string }>>(`SELECT id, source FROM "WaitlistOffer" ORDER BY id`));

  it('rewrites legacy rows, keeps other values, restores the default and a second run changes nothing', async () => {
    await c.prisma.$executeRawUnsafe(`ALTER TABLE "WaitlistOffer" ALTER COLUMN "source" SET DEFAULT 'KIOREX'`);
    await rawInsert(c, 'WaitlistEntry', { id: 'we1' });
    await rawInsert(c, 'WaitlistOffer', { id: 'wo1', entryId: 'we1' }); // takes the legacy default
    await rawInsert(c, 'WaitlistOffer', { id: 'wo2', entryId: 'we1', source: 'CLINIC' });
    await rawInsert(c, 'WaitlistOffer', { id: 'wo3', entryId: 'we1', source: 'KIORLY' });
    expect((await sources()).map((r) => r.source)).toEqual(['KIOREX', 'CLINIC', 'KIORLY']);
    await run();
    expect(await sources()).toEqual([{ id: 'wo1', source: 'KIORLY' }, { id: 'wo2', source: 'CLINIC' }, { id: 'wo3', source: 'KIORLY' }]);
    await rawInsert(c, 'WaitlistOffer', { id: 'wo4', entryId: 'we1' });
    expect((await sources()).find((r) => r.id === 'wo4')!.source).toBe('KIORLY');
    const before = JSON.stringify(await sources()); await run(); expect(JSON.stringify(await sources())).toBe(before);
  });
});
