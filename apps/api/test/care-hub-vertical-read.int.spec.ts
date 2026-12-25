import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { createCtx, TestCtx } from './harness';

/**
 * W517 (25 Dec 2026), D09 wave 6 step P1, reworked by W566 for P5 (the Marketplace has NO VerticalBooking model any more): the healthcare calendar reads vertical bookings through the owner read port only.
 * The owner is an in-memory double behind `ZoneReads.useRemote` (the same hook the failure cases already use): it answers the one operation the calendar issues (`findMany` with `sub`, a `startsAt`
 * range and a `status` list) from rows the test seeds, so there is NO local table to read and nothing to mistake for the owner. With the owner made unreachable the calendar is typed-incomplete,
 * never silently empty. The signed-wire codec is covered by the provider and service-ports contract suites (not re-proved here).
 */
describe('care hub calendar: vertical bookings through the owner read port (P1)', () => {
  let c: TestCtx;
  const tok = async (sub: string) => ({ Authorization: `Bearer ${await c.token({ sub, roles: ['patient'] })}` });
  const day = '2027-03-10';
  const zr = () => c.app.get(ZoneReads);
  type Z = { remote?: (m: string) => unknown; useRemote(r: ((m: string) => unknown) | undefined): void; readers: Map<string, unknown> };
  let resolver: Z['remote'];
  type Row = { id: string; sub: string; status: string; startsAt: Date; endsAt: Date; serviceName: string; providerName: string; dependantId: null };
  let rows: Row[] = [];
  const seed = async (id: string, sub: string, status = 'CONFIRMED', startsAt = `${day}T09:00:00.000Z`) => { rows.push({ id, sub, status, startsAt: new Date(startsAt), endsAt: new Date(new Date(startsAt).getTime() + 1_800_000), serviceName: 'Scaling', providerName: 'Nile Dental', dependantId: null }); };
  /** The owner double: the exact filter the calendar sends (sub, startsAt gte/lt, status in), ordered by startsAt, capped by take. */
  const ownerDouble = () => ({ findMany: async (a: { where: { sub: string; startsAt: { gte: Date; lt: Date }; status: { in: string[] } }; orderBy?: { startsAt: 'asc' }; take?: number }) =>
    rows.filter((r) => r.sub === a.where.sub && r.startsAt >= a.where.startsAt.gte && r.startsAt < a.where.startsAt.lt && a.where.status.in.includes(r.status)).sort((x, y) => +x.startsAt - +y.startsAt).slice(0, a.take ?? 1000) });
  const cal = async (sub: string) => (await c.http().get(`/api/v1/me/care/calendar?from=${day}&to=${day}`).set(await tok(sub)).expect(200)).body;

  beforeAll(async () => { c = await createCtx(); }, 120_000);
  beforeEach(async () => {
    await c.reset();
    const admin = { Authorization: `Bearer ${await c.token({ sub: 'root_1', roles: ['super_admin'], claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` };
    await c.http().put('/api/v1/admin/flags/kiorly.patient_care_hub/gate').set(admin).send({ gateId: 'GCARE1', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    rows = [];
    resolver = (zr() as unknown as Z).remote;
    expect(typeof resolver).toBe('function'); // the harness has the owner port wired
    expect((zr() as unknown as Z).readers.has('VerticalBooking')).toBe(false); // and the marketplace itself registers no local reader for the model
    (zr() as unknown as Z).useRemote(() => ownerDouble()); // the owner is the in-memory double for every case below
  });
  afterEach(() => (zr() as unknown as Z).useRemote(resolver));
  afterAll(async () => { await c.app.close(); });

  it('owner reachable: own HELD and CONFIRMED visits show as CARE_VISIT, other accounts and EXPIRED or RELEASED never do', async () => {
    await seed('kx_vb_a1', 'sub_a'); await seed('kx_vb_a2', 'sub_a', 'HELD', `${day}T11:00:00.000Z`); await seed('kx_vb_a3', 'sub_a', 'EXPIRED'); await seed('kx_vb_a4', 'sub_a', 'RELEASED'); await seed('kx_vb_b1', 'sub_b');
    const out = await cal('sub_a');
    expect(out.items.filter((i: any) => i.kind === 'CARE_VISIT').map((i: any) => [i.at, i.status, i.title])).toEqual([[`${day}T09:00:00.000Z`, 'CONFIRMED', 'Scaling · Nile Dental'], [`${day}T11:00:00.000Z`, 'HELD', 'Scaling · Nile Dental']]);
    expect(out).toMatchObject({ incomplete: [], sources: { careVisits: 'OK' } });
  });

  it('owner not reachable: the visit is NOT shown, and the answer says so (typed incomplete, 200); there is no local table to read', async () => {
    await seed('kx_vb_a1', 'sub_a'); // the owner holds the row; the Marketplace has no table to fall back to
    (zr() as unknown as Z).useRemote(undefined); // the owner is not part of this deployment: no reader, no remote
    const out = await cal('sub_a');
    expect(out.items.filter((i: any) => i.kind === 'CARE_VISIT')).toEqual([]);
    expect(out).toMatchObject({ incomplete: ['CARE_VISIT'], sources: { careVisits: 'UNAVAILABLE' } });
  });

  it('owner read fails: typed incomplete, the other calendar sources are unaffected', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await c.http().post('/api/v1/me/care/medicine-reminders').set(await tok('sub_a')).send({ name: 'Vitamin D', times: ['09:00'], startsOn: today }).expect(201);
    (zr() as unknown as Z).useRemote(() => ({ findMany: async () => { throw new Error('owner down'); } })); // connection refused / timeout on the signed port
    const out = (await c.http().get(`/api/v1/me/care/calendar?from=${today}&to=${today}`).set(await tok('sub_a')).expect(200)).body;
    expect(out.items.map((i: any) => i.kind)).toEqual(['MEDICINE']);
    expect(out).toMatchObject({ incomplete: ['CARE_VISIT'], sources: { careVisits: 'UNAVAILABLE' } });
  });

  it('kill switch off: the owner is not called and the answer is DISABLED; on again restores the visits', async () => {
    await seed('kx_vb_a1', 'sub_a');
    let calls = 0;
    (zr() as unknown as Z).useRemote(() => { calls++; return ownerDouble(); }); // counts every time the calendar goes to the owner
    const admin = { Authorization: `Bearer ${await c.token({ sub: 'root_1', roles: ['super_admin'], claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` };
    expect((await cal('sub_a')).sources.careVisits).toBe('OK');
    expect(calls).toBeGreaterThan(0);
    // the definition is what the platform catalogue entry registers (class MODULE, default ON, not launch-locked); the catalogue entry itself ships in the platform minor
    await c.flags.registerDefinition('w517', { key: 'kiorly.care_hub_vertical_read_owner', product: 'kiorly', class: 'MODULE', scopes: ['GLOBAL', 'MARKET'], dependsOn: [], description: 'kill switch', whenOff: 'care visits are not read' });
    await c.http().put('/api/v1/admin/flags/kiorly.care_hub_vertical_read_owner/values').set(admin).send({ scope: 'GLOBAL', value: 'OFF', reason: 'contract test', ticket: 'T-9', emergency: true }).expect(200);
    c.flags.invalidate();
    const before = calls;
    const off = await cal('sub_a');
    expect(off).toMatchObject({ incomplete: ['CARE_VISIT'], sources: { careVisits: 'DISABLED' } });
    expect(calls).toBe(before);
    await c.http().put('/api/v1/admin/flags/kiorly.care_hub_vertical_read_owner/values').set(admin).send({ scope: 'GLOBAL', value: 'ON', reason: 'restore', ticket: 'T-9' }).expect(200);
    c.flags.invalidate();
    expect(await cal('sub_a')).toMatchObject({ incomplete: [], sources: { careVisits: 'OK' } });
  });
});
