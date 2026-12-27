import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { CARE_HUB_VERTICAL_READ_FLAG, CareVisitReader } from './care-visits';
import { CareHubService } from './care-hub.service';

/**
 * W517 (25 Dec 2026), D09 wave 6 step P1 (workspace `_docs/service-separation/VERTICAL_BOOKING_MOVE_PLAN_2026-12-25.md`): the care-hub calendar reads the
 * provider-owned `VerticalBooking` ONLY through the signed `ZoneReads` port, behind a kill switch, and answers a TYPED degraded state (never an empty success,
 * never a local table read) when the owner cannot be reached. FIXTURE_TESTED (no database); the real-database proof is test/care-hub-vertical-read.int.spec.ts.
 */
const T0 = new Date('2027-03-10T09:00:00.000Z');
const range = { gte: new Date('2027-03-10T00:00:00.000Z'), lt: new Date('2027-03-11T00:00:00.000Z') };
const row = (o: Partial<Record<string, unknown>> = {}) => ({ id: 'kx_vb_1', sub: 'sub_a', dependantId: null, startsAt: T0, status: 'CONFIRMED', serviceName: 'Scaling', providerName: 'Nile Dental', ...o });
const flags = (on: boolean) => ({ isEnabled: jest.fn(async (_k: string) => on) });
function reads(findMany: jest.Mock | (() => never)) {
  const z = new ZoneReads();
  z.provide('VerticalBooking', { findMany } as never);
  return z;
}

describe('CareVisitReader (P1)', () => {
  it('reads through the port with the account in the filter and returns only that account rows', async () => {
    const findMany = jest.fn(async (_a?: unknown) => [row(), row({ id: 'kx_vb_x', sub: 'sub_other' })]);
    const r = await new CareVisitReader(flags(true) as never, reads(findMany)).read('sub_a', range);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0]).toMatchObject({ where: { sub: 'sub_a', startsAt: range, status: { in: ['HELD', 'CONFIRMED'] } } });
    expect(r.status).toBe('OK');
    expect(r.rows.map((x) => x.id)).toEqual(['kx_vb_1']); // a row of another account is never shown, whatever the owner answered
  });

  it('decodes dates that arrive as strings from the signed port', async () => {
    const r = await new CareVisitReader(flags(true) as never, reads(jest.fn(async () => [row({ startsAt: T0.toISOString() })]))).read('sub_a', range);
    expect(r.rows[0].startsAt).toBeInstanceOf(Date);
    expect(r.rows[0].startsAt.toISOString()).toBe(T0.toISOString());
  });

  it('no reader registered (the owner is not part of this deployment): UNAVAILABLE, typed, no rows', async () => {
    const r = await new CareVisitReader(flags(true) as never, new ZoneReads()).read('sub_a', range);
    expect(r).toEqual({ status: 'UNAVAILABLE', rows: [] });
  });

  it('the owner fails or times out: UNAVAILABLE, never an empty success', async () => {
    const r = await new CareVisitReader(flags(true) as never, reads(jest.fn(async () => { throw new Error('PortUnavailableError'); }))).read('sub_a', range);
    expect(r).toEqual({ status: 'UNAVAILABLE', rows: [] });
  });

  it('a malformed answer is UNAVAILABLE, not an empty list', async () => {
    for (const bad of [null, undefined, { rows: [] }, 'x', [row({ startsAt: 'not a date' })]]) {
      const r = await new CareVisitReader(flags(true) as never, reads(jest.fn(async () => bad))).read('sub_a', range);
      expect(r).toEqual({ status: 'UNAVAILABLE', rows: [] });
    }
  });

  it('kill switch OFF: the owner is not called at all, the answer is DISABLED (no local read exists to fall back to)', async () => {
    const findMany = jest.fn(async (_a?: unknown) => [row()]);
    const f = flags(false);
    const r = await new CareVisitReader(f as never, reads(findMany)).read('sub_a', range);
    expect(r).toEqual({ status: 'DISABLED', rows: [] });
    expect(findMany).not.toHaveBeenCalled();
    expect(f.isEnabled).toHaveBeenCalledWith(CARE_HUB_VERTICAL_READ_FLAG, { market: 'EG' });
  });
});

describe('CareHubService.calendar over the port (P1)', () => {
  const day = '2027-03-10';
  /** A Prisma fake that answers the other sources and THROWS if the calendar touches the vertical table directly. */
  const prisma = () => new Proxy({
    bookingIntent: { findMany: jest.fn(async () => []) }, labBooking: { findMany: jest.fn(async () => []) }, followUpReminder: { findMany: jest.fn(async () => []) }, medicationReminder: { findMany: jest.fn(async () => []) },
  } as Record<string, unknown>, { get: (t, k: string) => { if (/vertical/i.test(k)) throw new Error('direct VerticalBooking access'); return t[k]; } });
  const svc = (reader: Pick<CareVisitReader, 'read'>) => new CareHubService(prisma() as never, { assertEnabled: async () => undefined } as never, {} as never, reader as never, {} as never, {} as never);

  it('shows CARE_VISIT items from the reader and marks the answer complete', async () => {
    const out = await svc({ read: async () => ({ status: 'OK' as const, rows: [row() as never] }) }).calendar('sub_a', { from: day, to: day });
    expect(out.items.filter((i) => i.kind === 'CARE_VISIT')).toEqual([{ kind: 'CARE_VISIT', at: T0.toISOString(), title: 'Scaling · Nile Dental', status: 'CONFIRMED', link: '/care', dependantId: null }]);
    expect(out).toMatchObject({ incomplete: [], sources: { careVisits: 'OK' } });
  });

  it.each(['UNAVAILABLE', 'DISABLED'] as const)('owner %s: the calendar still answers, says care visits are missing, and invents nothing', async (status) => {
    const out = await svc({ read: async () => ({ status, rows: [] }) }).calendar('sub_a', { from: day, to: day });
    expect(out.items.some((i) => i.kind === 'CARE_VISIT')).toBe(false);
    expect(out).toMatchObject({ incomplete: ['CARE_VISIT'], sources: { careVisits: status } });
  });
});
