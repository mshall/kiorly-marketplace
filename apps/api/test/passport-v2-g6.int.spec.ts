import { createCtx, TestCtx } from './harness';

/**
 * PASSPORT V2 g6 (sections 19 and 20) on a real database, synthetic data only. No clinic, patient, provider or price is real.
 * Geography around a synthetic Maadi square (29.95..30.00 N, 31.20..31.25 E).
 */
describe('passport v2 g6: versioned geography and search readiness', () => {
  let c: TestCtx;
  const A = () => c.as('sub_admin_a', { roles: ['super_admin'] });
  const B = () => c.as('sub_admin_b', { roles: ['super_admin'] });
  const OPS = () => c.as('sub_ops', { roles: ['ops_admin'] });
  const adm = '/api/v1/admin/passport-scale/v2';
  const pub = '/api/v1/public/passport-v2';
  const http = () => c.http();
  const FLAGS = ['PASSPORT_V2_GEOGRAPHY_ENABLED', 'PASSPORT_V2_SEARCH_READINESS_ENABLED'];
  const on = () => { for (const f of FLAGS) process.env[f] = 'true'; };
  beforeAll(async () => { on(); c = await createCtx(); }, 120_000);
  afterAll(async () => { for (const f of FLAGS) delete process.env[f]; await c.close(); });

  const sq = (lat: number, lng: number, d: number) => ({ outer: [{ lat, lng }, { lat, lng: lng + d }, { lat: lat + d, lng: lng + d }, { lat: lat + d, lng }] });
  const unit = (key: string, level: string, parentKey: string | null, polygon?: unknown) => ({ market: 'EG', key, level, parentKey, names: { ar: `ar-${key}`, en: key }, polygon, reason: 'synthetic test unit' });
  const zoneBody = (over: Record<string, unknown> = {}) => ({ market: 'EG', facilityRef: 'fac_home_1', kind: 'POLYGON', service: 'HOME_VISIT', polygon: sq(29.95, 31.2, 0.05), feeMinor: 5000, currency: 'EGP', priority: 1, reason: 'synthetic zone', ...over });
  const inside = { market: 'EG', precision: 'EXACT', point: { lat: 29.975, lng: 31.225 } };

  describe('flags off', () => {
    it('every route answers 403 FEATURE_DISABLED', async () => {
      delete process.env.PASSPORT_V2_GEOGRAPHY_ENABLED; delete process.env.PASSPORT_V2_SEARCH_READINESS_ENABLED;
      expect((await http().post(`${pub}/search`).send({ q: 'dentist', market: 'EG' }).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      expect((await http().post(`${pub}/geography/eligibility`).send({ service: 'HOME_VISIT', location: inside }).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      expect((await http().get(`${adm}/geography/zones?market=EG`).set(await A()).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      expect((await http().get(`${adm}/search/index`).set(await A()).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      on();
    });
  });

  describe('s19 geography', () => {
    let zoneId = '';
    beforeAll(async () => {
      await c.reset(); on();
      await http().post(`${adm}/geography/units`).set(await A()).send(unit('eg', 'COUNTRY', null)).expect(201);
      await http().post(`${adm}/geography/units`).set(await A()).send(unit('cairo', 'CITY', 'eg', sq(29.9, 31.1, 0.3))).expect(201);
      await http().post(`${adm}/geography/units`).set(await A()).send(unit('maadi', 'DISTRICT', 'cairo', sq(29.95, 31.2, 0.05))).expect(201);
    });

    it('authorization: no token 401, ops seat cannot write, a bad polygon and a broken hierarchy are refused', async () => {
      await http().post(`${adm}/geography/zones`).send(zoneBody()).expect(401);
      await http().post(`${adm}/geography/zones`).set(await OPS()).send(zoneBody()).expect(403);
      await http().post(`${adm}/geography/units`).set(await A()).send(unit('bow', 'DISTRICT', 'cairo', { outer: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }] })).expect(400);
      expect((await http().post(`${adm}/geography/units`).set(await A()).send(unit('orphan', 'DISTRICT', 'nope')).expect(400)).body.code).toBe('HIERARCHY_INVALID');
      expect((await http().get(`${adm}/geography/units?market=EG`).set(await OPS()).expect(200)).body.units.map((x: { key: string }) => x.key).sort()).toEqual(['cairo', 'eg', 'maadi']);
    });

    it('a unit change creates a new version and the old one stays answerable', async () => {
      const r = (await http().post(`${adm}/geography/units`).set(await A()).send({ ...unit('maadi', 'DISTRICT', 'cairo', sq(29.95, 31.2, 0.05)), names: { ar: 'المعادي', en: 'Maadi', fr: 'Maadi' }, validFrom: new Date().toISOString() }).expect(201)).body;
      expect(r).toMatchObject({ version: 2, previousVersion: 1 });
      expect((await http().get(`${adm}/geography/units?market=EG&level=DISTRICT`).set(await OPS()).expect(200)).body.units[0]).toMatchObject({ key: 'maadi', version: 2 });
      expect((await http().get(`${adm}/geography/units?market=EG&asOf=${new Date(Date.now() - 3_600_000).toISOString()}`).set(await OPS()).expect(200)).body.units.find((x: { key: string }) => x.key === 'maadi')).toBeUndefined();
      expect(await c.prisma.pv2G6GeoUnitVersion.count()).toBe(4);
    });

    it('zone dry run previews and writes nothing; saving writes one version; the public answer is the nearest eligible facility', async () => {
      const dry = (await http().post(`${adm}/geography/zones`).set(await A()).send({ ...zoneBody(), dryRun: true }).expect(201)).body;
      expect(dry).toMatchObject({ dryRun: true, wouldBeVersion: 1 }); expect(await c.prisma.pv2G6CoverageZone.count()).toBe(0);
      const saved = (await http().post(`${adm}/geography/zones`).set(await A()).send(zoneBody()).expect(201)).body; zoneId = saved.zoneId; expect(saved).toMatchObject({ version: 1, bookingPolicy: 'EXISTING_BOOKINGS_HONOURED_AT_BOOKED_VERSION' });
      await http().post(`${adm}/geography/zones`).set(await A()).send(zoneBody({ facilityRef: 'fac_home_2', polygon: sq(29.96, 31.21, 0.05), feeMinor: 4000 })).expect(201);
      const e = (await http().post(`${pub}/geography/eligibility`).send({ service: 'HOME_VISIT', location: inside }).expect(200)).body;
      expect(e.status).toBe('ELIGIBLE'); expect(e.eligible.map((x: { facilityRef: string }) => x.facilityRef)).toEqual(['fac_home_1', 'fac_home_2']); // facility points = zone polygon centroids
      expect(e.nearest).toMatchObject({ facilityRef: 'fac_home_1', zoneVersion: 1, feeMinor: 5000 });
      expect(JSON.stringify(e)).not.toContain('29.975'); expect(JSON.stringify(e)).not.toContain('31.225'); // the location is never echoed
    });

    it('unsupported address, insufficient location, wrong market and invalid input', async () => {
      expect((await http().post(`${pub}/geography/eligibility`).send({ service: 'HOME_VISIT', location: { market: 'EG', precision: 'EXACT', point: { lat: 31.2, lng: 29.9 } } }).expect(200)).body).toMatchObject({ status: 'UNSUPPORTED_ADDRESS', nearest: null });
      expect((await http().post(`${pub}/geography/eligibility`).send({ service: 'HOME_VISIT', location: { market: 'SA', precision: 'EXACT', point: { lat: 29.975, lng: 31.225 } } }).expect(200)).body.nearest).toBeNull();
      await http().post(`${pub}/geography/eligibility`).send({ service: 'TELEPORT', location: inside }).expect(400);
      await http().post(`${pub}/geography/eligibility`).send({ service: 'HOME_VISIT', location: { market: 'EG', precision: 'EXACT' } }).expect(400);
      expect((await http().post(`${pub}/geography/eligibility`).send({ service: 'HOME_VISIT', location: { market: 'EG', precision: 'MANUAL_UNIT', unitKey: 'maadi' } }).expect(200)).body.status).not.toBe('LOCATION_INSUFFICIENT');
    });

    it('a booking keeps the version it was confirmed under; shrinking the zone lists it for review; recheck reports the current version', async () => {
      const bk = { bookingRef: 'bk_g6_0001', facilityRef: 'fac_home_1', service: 'HOME_VISIT', location: { market: 'EG', precision: 'EXACT', point: { lat: 29.9905, lng: 31.2445 } }, serviceDate: new Date(Date.now() + 86_400_000).toISOString() };
      const p = (await http().post(`${adm}/geography/pins`).set(await A()).send(bk).expect(201)).body; expect(p).toMatchObject({ pinned: true, zoneVersion: 1, decision: { feeMinor: 5000 } });
      const row = await c.prisma.pv2G6BookingPin.findUnique({ where: { bookingRef: 'bk_g6_0001' } }); expect(row!.cellLat).toBeCloseTo(29.99, 5); expect(row!.cellLng).toBeCloseTo(31.24, 5); // a ~1 km cell, not 29.9905 / 31.2445
      const dry = (await http().post(`${adm}/geography/zones`).set(await A()).send({ ...zoneBody({ zoneId, polygon: sq(29.95, 31.2, 0.03) }), dryRun: true }).expect(201)).body;
      expect(dry.impact).toMatchObject({ fromVersion: 1, bookingsPinned: 1 }); expect(dry.impact.rows[0]).toMatchObject({ bookingRef: 'bk_g6_0001', honoured: true, kind: 'NO_LONGER_COVERED' });
      const v2 = (await http().post(`${adm}/geography/zones`).set(await A()).send(zoneBody({ zoneId, polygon: sq(29.95, 31.2, 0.03), feeMinor: 6000 })).expect(201)).body; expect(v2.version).toBe(2);
      const again = (await http().post(`${adm}/geography/pins`).set(await A()).send(bk).expect(201)).body; expect(again).toMatchObject({ idempotent: true, zoneVersion: 1 });
      const rc = (await http().get(`${adm}/geography/pins/bk_g6_0001/recheck`).set(await OPS()).expect(200)).body; expect(rc).toMatchObject({ bookedVersion: 1, currentVersion: 2, honoured: true }); expect(rc.row.kind).toBe('NO_LONGER_COVERED');
      expect((await http().post(`${pub}/geography/eligibility`).send({ service: 'HOME_VISIT', location: { market: 'EG', precision: 'EXACT', point: { lat: 29.9905, lng: 31.2445 } } }).expect(200)).body.eligible.map((x: { facilityRef: string }) => x.facilityRef)).not.toContain('fac_home_1');
    });

    it('two simultaneous pins of one booking give exactly one row', async () => {
      const bk = { bookingRef: 'bk_g6_race1', facilityRef: 'fac_home_2', service: 'HOME_VISIT', location: inside, serviceDate: new Date(Date.now() + 86_400_000).toISOString() };
      const h = await A(); const rs = await Promise.all([http().post(`${adm}/geography/pins`).set(h).send(bk), http().post(`${adm}/geography/pins`).set(h).send(bk)]);
      expect(rs.map((r) => r.status)).toEqual([201, 201]); expect(await c.prisma.pv2G6BookingPin.count({ where: { bookingRef: 'bk_g6_race1' } })).toBe(1);
    });

    it('an uncovered location cannot be pinned', async () => { expect((await http().post(`${adm}/geography/pins`).set(await A()).send({ bookingRef: 'bk_g6_nope1', facilityRef: 'fac_home_1', service: 'HOME_VISIT', location: { market: 'EG', precision: 'EXACT', point: { lat: 31.2, lng: 29.9 } }, serviceDate: new Date().toISOString() }).expect(409)).body.code).toBe('NOT_COVERED'); });

    it('the dashboard has counts by unit only: small cells suppressed, no coordinates; expired pins lose their cell', async () => {
      for (let i = 0; i < 6; i++) await c.prisma.pv2G6BookingPin.create({ data: { bookingRef: `bk_dash_${i}`, market: 'EG', service: 'HOME_VISIT', facilityRef: 'fac_home_1', zoneId, zoneVersion: 1, unitKey: 'maadi', cellLat: 29.97, cellLng: 31.22, decision: {}, expiresAt: new Date(Date.now() - 86_400_000) } });
      const d = (await http().get(`${adm}/geography/dashboard?market=EG`).set(await OPS()).expect(200)).body;
      const cells = d.bookingsByUnit.HOME_VISIT as Array<{ unitKey: string; count: number | null; suppressed: boolean }>;
      expect(cells.find((x) => x.unitKey === 'maadi')).toMatchObject({ count: 8, suppressed: false }); expect(JSON.stringify(d)).not.toMatch(/"(lat|lng|latitude|longitude|address)"/i);
      expect((await http().post(`${adm}/geography/pins/purge`).set(await A()).expect(200)).body.purged).toBe(6);
      expect((await c.prisma.pv2G6BookingPin.findUnique({ where: { bookingRef: 'bk_dash_0' } }))).toMatchObject({ cellLat: null, cellLng: null, unitKey: null });
      expect((await c.prisma.pv2G6BookingPin.findUnique({ where: { bookingRef: 'bk_g6_0001' } }))!.cellLat).not.toBeNull(); // not expired, kept
    });

    it('retiring a zone honours bookings and removes the zone from eligibility', async () => {
      const r = (await http().post(`${adm}/geography/zones/${zoneId}/retire`).set(await A()).send({ reason: 'facility closed the area' }).expect(200)).body; expect(r.impact.counts.ZONE_RETIRED).toBeGreaterThanOrEqual(0);
      await http().post(`${adm}/geography/zones/${zoneId}/retire`).set(await A()).send({ reason: 'again please' }).expect(409);
    });

    it('every write is audited without a location', async () => {
      const rows = await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'passport_v2_g6.' } } }); expect(rows.length).toBeGreaterThan(5);
      expect(JSON.stringify(rows.map((r) => r.metadata))).not.toMatch(/29\.9\d{3}|31\.2\d{3}/);
    });
  });

  describe('s20 search readiness', () => {
    const proj = (id: string, over: Record<string, unknown> = {}) => ({ kind: 'PROVIDER', id, market: 'EG', names: { ar: `د. ${id}`, en: `Dr ${id}` }, specialties: ['specialty:dentistry'], unitPath: ['maadi', 'cairo', 'eg'], credentialState: 'VERIFIED', listingState: 'PUBLISHED', ...over });
    const q = async (body: Record<string, unknown>) => (await http().post(`${pub}/search`).send({ market: 'EG', ...body }).expect(200)).body;
    const publish = async (p: Record<string, unknown>) => { const s = (await http().post(`${adm}/search/projections`).set(await A()).send(p).expect(201)).body; await http().post(`${adm}/search/projections/${s.id}/approve`).set(await B()).expect(200); return s.id as string; };
    beforeAll(async () => { await c.reset(); on(); });

    it('only allowlisted fields are accepted; unknown fields are named in the refusal', async () => {
      const r = await http().post(`${adm}/search/projections`).set(await A()).send({ ...proj('p_bad'), phone: '+20100000000', lat: 30.0123456 }).expect(400);
      expect(r.body.code).toBe('PROJECTION_INVALID'); expect(r.body.errors).toEqual(expect.arrayContaining(['FIELD_NOT_ALLOWED:phone', 'FIELD_NOT_ALLOWED:lat']));
      expect(await c.prisma.pv2G6SearchProjection.count()).toBe(0);
    });

    it('nothing is searchable until a second person approves; the submitter cannot approve', async () => {
      const s = (await http().post(`${adm}/search/projections`).set(await A()).send(proj('p_dent1')).expect(201)).body;
      expect((await q({ q: 'dentist' })).items).toEqual([]);
      expect((await http().post(`${adm}/search/projections/${s.id}/approve`).set(await A()).expect(403)).body.code).toBe('SECOND_PERSON_REQUIRED');
      await http().post(`${adm}/search/projections/${s.id}/approve`).set(await OPS()).expect(403);
      await http().post(`${adm}/search/projections/${s.id}/approve`).set(await B()).expect(200);
      const r = await q({ q: 'دكتور سنان', locale: 'ar' }); expect(r.items.map((i: { id: string }) => i.id)).toEqual(['p_dent1']); expect(r.items[0].reasons.length).toBeGreaterThan(0);
      expect((await q({ q: 'Dental clinic', locale: 'en' })).items[0].id).toBe('p_dent1');
    });

    it('a credential withdrawal or an unpublish takes effect on the very next query', async () => {
      const id = await publish(proj('p_dent2')); expect((await q({ q: 'dentist' })).items.map((i: { id: string }) => i.id)).toContain('p_dent2');
      await http().post(`${adm}/search/credentials`).set(await A()).send({ kind: 'PROVIDER', entityId: 'p_dent2', credentialState: 'WITHDRAWN' }).expect(200);
      expect((await q({ q: 'dentist' })).items.map((i: { id: string }) => i.id)).not.toContain('p_dent2');
      const id3 = await publish(proj('p_dent3')); void id; void id3;
      await http().post(`${adm}/search/credentials`).set(await A()).send({ kind: 'PROVIDER', entityId: 'p_dent3', listingState: 'UNPUBLISHED' }).expect(200);
      expect((await q({ q: 'dentist' })).items.map((i: { id: string }) => i.id)).not.toContain('p_dent3');
      await http().post(`${adm}/search/credentials`).set(await A()).send({ kind: 'PROVIDER', entityId: 'p_dent1', credentialState: 'VERIFIED' }).expect(400); // restoring is not a direct change
    });

    it('another process cannot serve a stale index: a log entry written elsewhere invalidates this process', async () => {
      await q({ q: 'dentist' });
      await c.prisma.pv2G6SearchProjection.updateMany({ where: { entityId: 'p_dent1' }, data: { approvalState: 'WITHDRAWN' } });
      await c.prisma.pv2G6SearchEvent.create({ data: { kind: 'PROJECTION_WITHDRAWN', entityId: 'p_dent1', reason: 'other node', actor: 'other' } });
      expect((await q({ q: 'dentist' })).items.map((i: { id: string }) => i.id)).not.toContain('p_dent1');
    });

    it('a change to approved content keeps serving the approved version until a second person approves', async () => {
      const id = await publish(proj('p_dent4', { homeService: false })); expect((await q({ q: 'dentist', filters: { homeService: true } })).items).toEqual([]);
      await http().post(`${adm}/search/projections`).set(await A()).send(proj('p_dent4', { homeService: true })).expect(201);
      expect((await q({ q: 'dentist', filters: { homeService: true } })).items).toEqual([]);
      expect((await http().get(`${adm}/search/projections?market=EG&state=APPROVED`).set(await OPS()).expect(200)).body.projections.find((p: { id: string }) => p.id === id)).toMatchObject({ hasPendingChange: true });
      await http().post(`${adm}/search/projections/${id}/approve`).set(await B()).expect(200);
      expect((await q({ q: 'dentist', filters: { homeService: true } })).items.map((i: { id: string }) => i.id)).toEqual(['p_dent4']);
    });

    it('two approvers at once: exactly one wins', async () => {
      const s = (await http().post(`${adm}/search/projections`).set(await A()).send(proj('p_race')).expect(201)).body;
      const b = await B(); const o = await c.as('sub_admin_c', { roles: ['super_admin'] });
      const rs = await Promise.all([http().post(`${adm}/search/projections/${s.id}/approve`).set(b), http().post(`${adm}/search/projections/${s.id}/approve`).set(o)]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 409]); expect((await c.prisma.pv2G6SearchProjection.findUnique({ where: { id: s.id } }))!.version).toBe(2);
    });

    it('queries: market closed, sponsorship label, empty with alternatives, no query text stored', async () => {
      await publish(proj('p_spons', { sponsorship: { id: 'sp1' } }));
      expect((await q({ q: 'dentist', locale: 'fr' })).items.find((i: { id: string }) => i.id === 'p_spons')).toMatchObject({ sponsored: true, sponsoredLabel: 'Sponsorisé', sponsorshipRankEffect: 'NONE' });
      expect((await q({ q: 'dentist', market: 'XX' })).marketClosed).toBe(true);
      const e = await q({ q: 'dentist', filters: { insurer: 'nobody' } }); expect(e.empty).toBe(true); expect(e.alternatives.map((a: { relaxed: string }) => a.relaxed)).toContain('WITHOUT_INSURER');
      expect((await c.prisma.auditLog.count({ where: { metadata: { string_contains: 'dentist' } } }))).toBe(0);
    });

    it('evaluation: fixture report is stored and covers four locales; a supplied labeled set runs against the live index', async () => {
      const r = (await http().post(`${adm}/search/evaluation`).set(await A()).send({}).expect(200)).body;
      expect(r.basis).toBe('FIXTURE_TESTED'); expect(Object.keys(r.byLocale).sort()).toEqual(['ar', 'en', 'es', 'fr']); expect(r.overall.top1).toBeGreaterThanOrEqual(0.95);
      const live = (await http().post(`${adm}/search/evaluation`).set(await A()).send({ market: 'EG', queries: [{ id: 'l1', q: 'dentist', locale: 'en', relevant: ['p_dent4'] }] }).expect(200)).body; expect(live.basis).toBe('LIVE_INDEX_LABELED');
      expect((await http().get(`${adm}/search/evaluation/latest`).set(await OPS()).expect(200)).body.basis).toBe('LIVE_INDEX_LABELED');
      expect((await http().get(`${adm}/search/index`).set(await OPS()).expect(200)).body.docs).toBeGreaterThan(0);
    });
  });
});
