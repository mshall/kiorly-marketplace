import { createCtx, TestCtx } from './harness';

/**
 * PASSPORT V3 g2 (sections 05 and 06) on a real database, synthetic data only. The Egyptian TEST overlay of V3 section 08 is a fixture:
 * doctors and dental active, laboratory invite-only, imaging, pharmacy and nursing coming soon, a second district entirely unavailable.
 * Nothing is sent: delivery can only reach the test sink table.
 */
describe('passport v3 g2: navigation by stage and coming soon', () => {
  let c: TestCtx;
  const A = () => c.as('sub_admin_a', { roles: ['super_admin'] });
  const OPS = () => c.as('sub_ops', { roles: ['ops_admin'] });
  const P = (n: string, verified = true) => c.as(`sub_pat_${n}`, { roles: ['patient'], email: `${n}@example.com`, emailVerified: verified });
  const me = '/api/v1/me/passport-v3';
  const adm = '/api/v1/admin/passport-scale/v3/g2';
  const http = () => c.http();
  const FLAGS = ['PASSPORT_V3_NAVIGATION_ENABLED', 'PASSPORT_V3_COMING_SOON_ENABLED'];
  const on = () => { for (const f of FLAGS) process.env[f] = 'true'; process.env.SITE_ENVIRONMENT = 'test'; };
  const q = '?market=EG&city=cairo&build=10';
  beforeAll(async () => { on(); c = await createCtx(); }, 120_000);
  afterAll(async () => { for (const f of FLAGS) delete process.env[f]; await c.close(); });

  const geo = async () => {
    await c.prisma.marketGeography.createMany({ data: [
      { market: 'EG', level: 'CITY', key: 'cairo', parentKey: '', nameAr: 'القاهرة', nameEn: 'Cairo', slugAr: 'cairo-ar', slugEn: 'cairo' },
      { market: 'EG', level: 'DISTRICT', key: 'maadi', parentKey: 'cairo', nameAr: 'المعادي', nameEn: 'Maadi', slugAr: 'maadi-ar', slugEn: 'maadi' },
      { market: 'EG', level: 'DISTRICT', key: 'heliopolis', parentKey: 'cairo', nameAr: 'مصر الجديدة', nameEn: 'Heliopolis', slugAr: 'heliopolis-ar', slugEn: 'heliopolis' },
    ], skipDuplicates: true });
  };
  /** Put a launch scope into a state the same way the ladder stores it (an applied transition), for fixtures only. */
  const launch = async (scope: { country: string; city?: string; area?: string; service?: string }, state: string) => {
    const key = ['country', 'governorate', 'city', 'area', 'specialty', 'providerType', 'service'].map((d) => `${d}=${(scope as Record<string, string>)[d] ?? ''}`).join('|');
    const s = await c.prisma.passportLaunchScope.upsert({ where: { scopeKey: key }, create: { scopeKey: key, ...scope, synthetic: true, createdBy: 'fixture' }, update: {} });
    await c.prisma.passportLaunchTransition.create({ data: { scopeId: s.id, kind: 'TRANSITION', fromState: 'NOT_READY', toState: state, status: 'APPLIED', effectiveAt: new Date(Date.now() - 60_000), makerSub: 'fixture', reason: 'synthetic fixture', appliedAt: new Date() } });
  };
  const set = async (body: Record<string, unknown>) => http().put(`${adm}/settings`).set(await A()).send({ market: 'EG', reason: 'synthetic teaser', ...body });

  describe('flags off, authentication, authorization', () => {
    it('every route answers 403 FEATURE_DISABLED with the switches off, 401 without a token', async () => {
      for (const f of FLAGS) delete process.env[f];
      expect((await http().get(`${me}/navigation${q}`).set(await P('a')).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      expect((await http().get(`${me}/coming-soon${q}`).set(await P('a')).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      expect((await http().get(`${adm}/settings?market=EG`).set(await OPS()).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
      on();
      await http().get(`${me}/navigation${q}`).expect(401);
      await http().put(`${adm}/settings`).send({}).expect(401);
    });
    it('a patient cannot reach the admin routes and an ops seat cannot write', async () => {
      await http().get(`${adm}/settings?market=EG`).set(await P('a')).expect(403);
      await http().put(`${adm}/settings`).set(await OPS()).send({ market: 'EG', service: '*', discoverTab: true, reason: 'not allowed' }).expect(403);
      await http().post(`${adm}/coming-soon/dispatch`).set(await OPS()).send({}).expect(403);
    });
  });

  describe('s05 pre-launch default: four tabs and a coming-soon card', () => {
    beforeAll(async () => { await c.reset(); on(); await geo(); });
    it('with nothing configured nothing is shown and nothing can be bought through Discover', async () => {
      const r = (await http().get(`${me}/navigation${q}`).set(await P('a')).expect(200)).body;
      expect(r).toMatchObject({ tabs: ['home', 'appointments', 'passport', 'profile'], homeCard: null, commerceAllowed: false, discoverMode: 'NONE', safeDefault: false });
      expect(r.areas).toEqual([]);
    });
    it('Control Center shows the teaser: Home card, still four tabs, no booking', async () => {
      for (const s of ['IMAGING', 'PHARMACY', 'HOME_NURSING'].map((x) => x)) await set({ city: 'cairo', service: s.replace(/^/, ''), teaser: 'COMING_SOON' }).then((r) => expect(r.status).toBe(200));
      const r = (await http().get(`${me}/navigation${q}`).set(await P('a')).expect(200)).body;
      expect(r).toMatchObject({ tabs: ['home', 'appointments', 'passport', 'profile'], homeCard: 'COMING_SOON', discoverMode: 'TEASER', commerceAllowed: false });
      expect(r.areas.map((a: { area: string; canBook: boolean }) => [a.area, a.canBook]).sort()).toEqual([['HOME_NURSING', false], ['IMAGING', false], ['PHARMACY', false]]);
    });
    it('validation of the setting: reason, service, teaser and unknown fields', async () => {
      expect((await set({ service: 'CARDIO', teaser: 'COMING_SOON' })).status).toBe(400);
      expect((await set({ service: 'DENTAL', teaser: 'ACTIVE' })).status).toBe(400);
      expect((await set({ service: 'DENTAL', teaser: 'HIDDEN', reason: 'x' })).status).toBe(400);
      expect((await set({ service: 'DENTAL', teaser: 'HIDDEN', extra: 1 })).status).toBe(400);
    });
    it('a teaser setting can never open commerce even with the tab placement on', async () => {
      await set({ city: 'cairo', service: '*', discoverTab: true }).then((r) => expect(r.status).toBe(200));
      const r = (await http().get(`${me}/navigation${q}`).set(await P('a')).expect(200)).body;
      expect(r.tabs).toHaveLength(4); expect(r.commerceAllowed).toBe(false);
    });
    it('the Home card is dismissible and frequency limited', async () => {
      const h = await P('dismiss');
      expect((await http().get(`${me}/navigation${q}`).set(h).expect(200)).body.homeCard).toBe('COMING_SOON');
      expect((await http().post(`${me}/home-card/dismiss`).set(h).send({ market: 'EG', kind: 'COMING_SOON' }).expect(200)).body).toMatchObject({ dismissed: true, dismissCount: 1 });
      expect((await http().get(`${me}/navigation${q}`).set(h).expect(200)).body.homeCard).toBeNull();
      expect((await http().get(`${me}/navigation${q}`).set(await P('other')).expect(200)).body.homeCard).toBe('COMING_SOON'); // someone else's dismissal is theirs
      await http().post(`${me}/home-card/dismiss`).set(h).send({ market: 'EG', kind: 'NOPE' }).expect(400);
      await c.prisma.pv3G2CardState.updateMany({ data: { lastDismissedAt: new Date(Date.now() - 15 * 86_400_000) } });
      expect((await http().get(`${me}/navigation${q}`).set(h).expect(200)).body.homeCard).toBe('COMING_SOON');
    });
    it('before an area is chosen the market-level settings answer, and nothing city-specific leaks', async () => {
      const r = (await http().get(`${me}/navigation?market=EG&build=10`).set(await P('a')).expect(200)).body;
      expect(r).toMatchObject({ tabs: ['home', 'appointments', 'passport', 'profile'], commerceAllowed: false, homeCard: null });
      expect((await http().post(`${me}/coming-soon/subscriptions`).set(await P('a')).send({ market: 'EG', area: 'IMAGING', kind: 'NOTIFY_ME', noticeVersion: 'coming-soon-notice/2026-12-1' }).expect(400)).body.code).toBe('CITY_INVALID');
    });
    it('bad input is refused', async () => {
      await http().get(`${me}/navigation?market=EGY&city=cairo`).set(await P('a')).expect(400);
      await http().get(`${me}/navigation?market=EG&city=Ca%20iro`).set(await P('a')).expect(400);
    });
  });

  describe('s06 coming soon: one record per scope, honest states, withdrawal', () => {
    let id = '';
    const join = async (n: string, body: Record<string, unknown>, verified = true) => http().post(`${me}/coming-soon/subscriptions`).set(await P(n, verified)).send({ market: 'EG', city: 'cairo', area: 'IMAGING', kind: 'NOTIFY_ME', interests: ['DENTAL'], noticeVersion: 'coming-soon-notice/2026-12-1', ...body });
    it('joins once; five parallel identical requests still leave one record', async () => {
      const rs = await Promise.all([1, 2, 3, 4, 5].map(() => join('u1', {})));
      for (const r of rs) expect(r.status).toBe(200);
      id = rs[0].body.id;
      expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
      expect(await c.prisma.pv3G2Subscription.count({ where: { sub: 'sub_pat_u1' } })).toBe(1);
      expect(rs[0].body).toMatchObject({ status: 'JOINED', kind: 'NOTIFY_ME', marketingConsent: false, marketplaceParticipation: false });
    });
    it('an unverified contact is pending and receives nothing until verified', async () => {
      const r = (await join('u2', {}, false).then((x) => x)).body; expect(r.status).toBe('PENDING_VERIFICATION');
      await http().post(`${me}/coming-soon/subscriptions/${r.id}/verify`).set(await P('u2', false)).expect(409);
      expect((await http().post(`${me}/coming-soon/subscriptions/${r.id}/verify`).set(await P('u2', true)).expect(200)).body.status).toBe('JOINED');
    });
    it('refuses what the stage does not offer: early access while coming soon, an unknown area, a health-like interest, contacts, wrong notice, other market', async () => {
      expect((await join('u3', { kind: 'EARLY_ACCESS' })).body.code).toBe('KIND_NOT_OFFERED');
      expect((await join('u3', { area: 'CARDIOLOGY' })).body.code).toBe('AREA_INVALID');
      expect((await join('u3', { interests: ['diabetes'] })).body.code).toBe('INTEREST_NOT_ALLOWED');
      expect((await join('u3', { contacts: ['+201000000000'] })).body.code).toBe('FIELD_NOT_ALLOWED');
      expect((await join('u3', { noticeVersion: 'old' })).body.code).toBe('NOTICE_VERSION_UNKNOWN');
      expect((await join('u3', { market: 'AE' })).status).toBe(400); // another market is not this person's catalogue
      expect((await join('u3', { area: 'DENTAL' })).body.code).toBe('AREA_NOT_JOINABLE'); // hidden: nothing to join
    });
    it('edits interests and the separate marketing choice; someone else cannot see or change the entry', async () => {
      const r = (await http().patch(`${me}/coming-soon/subscriptions/${id}`).set(await P('u1')).send({ interests: ['PHARMACY', 'DENTAL'], marketingConsent: true }).expect(200)).body;
      expect(r).toMatchObject({ marketingConsent: true, interests: ['PHARMACY', 'DENTAL'], kind: 'NOTIFY_ME' });
      await http().patch(`${me}/coming-soon/subscriptions/${id}`).set(await P('u2')).send({ marketingConsent: false }).expect(404);
      await http().delete(`${me}/coming-soon/subscriptions/${id}`).set(await P('u2')).expect(404);
      await http().patch(`${me}/coming-soon/subscriptions/${id}`).set(await P('u1')).send({ contact: 'a@b.c' }).expect(400);
      const ov = (await http().get(`${me}/coming-soon${q}`).set(await P('u1')).expect(200)).body;
      expect(ov.subscriptions).toHaveLength(1); expect(ov.subscriptions[0].actions).toContain('WITHDRAW');
      expect((await http().get(`${me}/coming-soon${q}`).set(await P('u9')).expect(200)).body.subscriptions).toEqual([]);
    });
    it('moving to another district keeps one record per scope and refuses a collision', async () => {
      const a = (await join('u4', { district: 'maadi' })).body; expect(a.district).toBe('maadi');
      const b = (await join('u4', { district: 'heliopolis' })).body; expect(b.id).not.toBe(a.id);
      await http().patch(`${me}/coming-soon/subscriptions/${a.id}`).set(await P('u4')).send({ district: 'heliopolis' }).expect(409);
      await http().patch(`${me}/coming-soon/subscriptions/${a.id}`).set(await P('u4')).send({ district: 'atlantis' }).expect(400);
    });
    it('withdraw is immediate, repeatable, and rejoin is deliberate', async () => {
      for (let i = 0; i < 2; i++) expect((await http().delete(`${me}/coming-soon/subscriptions/${id}`).set(await P('u1')).expect(200)).body.status).toBe('WITHDRAWN');
      expect((await http().get(`${me}/coming-soon${q}`).set(await P('u1')).expect(200)).body.subscriptions[0]).toMatchObject({ status: 'WITHDRAWN', marketingConsent: false, actions: expect.arrayContaining(['REJOIN']) });
      await http().patch(`${me}/coming-soon/subscriptions/${id}`).set(await P('u1')).send({ interests: ['DENTAL'] }).expect(409);
      const again = (await join('u1', {})).body; expect(again).toMatchObject({ id, status: 'JOINED' });
    });
  });

  describe('V3 s08 Egyptian overlay: doctors and dental active, lab invite-only, others coming soon, a district unavailable', () => {
    beforeAll(async () => {
      await c.reset(); on(); await geo();
      await launch({ country: 'EG', city: 'cairo', service: 'doctor_visit' }, 'PUBLIC_LAUNCH');
      await launch({ country: 'EG', city: 'cairo', service: 'dental' }, 'PUBLIC_LAUNCH');
      await launch({ country: 'EG', city: 'cairo', service: 'lab_tests' }, 'INVITE_ONLY');
      for (const s of ['IMAGING', 'PHARMACY', 'HOME_NURSING']) await set({ city: 'cairo', service: s, teaser: 'COMING_SOON' }).then((r) => expect(r.status).toBe(200));
      // the second district: a narrower scope that is not ready, and a hidden district setting, overrides the active city
      for (const s of ['doctor_visit', 'dental']) await launch({ country: 'EG', city: 'cairo', area: 'heliopolis', service: s }, 'NOT_READY');
    });
    const nav = async (n: string, extra = '') => (await http().get(`${me}/navigation${q}${extra}`).set(await P(n)).expect(200)).body;
    it('discovery is open for the person, but the fifth tab waits for the placement setting', async () => {
      const r = await nav('o1');
      expect(r).toMatchObject({ discoverMode: 'OPEN', commerceAllowed: true, tabs: ['home', 'appointments', 'passport', 'profile'], discoverReason: 'TAB_NOT_ENABLED', homeCard: 'DISCOVER_OPEN' });
      const byArea = Object.fromEntries(r.areas.map((a: { area: string }) => [a.area, a]));
      expect(byArea.DOCTOR_VISIT).toMatchObject({ availability: 'AVAILABLE', canBook: true });
      expect(byArea.DENTAL).toMatchObject({ availability: 'AVAILABLE', canBook: true });
      expect(byArea.LAB_TESTS).toMatchObject({ availability: 'LIMITED_ACCESS', canBook: false, canJoin: true, kindsOffered: ['EARLY_ACCESS'] });
      for (const a of ['IMAGING', 'PHARMACY', 'HOME_NURSING']) expect(byArea[a]).toMatchObject({ availability: 'COMING_SOON', canBook: false });
    });
    it('turning the placement on adds the fifth tab in the fixed order; turning it off removes it without reordering', async () => {
      await set({ city: 'cairo', service: '*', discoverTab: true }).then((r) => expect(r.status).toBe(200));
      expect((await nav('o1')).tabs).toEqual(['home', 'appointments', 'passport', 'discover', 'profile']);
      await set({ city: 'cairo', service: '*', discoverTab: false }).then((r) => expect(r.status).toBe(200));
      expect((await nav('o1')).tabs).toEqual(['home', 'appointments', 'passport', 'profile']);
      await set({ city: 'cairo', service: '*', discoverTab: true });
    });
    it('an old build keeps the core tabs with an explicit reason and no commerce; a missing build is treated as old', async () => {
      const a = (await http().get(`${me}/navigation?market=EG&city=cairo&build=0`).set(await P('o1')).expect(200)).body;
      expect(a).toMatchObject({ tabs: ['home', 'appointments', 'passport', 'profile'], discoverReason: 'BUILD_TOO_OLD', commerceAllowed: false });
      expect((await http().get(`${me}/navigation?market=EG&city=cairo`).set(await P('o1')).expect(200)).body.discoverReason).toBe('BUILD_TOO_OLD');
    });
    it('the unavailable district shows nothing and sells nothing, even though the city is active', async () => {
      await launch({ country: 'EG', city: 'cairo', area: 'heliopolis', service: 'lab_tests' }, 'NOT_READY');
      await set({ city: 'cairo', district: 'heliopolis', service: '*', teaser: 'HIDDEN' }); // the district default hides every teaser the city shows
      const r = (await http().get(`${me}/navigation?market=EG&city=cairo&district=heliopolis&build=10`).set(await P('o1')).expect(200)).body;
      expect(r).toMatchObject({ discoverMode: 'NONE', commerceAllowed: false, homeCard: null, tabs: ['home', 'appointments', 'passport', 'profile'] });
      expect(r.areas).toEqual([]);
    });
    it('the laboratory opens for the person only after an invitation, and only an early-access request can be invited', async () => {
      const lab = { area: 'LAB_TESTS', kind: 'EARLY_ACCESS' };
      const j = await http().post(`${me}/coming-soon/subscriptions`).set(await P('lab1')).send({ market: 'EG', city: 'cairo', ...lab, interests: [], noticeVersion: 'coming-soon-notice/2026-12-1' }).expect(200);
      expect(j.body.status).toBe('JOINED');
      expect((await http().post(`${me}/coming-soon/subscriptions`).set(await P('lab2')).send({ market: 'EG', city: 'cairo', area: 'LAB_TESTS', kind: 'NOTIFY_ME', noticeVersion: 'coming-soon-notice/2026-12-1' }).expect(409)).body.code).toBe('KIND_NOT_OFFERED');
      const before = (await http().get(`${me}/coming-soon${q}`).set(await P('lab1')).expect(200)).body.areas.find((a: { area: string }) => a.area === 'LAB_TESTS');
      expect(before.canBook).toBe(false);
      expect((await http().post(`${adm}/coming-soon/invite`).set(await A()).send({ market: 'EG', city: 'cairo', area: 'DENTAL' }).expect(409)).body.code).toBe('SCOPE_NOT_INVITABLE');
      expect((await http().post(`${adm}/coming-soon/invite`).set(await A()).send({ market: 'EG', city: 'cairo', area: 'LAB_TESTS' }).expect(200)).body).toMatchObject({ invited: 1 });
      const after = (await http().get(`${me}/coming-soon${q}`).set(await P('lab1')).expect(200)).body;
      expect(after.areas.find((a: { area: string }) => a.area === 'LAB_TESTS')).toMatchObject({ canBook: true, availability: 'LIMITED_ACCESS' });
      expect(after.subscriptions[0].status).toBe('ELIGIBLE');
      expect((await http().get(`${me}/coming-soon${q}`).set(await P('lab9')).expect(200)).body.areas.find((a: { area: string }) => a.area === 'LAB_TESTS').canBook).toBe(false); // visibility never confers entitlement on anyone else
    });
    it('PAUSED explains and stops commerce, and the fifth tab goes with a safe return', async () => {
      await launch({ country: 'EG', city: 'cairo', service: 'doctor_visit' }, 'PAUSED');
      await launch({ country: 'EG', city: 'cairo', service: 'dental' }, 'PAUSED');
      const r = await nav('o2');
      expect(r).toMatchObject({ discoverMode: 'UNAVAILABLE', discoverReason: 'PAUSED', commerceAllowed: false, fallbackRoute: 'home', fallbackLinks: ['home', 'appointments'] });
      expect(r.tabs).not.toContain('discover');
    });
  });

  describe('s06 dispatch to the test sink: everything is read immediately before delivery', () => {
    const body = { market: 'EG', city: 'cairo', area: 'IMAGING', kind: 'NOTIFY_ME', interests: [], noticeVersion: 'coming-soon-notice/2026-12-1' };
    const subs: Record<string, string> = {};
    beforeAll(async () => {
      await c.reset(); on(); await geo();
      await set({ city: 'cairo', service: 'IMAGING', teaser: 'COMING_SOON' });
      for (const n of ['w1', 'w2', 'w3', 'w4', 'w5']) subs[n] = (await http().post(`${me}/coming-soon/subscriptions`).set(await P(n, n !== 'w3')).send(body).expect(200)).body.id;
    });
    const dispatch = async (extra: Record<string, unknown> = {}) => (await http().post(`${adm}/coming-soon/dispatch`).set(await A()).send({ market: 'EG', city: 'cairo', area: 'IMAGING', ...extra }).expect(200)).body;
    it('while the area is not live nobody is eligible', async () => { expect(await dispatch()).toMatchObject({ wouldSend: 0, liveOutreach: false, byReason: { AREA_NOT_ELIGIBLE: 4, PENDING_VERIFICATION: 1 } }); });
    it('after launch: withdrawn, suppressed and unverified people are skipped, the rest would receive one notice', async () => {
      await launch({ country: 'EG', city: 'cairo', service: 'imaging' }, 'SOFT_LAUNCH');
      await http().delete(`${me}/coming-soon/subscriptions/${subs.w1}`).set(await P('w1')).expect(200);
      await http().post(`${me}/coming-soon/withdraw-all`).set(await P('w2')).expect(200);
      const d = await dispatch();
      expect(d).toMatchObject({ wouldSend: 2, suppressed: 3, byReason: { WITHDRAWN: 2, PENDING_VERIFICATION: 1 }, deliveredToTestSink: 0 });
      expect(await c.prisma.pv3G2TestSinkMessage.count()).toBe(0);
    });
    it('deliver writes to the test sink only, once per person, and creates no real message', async () => {
      const messages = await c.prisma.message.count();
      const d = await dispatch({ deliver: true });
      expect(d).toMatchObject({ wouldSend: 2, deliveredToTestSink: 2 });
      expect(await c.prisma.pv3G2TestSinkMessage.count()).toBe(2);
      expect(await c.prisma.message.count()).toBe(messages);
      expect(await dispatch({ deliver: true })).toMatchObject({ wouldSend: 0, deliveredToTestSink: 0, byReason: expect.objectContaining({ ALREADY_NOTIFIED: 2 }) });
      expect(await c.prisma.pv3G2TestSinkMessage.count()).toBe(2);
    });
    it('marketing is a separate purpose and needs its own consent', async () => {
      expect(await dispatch({ purpose: 'MARKETING' })).toMatchObject({ wouldSend: 0, byReason: expect.objectContaining({ MARKETING_NOT_CONSENTED: 2 }) });
      await http().patch(`${me}/coming-soon/subscriptions/${subs.w4}`).set(await P('w4')).send({ marketingConsent: true }).expect(200);
      expect(await dispatch({ purpose: 'MARKETING' })).toMatchObject({ wouldSend: 1 });
    });
    it('a withdrawal made just before delivery wins, and a deliberate rejoin clears the self-made suppression', async () => {
      await http().delete(`${me}/coming-soon/subscriptions/${subs.w4}`).set(await P('w4')).expect(200);
      expect((await dispatch({ purpose: 'MARKETING' })).wouldSend).toBe(0);
      expect(await c.prisma.pv3G2Suppression.count()).toBe(1); // w2 asked to hear nothing
      await set({ city: 'cairo', service: 'PHARMACY', teaser: 'COMING_SOON' });
      await http().post(`${me}/coming-soon/subscriptions`).set(await P('w2')).send({ ...body, area: 'PHARMACY' }).expect(200);
      expect(await c.prisma.pv3G2Suppression.count()).toBe(0);
    });
    it('delivery is refused outside an isolated test environment, and nothing is written', async () => {
      process.env.SITE_ENVIRONMENT = 'prod';
      const before = await c.prisma.pv3G2TestSinkMessage.count();
      await http().post(`${adm}/coming-soon/dispatch`).set(await A()).send({ market: 'EG', city: 'cairo', area: 'IMAGING', deliver: true }).expect(403);
      expect(await c.prisma.pv3G2TestSinkMessage.count()).toBe(before);
      process.env.SITE_ENVIRONMENT = 'test';
    });
    it('Control Center stats suppress small cells and carry no person identifiers; every write is audited', async () => {
      const s = (await http().get(`${adm}/coming-soon/stats?market=EG`).set(await OPS()).expect(200)).body;
      expect(JSON.stringify(s)).not.toMatch(/sub_pat|example\.com/);
      expect(s.rows.every((r: { count: number | null; suppressed: boolean }) => r.suppressed === (r.count === null))).toBe(true);
      expect(await c.prisma.auditLog.count({ where: { action: { startsWith: 'passport_v3_g2.' } } })).toBeGreaterThan(0);
    });
  });
});
