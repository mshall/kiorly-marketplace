import { createCtx, seedProvider, TestCtx } from '../test/harness';

/** KDE (ADR-095): the Dental category is a view over existing dentist listings. A dentist present via Clinic is ONE row: once in general search, once in Dental. */
describe('dental category behind dental.marketplace', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const get = (path: string) => c.http().get(path);
  const ids = (r: any) => r.body.items.map((i: any) => i.id).sort();
  const unlock = () => c.flags.recordGate('TEST_FIXTURE', 'dental.marketplace', { gateId: 'DEV-ONLY-NOT-A-REAL-GATE:DENTAL', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture' });

  it('flag OFF (default): no Dental entry in care-types, the route is refused, general search is unchanged', async () => {
    await seedProvider(c, { id: 'lst_d', clinicianId: 'dr_d', nameEn: 'Dr Dina Dental', specialty: 'dentistry' });
    await seedProvider(c, { id: 'lst_s', clinicianId: 'dr_s', nameEn: 'Dr Sara Skin', specialty: 'dermatology' });
    const types = (await get('/api/v1/care-types').expect(200)).body;
    expect(types.map((t: any) => t.code)).toEqual(['DOCTORS', 'PHYSIOTHERAPY', 'HOME_NURSING']);
    expect((await get('/api/v1/search/providers?careType=DENTAL')).status).toBe(403);
    expect(ids(await get('/api/v1/search/providers').expect(200))).toEqual(['lst_d', 'lst_s']);
  });

  it('flag ON: a dentist present via Clinic appears exactly once in Dental and once in general search; others are not in Dental', async () => {
    await seedProvider(c, { id: 'lst_d', clinicianId: 'dr_d', nameEn: 'Dr Dina Dental', specialty: 'dentistry' });
    await seedProvider(c, { id: 'lst_s', clinicianId: 'dr_s', nameEn: 'Dr Sara Skin', specialty: 'dermatology' });
    await unlock();
    const types = (await get('/api/v1/care-types').expect(200)).body;
    expect(types.find((t: any) => t.code === 'DENTAL')).toMatchObject({ enabled: true, flag: 'dental.marketplace', labelEn: 'Dental', labelAr: 'الأسنان', providerCount: 1 });
    const dental = await get('/api/v1/search/providers?careType=DENTAL').expect(200);
    expect(ids(dental)).toEqual(['lst_d']);
    const general = await get('/api/v1/search/providers').expect(200);
    expect(general.body.items.filter((i: any) => i.id === 'lst_d')).toHaveLength(1);
    expect(ids(general)).toEqual(['lst_d', 'lst_s']);
    expect(await c.prisma.provider.count({ where: { specialty: 'dentistry' } })).toBe(1); // no second listing was created
  });
});
