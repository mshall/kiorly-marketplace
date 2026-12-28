import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CareHubService } from './care-hub.service';

/**
 * Q-217 (DS-5f verification): the healthcare calendar read the PROVIDER-owned BookingIntent and LabBooking rows from this service's own database through a
 * `const p = this.prisma` alias, which the gating boundary scan does not see (hidden-reach-report R2, error). Behind the default-OFF switch
 * SEPARATION_CARE_HUB_CALENDAR_OWNER_READS it reads them through the owner read ports (BOOKING_INTENT_READS, PROVIDER_OWNED_READS); OFF keeps the legacy local read.
 */
const SWITCH = 'SEPARATION_CARE_HUB_CALENDAR_OWNER_READS';
const day = '2027-03-10';
const T0 = new Date(`${day}T09:00:00.000Z`);
const booking = { id: 'bk_1', sub: 'sub_a', dependantId: null, startsAt: T0, status: 'CONFIRMED' };
const lab = { id: 'lb_1', sub: 'sub_a', slotStartsAt: T0, status: 'PAID' };

type Make = new (...a: unknown[]) => CareHubService;
const flags = { assertEnabled: async () => undefined };
const reader = { read: async () => ({ status: 'OK' as const, rows: [] }) };

/** Local delegates answer the fixture rows; `strict` makes any touch of the provider-owned delegates throw. */
const prisma = (strict: boolean) => {
  const local = { bookingIntent: { findMany: jest.fn(async () => [booking]) }, labBooking: { findMany: jest.fn(async () => [lab]) } };
  const db = { ...local, followUpReminder: { findMany: jest.fn(async () => []) }, medicationReminder: { findMany: jest.fn(async () => []) } } as Record<string, unknown>;
  return { local, db: new Proxy(db, { get: (t, k: string) => { if (strict && k in local) throw new Error(`direct ${k} access`); return t[k]; } }) };
};
const ports = () => ({ bookingReads: { findMany: jest.fn(async () => [booking]) }, providerOwned: { labBooking: { findMany: jest.fn(async () => [lab]) } } });
const svc = (db: unknown, p?: ReturnType<typeof ports>) => new (CareHubService as unknown as Make)(db, flags, {}, reader, {}, {}, p?.bookingReads, p?.providerOwned);

describe('Q-217 care-hub calendar: provider-owned bookings through the owner read ports (default OFF)', () => {
  const saved = process.env[SWITCH];
  afterEach(() => { if (saved === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = saved; });

  it.each([undefined, '', 'false', '1', 'yes', 'on'])('switch %p (OFF): the legacy local read is unchanged and the ports are not called', async (v) => {
    if (v === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = v;
    const { local, db } = prisma(false);
    const p = ports();
    const out = await svc(db, p).calendar('sub_a', { from: day, to: day });
    expect(local.bookingIntent.findMany).toHaveBeenCalledTimes(1);
    expect(local.labBooking.findMany).toHaveBeenCalledTimes(1);
    expect(p.bookingReads.findMany).not.toHaveBeenCalled();
    expect(p.providerOwned.labBooking.findMany).not.toHaveBeenCalled();
    expect(out.items.map((i) => i.kind)).toEqual(['APPOINTMENT', 'LAB_VISIT']);
  });

  it.each(['true', ' TRUE '])('switch %p (ON): both reads go through the ports with the same arguments, never the local delegates, and the answer is identical', async (v) => {
    delete process.env[SWITCH];
    const legacy = prisma(false);
    const before = await svc(legacy.db, ports()).calendar('sub_a', { from: day, to: day });
    process.env[SWITCH] = v;
    const p = ports();
    const after = await svc(prisma(true).db, p).calendar('sub_a', { from: day, to: day });
    expect(p.bookingReads.findMany.mock.calls).toEqual(legacy.local.bookingIntent.findMany.mock.calls);
    expect(p.providerOwned.labBooking.findMany.mock.calls).toEqual(legacy.local.labBooking.findMany.mock.calls);
    expect(after).toEqual(before);
  });

  it('switch ON with a port that is not bound: typed 503, no local fallback', async () => {
    process.env[SWITCH] = 'true';
    for (const p of [undefined, { ...ports(), providerOwned: undefined }, { ...ports(), bookingReads: undefined }]) {
      await expect(svc(prisma(true).db, p as never).calendar('sub_a', { from: day, to: day })).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    }
  });

  it('owner port errors propagate when ON (no local fallback, nothing invented)', async () => {
    process.env[SWITCH] = 'true';
    const p = ports();
    p.bookingReads.findMany.mockRejectedValueOnce(new Error('owner down'));
    await expect(svc(prisma(true).db, p).calendar('sub_a', { from: day, to: day })).rejects.toThrow('owner down');
  });
});

describe('Q-217 static guard: care-hub.service.ts reaches the provider-owned booking delegates only inside the legacy OFF-path method', () => {
  const text = readFileSync(join(__dirname, 'care-hub.service.ts'), 'utf8');
  const LEGACY = /\/\/ BEGIN legacy-local-calendar-reads[\s\S]*?\/\/ END legacy-local-calendar-reads/g;
  const aliases = (src: string) => ['prisma', 'tx', 'db', 'client', 'trx', ...[...src.matchAll(/\b(?:const|let|var)\s+(\w+)\s*(?::[^=;\n]+)?=\s*(?:this\.)?prisma\b/g)].map((m) => m[1])];
  const reaches = (src: string) => [...src.matchAll(new RegExp(`(?<![\\w$])(?:this\\.)?(?:${aliases(src).join('|')})\\.(bookingIntent|labBooking)\\b`, 'g'))].map((m) => m[0]);

  it('the legacy block exists exactly once (it is deleted in the contract step, together with the switch)', () => {
    expect(text.match(LEGACY)?.length).toBe(1);
  });

  it('outside the legacy block there is no Prisma-client reach of bookingIntent or labBooking', () => {
    expect(reaches(text.replace(LEGACY, ''))).toEqual([]);
  });
});
