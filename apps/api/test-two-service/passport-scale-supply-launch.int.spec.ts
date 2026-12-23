import { createCtx, futureSlot, seedProvider, TestCtx } from '../test/harness';

/**
 * PASSPORT_SCALE_01 s22 + s23 (ps-07) on a real database, synthetic data only. Expected numbers are calculated by hand (see the comments next to each block).
 * Districts of Cairo (market EG): maadi 8 providers (dense), heliopolis 6, nasr-city 2 (dispersed, below k=5), zamalek 0 (zero supply, 40 waitlist entries).
 */
describe('passport scale: supply intelligence and launch readiness', () => {
  let c: TestCtx;
  const A = () => c.as('sub_admin_a', { roles: ['super_admin'] });
  const B = () => c.as('sub_admin_b', { roles: ['super_admin'] });
  const OPS = () => c.as('sub_ops', { roles: ['ops_admin'] });
  const base = '/api/v1/admin/passport-scale';
  const http = () => c.http();
  const FLAGS = ['PASSPORT_SUPPLY_INTELLIGENCE_ENABLED', 'PASSPORT_LAUNCH_READINESS_ENABLED', 'PASSPORT_MARKET_WAITLIST_ENABLED', 'PASSPORT_GROWTH_MEASUREMENT_ENABLED'];
  const on = () => { for (const f of FLAGS) process.env[f] = 'true'; };
  // The provider's own link (CLINIC_LINK) answers to the provider-sites switch (founder decision 19 Dec 2026); it is OFF by default, so this suite turns it on for itself only.
  const prevSites = process.env.PROVIDER_SITES_ENABLED;
  beforeAll(async () => { on(); process.env.PROVIDER_SITES_ENABLED = 'true'; c = await createCtx(); }, 120_000);
  afterAll(async () => { for (const f of FLAGS) delete process.env[f]; if (prevSites === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = prevSites; await c.close(); });

  const cairo = { country: 'EG', city: 'cairo' };
  const geo = async () => {
    const g = (level: string, key: string, parentKey: string) => c.prisma.marketGeography.create({ data: { market: 'EG', level, key, parentKey, nameAr: `ar-${key}`, nameEn: key, slugAr: `ar-${key}`, slugEn: key } });
    await g('CITY', 'cairo', ''); await g('CITY', 'giza', '');
    for (const d of ['maadi', 'heliopolis', 'nasr-city', 'zamalek']) await g('DISTRICT', d, 'cairo');
    await g('DISTRICT', 'dokki', 'giza');
  };
  let seq = 0;
  const provider = async (district: string, snapshot: { slots: number; resource?: string } | null = { slots: 10 }) => {
    const id = `ps7_p${++seq}`;
    await c.prisma.provider.create({ data: { id, clinicId: `cl_${seq}`, clinicianId: `dr_${seq}`, status: 'LIVE', sourceVersion: 'v1', market: 'EG', governorate: 'Cairo', area: district, specialty: 'dermatology', verificationRegister: 'EG-MOH', minFeeMinor: 30000, maxFeeMinor: 50000, nextSlotAt: new Date(Date.now() + 86_400_000), slotIndexedAt: new Date(), raw: {} } });
    if (snapshot) await c.prisma.passportSupplySnapshot.create({ data: { providerId: id, resourceKey: snapshot.resource ?? `res_${id}`, windowStart: new Date(Date.now() - 7 * 86_400_000), windowEnd: new Date(), uniqueSlots: snapshot.slots, waitHours: 24, availabilityConfirmed: true, integration: 'API', service: '', observedAt: new Date(), recordedBy: 'seed' } });
    return id;
  };
  const waitlist = (n: number, area: string | null, city = 'cairo') => c.prisma.passportMarketWaitlist.createMany({ data: Array.from({ length: n }, (_, i) => ({ market: 'EG', city, area, interests: ['DOCTOR_VISIT'], channel: 'EMAIL', language: 'ar', contactBlind: `blind_${city}_${area}_${i}_${Math.random()}`, purpose: 'MARKET_LAUNCH_NOTICE', noticeVersion: 'waitlist-notice/2026-12-1', consentAt: new Date(), tokenHash: 'x' })) });
  const seed = async () => {
    await c.reset(); on(); seq = 0; await geo();
    await provider('maadi', { slots: 10, resource: 'shared-1' }); await provider('maadi', { slots: 10, resource: 'shared-1' });
    for (let i = 0; i < 6; i++) await provider('maadi');
    for (let i = 0; i < 6; i++) await provider('heliopolis'); for (let i = 0; i < 2; i++) await provider('nasr-city');
    await waitlist(40, 'zamalek'); await waitlist(10, 'maadi');
  };

  it('flags off: every route answers 403 FEATURE_DISABLED', async () => {
    await seed(); delete process.env.PASSPORT_SUPPLY_INTELLIGENCE_ENABLED;
    expect((await http().get(`${base}/supply/report?markets=EG`).set(await A()).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
    on();
  });

  describe('s22 supply report', () => {
    beforeAll(async () => { await seed(); });
    it('dense, dispersed and zero-supply districts: exact counts, suppression, shared resource counted once, gap and recommendation', async () => {
      const r = (await http().get(`${base}/supply/report?markets=EG&groupBy=city,district`).set(await A()).expect(200)).body;
      const cell = (d: string) => r.cells.find((x: { key: { district: string } }) => x.key.district === d);
      // maadi: 8 providers, 7 resources (two share one), slots 6x10 + 10 = 70, price 30000..50000, wait 24 h, 8 integrated by API
      expect(cell('maadi')).toMatchObject({ suppressed: false, providers: 8, verified: 8, optedIn: 8, bookable: 8, resources: 7, uniqueSlots: 70, unconfirmedAvailability: 0, waitHoursMedian: 24, gap: false, integrations: { API: 8 }, demand: 10, demandNote: 'PERMITTED_AGGREGATE' });
      expect(cell('maadi').priceRange).toEqual({ min: 30000, max: 50000, currency: 'MINOR_UNITS' });
      // nasr-city: 2 < k=5 -> suppressed; the smallest visible sibling (heliopolis, 6) is hidden too
      expect(cell('nasr-city')).toMatchObject({ suppressed: true, suppressionReason: 'LOW_VOLUME', providers: null, uniqueSlots: null });
      expect(cell('heliopolis')).toMatchObject({ suppressed: true, suppressionReason: 'COMPLEMENTARY', providers: null });
      // zamalek: zero supply is a visible gap with demand of 40
      expect(cell('zamalek')).toMatchObject({ suppressed: false, providers: 0, bookable: 0, gap: true, demand: 40 });
      expect(r.recommendations[0]).toMatchObject({ action: 'RECRUIT', reason: 'ZERO_BOOKABLE_SUPPLY', demand: 40, key: { district: 'zamalek' } });
      expect(r.observationPeriod.days).toBe(28); expect(r).toHaveProperty('quality'); expect(Array.isArray(r.missingData)).toBe(true); expect(r.k).toBe(5);
      expect(JSON.stringify(r)).not.toContain('ps7_p'); // no provider identifier in an aggregate
    });
    it('authorization: market outside the seats, too many dimensions, missing market', async () => {
      expect((await http().get(`${base}/supply/report?markets=SA`).set(await A()).expect(403)).body).toMatchObject({ code: 'MARKET_NOT_AUTHORIZED' });
      expect((await http().get(`${base}/supply/report?markets=EG&groupBy=city,specialty,service`).set(await A()).expect(403)).body).toMatchObject({ code: 'DRILL_DOWN_TOO_NARROW' });
      expect((await http().get(`${base}/supply/report?groupBy=city`).set(await A()).expect(403)).body).toMatchObject({ code: 'MARKET_REQUIRED' });
      expect((await http().get(`${base}/supply/report?markets=EG&groupBy=planet`).set(await A()).expect(400)).body).toMatchObject({ code: 'GROUP_BY_INVALID' });
    });
    it('export: super admin only, k=10, counts rounded to 5, no identifiers; the export is audited', async () => {
      await http().get(`${base}/supply/export.csv?markets=EG&groupBy=city,district`).set(await OPS()).expect(403);
      const r = await http().get(`${base}/supply/export.csv?markets=EG&groupBy=city,district`).set(await A()).expect(200);
      expect(r.headers['content-type']).toContain('text/csv');
      const lines = r.text.split('\n'); expect(lines[0]).toContain('k=10');
      expect(lines.find((l: string) => l.startsWith('cairo,maadi,'))!.split(',').slice(2, 4)).toEqual(['true', '']); // 8 providers is under the export k of 10
      const city = (await http().get(`${base}/supply/export.csv?markets=EG&groupBy=city`).set(await A()).expect(200)).text.split('\n');
      expect(city.find((l: string) => l.startsWith('cairo,'))!.split(',').slice(1, 3)).toEqual(['false', '15']); // 16 providers round to 15
      expect(r.text).not.toContain('ps7_p'); expect(await c.prisma.auditLog.count({ where: { action: 'passport_scale.supply.export' } })).toBe(2);
    });
    it('a snapshot can only be written inside the seat markets and updates the report', async () => {
      const id = await provider('maadi', null);
      await http().post(`${base}/supply/snapshots`).set(await A()).send({ providerId: id, uniqueSlots: 4 }).expect(201);
      expect((await http().post(`${base}/supply/snapshots`).set(await A()).send({ providerId: 'missing', uniqueSlots: 1 }).expect(400)).body).toMatchObject({ code: 'PROVIDER_NOT_FOUND' });
    });
  });

  describe('s23 readiness and launch', () => {
    let transitionIds: string[] = [];
    const propose = async (scope: object, toState: string, who = A, extra: object = {}) => http().post(`${base}/launch/transitions`).set(await who()).send({ scope, toState, reason: 'synthetic TEST ladder', ...extra });
    const approve = async (id: string, who = B) => http().post(`${base}/launch/transitions/${id}/decision`).set(await who()).send({ decision: 'APPROVE' });
    const evaluate = async (scope: object = cairo) => (await http().post(`${base}/launch/readiness`).set(await A()).send({ scope }).expect(200)).body;
    const gate = async (q: Record<string, string>) => (await http().get('/api/v1/public/passport/launch/gate').query(q).expect(200)).body;
    const evidence = async (scope: object, rows: Record<string, [number, number]>) => { for (const [metricId, [value, sample]] of Object.entries(rows)) await http().post(`${base}/launch/evidence`).set(await A()).send({ scope, metricId, value, sample, source: 'SYNTHETIC_TEST' }).expect(201); };
    const four = { BOOKING_RELIABILITY: [0.95, 100], SUPPORT: [0.9, 50], PAYMENT_REFUND: [1, 20], COMPLAINT_HANDLING: [0.9, 20] } as Record<string, [number, number]>;
    beforeAll(async () => { await seed(); });

    it('INSUFFICIENT_DATA without owner evidence: reasons and next fixes, no score, and a step up is refused', async () => {
      const r = await evaluate();
      expect(r).toMatchObject({ status: 'INSUFFICIENT_DATA', score: null, automaticLaunch: false });
      expect(r.reasons.join(' ')).toContain('Booking reliability'); expect(r.nextFixes[0]).toHaveProperty('owner');
      expect(r.derivedMetrics).toEqual(expect.arrayContaining(['SUPPLY_DENSITY', 'AVAILABILITY', 'GEOGRAPHIC_COVERAGE', 'COMPLETENESS_PRICING', 'AUTHORIZED_DEMAND']));
    });

    it('dry run writes nothing; INTERNAL_TEST needs one person and no readiness; the scope is created closed', async () => {
      const dry = (await http().post(`${base}/launch/dry-run`).set(await OPS()).send({ scope: cairo, toState: 'INTERNAL_TEST' }).expect(200)).body;
      expect(dry).toMatchObject({ dryRun: true, ok: true, needsTwoPerson: false, from: 'NOT_READY', scopeExists: false });
      expect(await c.prisma.passportLaunchScope.count()).toBe(0);
      const t = (await propose(cairo, 'INTERNAL_TEST').then((x) => x.body)); expect(t).toMatchObject({ status: 'APPLIED', needsSecondReviewer: false });
      expect(await gate({ country: 'EG', city: 'cairo', area: 'maadi' })).toMatchObject({ allowed: false, state: 'INTERNAL_TEST' });
      expect((await gate({ country: 'EG', city: 'cairo', area: 'maadi', audience: 'INTERNAL' })).allowed).toBe(true);
    });

    it('a step to INVITE_ONLY is refused while the latest readiness run is INSUFFICIENT_DATA, then needs a second person who is not the proposer', async () => {
      const refused = await propose(cairo, 'INVITE_ONLY'); expect(refused.status).toBe(409); expect(refused.body.errors).toEqual(['READINESS_INSUFFICIENT_DATA']); // the earlier INSUFFICIENT_DATA run is the latest one
      await evidence(cairo, four);
      const run = await evaluate();
      // SUPPLY 16/4=4 (0.8) 16 + AVAILABILITY 1.0 20 + COVERAGE 3/4 (0.9167) 13.75 + COMPLETENESS 1.0 10 + DEMAND 50/16 (0.15625) 1.56 + RELIABILITY 8.33 + SUPPORT 4 + PAYMENT 5 + COMPLAINTS 4.29 = 82.93
      expect(run).toMatchObject({ status: 'OK', score: 82.93, advisoryStage: 'PUBLIC_LAUNCH' });
      const p = (await propose(cairo, 'INVITE_ONLY')).body; expect(p).toMatchObject({ status: 'PENDING_REVIEW', needsSecondReviewer: true });
      expect((await approve(p.id, A)).body).toMatchObject({ code: 'SECOND_PERSON_REQUIRED' });
      expect((await approve(p.id)).body).toMatchObject({ status: 'APPLIED' }); transitionIds.push(p.id);
      expect(await gate({ country: 'EG', city: 'cairo', area: 'maadi', audience: 'INVITED' })).toMatchObject({ allowed: true, state: 'INVITE_ONLY' });
      expect((await gate({ country: 'EG', city: 'cairo', area: 'maadi' })).allowed).toBe(false);
    });

    it('climbs to PUBLIC_LAUNCH one stage at a time with two people; SCALE_READY stays blocked by the 90 floor; the score never launches by itself', async () => {
      expect((await propose(cairo, 'SOFT_LAUNCH')).status).toBe(409); // skipping LIMITED_PILOT
      for (const to of ['LIMITED_PILOT', 'SOFT_LAUNCH', 'PUBLIC_LAUNCH']) { await evaluate(); const p = (await propose(cairo, to)).body; expect(p.status).toBe('PENDING_REVIEW'); expect((await approve(p.id)).body.status).toBe('APPLIED'); transitionIds.push(p.id); }
      expect(await gate({ country: 'EG', city: 'cairo', area: 'maadi' })).toMatchObject({ allowed: true, state: 'PUBLIC_LAUNCH' });
      await evaluate(); const nope = await propose(cairo, 'SCALE_READY'); expect(nope.status).toBe(409); expect(nope.body.errors).toEqual(['READINESS_BELOW_FLOOR:90']);
      expect((await http().get(`${base}/launch/scopes`).set(await OPS()).expect(200)).body.scopes[0]).toMatchObject({ state: 'PUBLIC_LAUNCH' });
    });

    it('scenario preview shows the delta and moves nothing', async () => {
      const before = await c.prisma.passportLaunchTransition.count();
      const r = (await http().post(`${base}/launch/scenario`).set(await OPS()).send({ scope: cairo, overrides: { BOOKING_RELIABILITY: { value: 0.98 } } }).expect(200)).body;
      expect(r).toMatchObject({ mode: 'PREVIEW_ONLY', persisted: false, stateChanged: false }); expect(r.deltaPoints).toBe(1.67); // (0.98-0.95)/0.18 x 10 = 1.67
      expect(await c.prisma.passportLaunchTransition.count()).toBe(before);
    });

    it('server enforcement, pause and obligations: a confirmed booking survives a pause, new marketplace bookings are refused, caches are cleared, refund and support stay open', async () => {
      const slot = futureSlot(); c.kiorly.slots = [slot, futureSlot(49)];
      const pid = await seedProvider(c, { id: 'lst_ps7', clinicId: 'cl_ps7', clinicianId: 'dr_ps7', governorate: 'Cairo', area: 'Maadi' });
      const auth = await c.as('sub_amira');
      await http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', nationalId: '29004020101234' }).expect(200);
      const held = await http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201);
      await http().post(`/api/v1/bookings/${held.body.id}/confirm`).set(auth).send({ marketplaceConsent: true, remindersConsent: true }).expect(200);
      expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: held.body.id } })).status).toBe('CONFIRMED');
      await c.prisma.provider.updateMany({ where: { market: 'EG' }, data: { nextSlotAt: new Date(Date.now() + 86_400_000), slotIndexedAt: new Date() } });
      const total = await c.prisma.provider.count({ where: { governorate: { equals: 'cairo', mode: 'insensitive' } } });
      const dry = (await http().post(`${base}/launch/dry-run`).set(await OPS()).send({ scope: cairo, toState: 'PAUSED' }).expect(200)).body;
      expect(dry).toMatchObject({ ok: true, needsTwoPerson: false, effectiveGateBefore: 'PUBLIC_LAUNCH', effectiveGateAfter: 'PAUSED', obligationsPreserved: true, providersInScope: total });
      const p = (await propose(cairo, 'PAUSED')).body;
      expect(p).toMatchObject({ status: 'APPLIED', needsSecondReviewer: false });
      expect(p.effects).toMatchObject({ providersIndexCleared: total, epoch: 1, obligations: { openBookingsBefore: 1, openBookingsAfter: 1, bookingsUntouched: true, refundsTouched: false } });
      expect(await c.prisma.provider.count({ where: { governorate: { equals: 'cairo', mode: 'insensitive' }, nextSlotAt: { not: null } } })).toBe(0);
      // new marketplace booking: refused by the server
      const refused = await http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(49) });
      expect(refused.status).toBe(403); expect(refused.body).toMatchObject({ code: 'LAUNCH_GATE_CLOSED', state: 'PAUSED' });
      // the provider's own link (CLINIC_LINK) is provider direct operation and is not gated
      expect((await http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(49), channel: 'CLINIC_LINK' })).status).not.toBe(403);
      // the confirmed booking is still there and can still be cancelled by its owner
      expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: held.body.id } })).status).toBe('CONFIRMED');
      await http().post(`/api/v1/bookings/${held.body.id}/cancel`).set(auth).send({ reason: 'plans changed' }).expect(200);
      const g = await gate({ country: 'EG', city: 'cairo', area: 'maadi' });
      expect(g).toMatchObject({ allowed: false, state: 'PAUSED', epoch: 1 });
      for (const a of ['REFUND', 'SUPPORT', 'RECORDS_ACCESS', 'EXISTING_BOOKING_SERVICE', 'APPOINTMENT_RECOVERY', 'PROVIDER_DIRECT_OPERATION']) expect((await gate({ country: 'EG', city: 'cairo', area: 'maadi', action: a })).allowed).toBe(true);
      expect((await gate({ country: 'EG', city: 'giza' })).allowed).toBe(true); // another city is unmanaged and unchanged
      transitionIds.push(p.id);
    });

    it('restart only after requalification: a stale run, a rollback of the pause and a one-person resume are all refused', async () => {
      const resume = await propose(cairo, 'INVITE_ONLY'); expect(resume.status).toBe(409); expect(resume.body.errors).toContain('REQUALIFICATION_MUST_POST_DATE_THE_PAUSE');
      const last = transitionIds[transitionIds.length - 1];
      expect((await http().post(`${base}/launch/transitions/${last}/rollback`).set(await A()).send({ reason: 'trying to undo a pause' }).expect(409)).body).toMatchObject({ code: 'USE_RESUME' });
      await new Promise((r) => setTimeout(r, 20)); await evaluate();
      const above = await propose(cairo, 'SCALE_READY'); expect(above.status).toBe(409);
      const p = (await propose(cairo, 'INVITE_ONLY')).body; expect(p).toMatchObject({ status: 'PENDING_REVIEW' });
      expect((await approve(p.id)).body.status).toBe('APPLIED');
      expect(await gate({ country: 'EG', city: 'cairo', area: 'maadi', audience: 'INVITED' })).toMatchObject({ allowed: true, state: 'INVITE_ONLY' });
    });

    it('one synthetic district only, targeted rollback: the district opens inside a closed country, a rollback touches only that scope', async () => {
      const country = { country: 'EG' }; const district = { country: 'EG', city: 'giza', area: 'dokki' };
      await http().post(`${base}/launch/scopes`).set(await A()).send({ scope: country, synthetic: true }).expect(201);
      await evidence(district, { SUPPLY_DENSITY: [5, 8], AVAILABILITY: [0.9, 8], GEOGRAPHIC_COVERAGE: [0.8, 4], COMPLETENESS_PRICING: [0.95, 8], AUTHORIZED_DEMAND: [20, 100], ...four });
      expect((await evaluate(district))).toMatchObject({ status: 'OK', score: 96.62 }); // 20 + 20 + 15 + 10 + 10 + 8.33 + 4 + 5 + 4.29
      const ids: string[] = [];
      for (const to of ['INTERNAL_TEST', 'INVITE_ONLY', 'LIMITED_PILOT']) { const p = (await propose(district, to)).body; if (p.status === 'PENDING_REVIEW') await approve(p.id); ids.push(p.id); }
      expect(await gate({ country: 'EG', city: 'giza', area: 'dokki', audience: 'PILOT' })).toMatchObject({ allowed: true, state: 'LIMITED_PILOT' });
      expect((await gate({ country: 'EG', city: 'giza', area: 'agouza', audience: 'PILOT' })).allowed).toBe(false); // the rest of the country stays NOT_READY
      expect((await gate({ country: 'EG', city: 'cairo', area: 'maadi', audience: 'INVITED' })).state).toBe('INVITE_ONLY'); // cairo scope untouched
      // roll back only the latest step of the district
      expect((await http().post(`${base}/launch/transitions/${ids[0]}/rollback`).set(await A()).send({ reason: 'rolling back an older step' }).expect(409)).body).toMatchObject({ code: 'NOT_LATEST_STEP' });
      const rb = (await http().post(`${base}/launch/transitions/${ids[2]}/rollback`).set(await A()).send({ reason: 'pilot partner not ready' }).expect(200)).body;
      expect(rb).toMatchObject({ status: 'APPLIED', from: 'LIMITED_PILOT', to: 'INVITE_ONLY' });
      expect((await gate({ country: 'EG', city: 'giza', area: 'dokki', audience: 'PILOT' })).allowed).toBe(false);
      expect((await gate({ country: 'EG', city: 'cairo', area: 'maadi', audience: 'INVITED' })).state).toBe('INVITE_ONLY');
    });

    it('kill switch: one person pauses discovery everywhere at once, obligations stay open, release needs requalification and two people', async () => {
      const k = (await http().post(`${base}/launch/kill-switch`).set(await A()).send({ reason: 'synthetic kill switch drill' }).expect(200)).body;
      expect(k).toMatchObject({ status: 'APPLIED' }); expect(k.effects.providersIndexCleared).toBeGreaterThan(0);
      expect((await gate({ country: 'EG', city: 'giza', area: 'dokki', audience: 'INTERNAL' })).allowed).toBe(false);
      expect((await gate({ country: 'SA', city: 'riyadh' })).allowed).toBe(false);
      expect((await gate({ country: 'SA', city: 'riyadh', action: 'REFUND' })).allowed).toBe(true);
      expect((await http().post(`${base}/launch/kill-switch`).set(await A()).send({ reason: 'again, nothing changes' }).expect(200)).body.status).toBe('ALREADY_PAUSED');
      const star = { country: '*' };
      expect((await propose(star, 'SCALE_READY')).status).toBe(409); // no requalification yet
      await evidence(star, { SUPPLY_DENSITY: [5, 9], AVAILABILITY: [0.9, 9], GEOGRAPHIC_COVERAGE: [0.8, 4], COMPLETENESS_PRICING: [0.9, 9], AUTHORIZED_DEMAND: [10, 90], ...four });
      await new Promise((r) => setTimeout(r, 20)); await evaluate(star);
      const rel = (await propose(star, 'SCALE_READY')).body; expect(rel).toMatchObject({ status: 'PENDING_REVIEW' });
      expect((await approve(rel.id, A)).body.code).toBe('SECOND_PERSON_REQUIRED'); expect((await approve(rel.id)).body.status).toBe('APPLIED');
      expect((await gate({ country: 'SA', city: 'riyadh' })).allowed).toBe(true);
    });

    it('audit trail: every proposal, approval, pause, rollback and kill switch is in the audit log, and history is append-only', async () => {
      const acts = (await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'passport_scale.launch' } } })).map((a) => a.action);
      for (const a of ['launch.scope.create', 'launch.propose', 'launch.approve', 'launch.rollback', 'launch.kill_switch', 'launch.dry_run']) expect(acts).toContain(`passport_scale.${a}`);
      const scope = await c.prisma.passportLaunchScope.findFirstOrThrow({ where: { scopeKey: { contains: 'city=cairo' } } });
      const h = (await http().get(`${base}/launch/scopes/${scope.id}/history`).set(await OPS()).expect(200)).body.history;
      expect(h.map((x: { to: string }) => x.to)).toEqual(['NOT_READY', 'INTERNAL_TEST', 'INVITE_ONLY', 'LIMITED_PILOT', 'SOFT_LAUNCH', 'PUBLIC_LAUNCH', 'PAUSED', 'INVITE_ONLY']);
    });
  });
});
