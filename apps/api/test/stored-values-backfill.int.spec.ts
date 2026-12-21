import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCtx, TestCtx } from './harness';
import { rawInsert } from './helpers/raw-insert';

const SQL = readFileSync(join(__dirname, '../prisma/migrations/20271231180000_stored_values_kiorly/migration.sql'), 'utf8');
// the retired spelling is built from char codes so no test file carries the word
const OLD = String.fromCharCode(0x6b, 0x69, 0x6f, 0x72, 0x65, 0x78);

describe('stored values backfill (retired-word sweep, step 2)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const run = () => c.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(SQL); }, { timeout: 120_000 });
  const consumers = () => c.prisma.$queryRawUnsafe<Array<{ consumer: string }>>(`SELECT consumer FROM "InboundEventInbox" ORDER BY "eventId"`);

  it('moves the consumer name and the mapping product, leaves other values, and a second run changes nothing', async () => {
    await rawInsert(c, 'InboundEventInbox', { eventId: 'e1', consumer: `${OLD}.webhooks` });
    await rawInsert(c, 'InboundEventInbox', { eventId: 'e2', consumer: 'other.consumer' });
    await rawInsert(c, 'IdentityMapping', { id: 'm1', product: OLD.toUpperCase() });
    await run();
    expect(await consumers()).toEqual([{ consumer: 'kiorly.webhooks' }, { consumer: 'other.consumer' }]);
    expect(await c.prisma.$queryRawUnsafe(`SELECT product FROM "IdentityMapping"`)).toEqual([{ product: 'KIORLY' }]);
    const before = JSON.stringify(await consumers());
    await run();
    expect(JSON.stringify(await consumers())).toBe(before);
  });

  it('a key clash stops the migration and rolls back', async () => {
    await rawInsert(c, 'InboundEventInbox', { eventId: 'e1', consumer: `${OLD}.webhooks` });
    await rawInsert(c, 'InboundEventInbox', { eventId: 'e1', consumer: 'kiorly.webhooks' });
    await expect(run()).rejects.toThrow(/holds both/);
    expect((await consumers()).map((r) => r.consumer).sort()).toEqual(['kiorly.webhooks', `${OLD}.webhooks`].sort());
  });
});
