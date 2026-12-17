import { createCtx, TestCtx } from './harness';

/** PASSPORT_SCALE_01 s24 (market waitlist) and s27 (growth measurement) on a real database, synthetic data only. */
describe('passport scale: market waitlist and growth measurement', () => {
  let c: TestCtx;
  const A = () => c.as('sub_admin_a', { roles: ['super_admin'] });
  const OPS = () => c.as('sub_ops', { roles: ['ops_admin'] });
  const base = '/api/v1/admin/passport-scale'; const pub = '/api/v1/public/passport';
  const http = () => c.http();
  const FLAGS = ['PASSPORT_SUPPLY_INTELLIGENCE_ENABLED', 'PASSPORT_LAUNCH_READINESS_ENABLED', 'PASSPORT_MARKET_WAITLIST_ENABLED', 'PASSPORT_GROWTH_MEASUREMENT_ENABLED'];
  const on = () => { for (const f of FLAGS) process.env[f] = 'true'; };
  beforeAll(async () => { on(); c = await createCtx(); }, 120_000);
  afterAll(async () => { for (const f of FLAGS) delete process.env[f]; await c.close(); });
  const geo = async () => { const g = (level: string, key: string, parentKey: string) => c.prisma.marketGeography.create({ data: { market: 'EG', level, key, parentKey, nameAr: `ar-${key}`, nameEn: key, slugAr: `ar-${key}`, slugEn: key } }); await g('CITY', 'cairo', ''); await g('CITY', 'giza', ''); await g('DISTRICT', 'maadi', 'cairo'); await g('DISTRICT', 'dokki', 'giza'); };
  const signup = (o: Record<string, unknown> = {}) => http().post(`${pub}/waitlist`).send({ market: 'EG', city: 'cairo', area: 'maadi', interests: ['DENTAL'], channel: 'EMAIL', language: 'ar', contact: 'x@example.com', purpose: 'MARKET_LAUNCH_NOTICE', noticeVersion: 'waitlist-notice/2026-12-1', consent: true, ...o });
  const tok = (t: string) => ({ 'x-waitlist-token': t });

  describe('s24 waitlist', () => {
    beforeEach(async () => { await c.reset(); on(); await geo(); });

    it('flag off: 403 FEATURE_DISABLED', async () => { delete process.env.PASSPORT_MARKET_WAITLIST_ENABLED; await http().get(`${pub}/waitlist/options?market=EG`).expect(403); on(); });

    it('options list cities, areas, broad interests (care types only), channels, languages and the notice version', async () => {
      const r = (await http().get(`${pub}/waitlist/options?market=EG`).expect(200)).body;
      expect(r.cities.map((x: { key: string }) => x.key)).toEqual(['cairo', 'giza']); expect(r.cities[0].areas[0].key).toBe('maadi');
      expect(r.interests).toEqual(['DOCTOR_VISIT', 'DENTAL', 'LAB_TESTS', 'IMAGING', 'PHARMACY', 'HOME_NURSING', 'PHYSIOTHERAPY']); expect(r.noticeVersion).toBe('waitlist-notice/2026-12-1');
    });

    it('joins without an account: consent, purpose and notice version recorded with a timestamp; the contact is encrypted; the manage token is stored only as a hash', async () => {
      const r = (await signup().expect(201)).body;
      expect(r).toMatchObject({ accepted: true, purpose: 'MARKET_LAUNCH_NOTICE', noticeVersion: 'waitlist-notice/2026-12-1' }); expect(r.manageToken.length).toBeGreaterThan(30);
      const row = await c.prisma.passportMarketWaitlist.findUniqueOrThrow({ where: { id: r.entryId } });
      expect(row).toMatchObject({ status: 'ACTIVE', city: 'cairo', area: 'maadi', interests: ['DENTAL'], channel: 'EMAIL', language: 'ar', purpose: 'MARKET_LAUNCH_NOTICE', noticeVersion: 'waitlist-notice/2026-12-1' });
      expect(Math.abs(row.consentAt.getTime() - Date.now())).toBeLessThan(60_000);
      expect(JSON.stringify(row)).not.toContain('x@example.com'); expect(JSON.stringify(row)).not.toContain(r.manageToken); expect(row.contactCipher).toMatch(/^v1\./); expect(row.contactMask).toBe('x***@example.com');
      const mine = (await http().get(`${pub}/waitlist/${r.entryId}`).set(tok(r.manageToken)).expect(200)).body;
      expect(mine).toMatchObject({ status: 'ACTIVE', contact: 'x***@example.com', interests: ['DENTAL'] });
      await http().get(`${pub}/waitlist/${r.entryId}`).set(tok('wrong-token-wrong-token-wrong')).expect(404); await http().get(`${pub}/waitlist/${r.entryId}`).expect(400);
    });

    it('refuses what must never be collected: free text, medical interests, missing consent, unknown city, bad contact', async () => {
      for (const [patch, code] of [[{ notes: 'I have diabetes' }, 'FIELD_NOT_ALLOWED'], [{ interests: ['DIABETES_CARE'] }, 'INTEREST_NOT_ALLOWED'], [{ consent: false }, 'CONSENT_REQUIRED'], [{ noticeVersion: 'old' }, 'NOTICE_VERSION_UNKNOWN'], [{ contact: 'nope' }, 'CONTACT_INVALID'], [{ city: 'atlantis' }, 'CITY_UNKNOWN'], [{ area: 'dokki' }, 'AREA_UNKNOWN']] as [Record<string, unknown>, string][])
        expect((await signup(patch).expect(400)).body).toMatchObject({ code });
      expect(await c.prisma.passportMarketWaitlist.count()).toBe(0);
    });

    it('duplicates: the same contact is accepted with the same answer, no second row and no second token (no enumeration)', async () => {
      const first = (await signup().expect(201)).body; const again = (await signup({ interests: ['LAB_TESTS'], city: 'giza', area: null }).expect(201)).body;
      expect(again.manageToken).toBeUndefined(); expect(again.entryId).toBeUndefined(); expect(Object.keys(again).sort()).toEqual(['accepted', 'consentAt', 'noticeVersion', 'purpose']);
      expect(await c.prisma.passportMarketWaitlist.count()).toBe(1);
      expect((await c.prisma.passportMarketWaitlist.findUniqueOrThrow({ where: { id: first.entryId } })).city).toBe('cairo'); // the second request changed nothing
    });

    it('caps: one network gets 10 signups a day', async () => {
      for (let i = 0; i < 10; i++) await signup({ contact: `p${i}@example.com` }).expect(201);
      expect((await signup({ contact: 'p11@example.com' }).expect(429)).body).toMatchObject({ code: 'RATE_LIMITED' });
    });

    it('edit, region move, unsubscribe and delete: each takes effect at once, repeated requests are harmless, and unsubscribed or deleted people are never re-enrolled', async () => {
      const a = (await signup({ contact: 'a@example.com' }).expect(201)).body;
      const moved = (await http().patch(`${pub}/waitlist/${a.entryId}`).set(tok(a.manageToken)).send({ city: 'giza', interests: ['LAB_TESTS', 'IMAGING'] }).expect(200)).body;
      expect(moved).toMatchObject({ city: 'giza', area: null, interests: ['LAB_TESTS', 'IMAGING'] }); expect((await c.prisma.passportMarketWaitlist.findUniqueOrThrow({ where: { id: a.entryId } })).moveCount).toBe(1);
      expect((await http().patch(`${pub}/waitlist/${a.entryId}`).set(tok(a.manageToken)).send({ contact: 'z@example.com' }).expect(400)).body).toMatchObject({ code: 'FIELD_NOT_ALLOWED' });
      for (let i = 0; i < 3; i++) expect((await http().post(`${pub}/waitlist/${a.entryId}/unsubscribe`).set(tok(a.manageToken)).expect(200)).body).toEqual({ status: 'UNSUBSCRIBED' });
      expect(await c.prisma.passportWaitlistSuppression.count()).toBe(1);
      await http().patch(`${pub}/waitlist/${a.entryId}`).set(tok(a.manageToken)).send({ city: 'cairo' }).expect(409);
      await signup({ contact: 'a@example.com' }).expect(201); expect((await c.prisma.passportMarketWaitlist.findUniqueOrThrow({ where: { id: a.entryId } })).status).toBe('UNSUBSCRIBED');
      const b = (await signup({ contact: 'b@example.com' }).expect(201)).body;
      for (let i = 0; i < 2; i++) await http().delete(`${pub}/waitlist/${b.entryId}`).set(tok(b.manageToken)).expect(200);
      expect(await c.prisma.passportMarketWaitlist.findUniqueOrThrow({ where: { id: b.entryId } })).toMatchObject({ status: 'DELETED', contactCipher: null, contactMask: null, interests: [], area: null });
      await signup({ contact: 'b@example.com' }).expect(201); expect((await c.prisma.passportMarketWaitlist.findUniqueOrThrow({ where: { id: b.entryId } })).status).toBe('DELETED');
    });

    it('campaign: opt-out after scheduling, region move after scheduling and the launch gate are all honoured at delivery time; nothing is ever sent', async () => {
      const mk = async (n: string) => (await signup({ contact: `${n}@example.com`, interests: ['DENTAL'] }).expect(201)).body;
      const [u1, u2, u3, u4, u5] = [await mk('u1'), await mk('u2'), await mk('u3'), await mk('u4'), await mk('u5')];
      const messages = await c.prisma.message.count();
      const camp = (await http().post(`${base}/waitlist/campaigns`).set(await A()).send({ name: 'synthetic pilot notice', market: 'EG', cities: ['cairo'], interests: ['DENTAL'], channel: 'EMAIL', cap: 3 }).expect(201)).body;
      expect(camp).toMatchObject({ status: 'DRAFT', cap: 3, liveOutreach: false });
      expect((await http().post(`${base}/waitlist/campaigns/${camp.id}/schedule`).set(await A()).expect(200)).body).toMatchObject({ status: 'SCHEDULED', scheduledCount: 3, liveOutreach: false });
      await http().post(`${pub}/waitlist/${u1.entryId}/unsubscribe`).set(tok(u1.manageToken)).expect(200); // opt out AFTER scheduling
      await http().patch(`${pub}/waitlist/${u2.entryId}`).set(tok(u2.manageToken)).send({ city: 'giza' }).expect(200); // region move AFTER scheduling
      await http().delete(`${pub}/waitlist/${u3.entryId}`).set(tok(u3.manageToken)).expect(200);
      const p = (await http().post(`${base}/waitlist/campaigns/${camp.id}/prepare`).set(await A()).expect(200)).body;
      expect(p).toMatchObject({ status: 'PREPARED', liveOutreach: false, wouldSend: 2, byReason: { UNSUBSCRIBED: 1, REGION_MOVED: 1, DELETED: 1 } });
      expect(p.wouldSendEntryIds.sort()).toEqual([u4.entryId, u5.entryId].sort());
      const again = (await http().post(`${base}/waitlist/campaigns/${camp.id}/prepare`).set(await A()).expect(200)).body; expect(again.wouldSend).toBe(2); // repeat is stable
      expect(await c.prisma.message.count()).toBe(messages); // no message of any kind was created
      expect(await c.prisma.passportWaitlistDelivery.count({ where: { campaignId: camp.id, decision: 'WOULD_SEND' } })).toBe(2);
      // the launch gate: a NOT_READY market takes no outreach at all
      await http().post(`${base}/launch/scopes`).set(await A()).send({ scope: { country: 'EG' }, synthetic: true }).expect(201);
      const closed = (await http().post(`${base}/waitlist/campaigns/${camp.id}/prepare`).set(await A()).expect(200)).body;
      expect(closed).toMatchObject({ wouldSend: 0 }); expect(closed.byReason.LAUNCH_GATE_CLOSED).toBe(2);
      await http().post(`${base}/waitlist/campaigns/${camp.id}/cancel`).set(await A()).expect(200);
      await http().post(`${base}/waitlist/campaigns/${camp.id}/prepare`).set(await A()).expect(409);
    });

    it('Control Center stats suppress small cohorts; ops can read, only a super admin can plan', async () => {
      for (let i = 0; i < 3; i++) await signup({ contact: `s${i}@example.com` }).expect(201);
      const s = (await http().get(`${base}/waitlist/stats`).set(await OPS()).expect(200)).body;
      expect(s.rows.find((r: { city: string; status: string }) => r.city === 'cairo' && r.status === 'ACTIVE')).toMatchObject({ count: null, suppressed: true });
      await http().post(`${base}/waitlist/campaigns`).set(await OPS()).send({ name: 'x', market: 'EG', channel: 'EMAIL' }).expect(403);
    });
  });

  describe('s27 growth measurement', () => {
    beforeEach(async () => { await c.reset(); on(); });
    const iso = (d: string) => `${d}T10:00:00Z`;
    const ev = (eventId: string, type: string, kind: string, id: string, at: string, props: Record<string, unknown> = {}, o: Record<string, unknown> = {}) => ({ eventId, type, version: 1, purpose: 'LAUNCH_MEASUREMENT', subject: { kind, id }, occurredAt: iso(at), channel: 'WEB', market: 'EG', synthetic: true, staff: false, props, ...o });
    const ingest = async (events: object[]) => (await http().post(`${base}/growth/events`).set(await A()).send({ events }).expect(200)).body;
    const window = '?from=2026-11-01T00:00:00Z&to=2026-12-17T00:00:00Z';
    const metric = async (id: string, view = 'TEST_SYNTHETIC') => (await http().get(`${base}/growth/metrics${window}&view=${view}`).set(await OPS()).expect(200)).body.metrics.find((m: { id: string }) => m.id === id);

    it('the dictionary is versioned and purpose scoped', async () => {
      const d = (await http().get(`${base}/growth/dictionary`).set(await OPS()).expect(200)).body;
      expect(d.version).toBe('growth-dictionary/1'); expect(d.events.find((e: { type: string }) => e.type === 'booking.completed')).toMatchObject({ version: 1, subjectKind: 'BOOKING', purposes: ['PRODUCT_ANALYTICS', 'LAUNCH_MEASUREMENT'] });
    });

    it('rejects contact, free-text health queries, document details and tokens; accepts clean events; stores only pseudonyms', async () => {
      const r = await ingest([
        ev('evt_ok_000001', 'account.activated', 'ACCOUNT', 'acc_secret_1', '2026-12-01', { source: 'PROVIDER_INVITE' }),
        ev('evt_bad_00001', 'account.activated', 'ACCOUNT', 'acc_2', '2026-12-01', { email: 'sara@example.com' }), ev('evt_bad_00002', 'portal.session', 'ACCOUNT', 'acc_2', '2026-12-01', { searchQuery: 'diabetes' }),
        ev('evt_bad_00003', 'share.succeeded', 'PERSON', 'p_2', '2026-12-01', { shareToken: 'abc' }), ev('evt_bad_00004', 'made.up', 'PERSON', 'p_2', '2026-12-01'), ev('evt_bad_00005', 'account.activated', 'ACCOUNT', 'acc_3', '2026-12-01', { source: 'PROVIDER_INVITE' }, { purpose: 'ADVERTISING' }),
      ]);
      expect(r.results.map((x: { outcome: string; code?: string }) => x.code ?? x.outcome)).toEqual(['STORED', 'PROP_BANNED', 'PROP_BANNED', 'PROP_BANNED', 'EVENT_NOT_IN_DICTIONARY', 'PURPOSE_NOT_ALLOWED']);
      const rows = await c.prisma.passportGrowthEvent.findMany(); expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain('acc_secret_1'); expect(rows[0].subjectRef).toMatch(/^[0-9a-f]{32}$/);
    });

    it('replay is idempotent, a reused id with different content is refused, a second event for a once-only subject is a duplicate, and delivery order does not matter', async () => {
      const e1 = ev('evt_rep_000001', 'booking.completed', 'BOOKING', 'bk_1', '2026-12-05', { personRef: 'per_1', channel: 'MARKETPLACE' });
      const e0 = ev('evt_rep_000002', 'booking.confirmed', 'BOOKING', 'bk_1', '2026-12-04', { personRef: 'per_1', channel: 'MARKETPLACE', direct: false });
      expect((await ingest([e1, e0])).results.map((x: { outcome: string }) => x.outcome)).toEqual(['STORED', 'STORED']); // completed arrives BEFORE confirmed
      expect((await ingest([e1, e0])).results.map((x: { outcome: string }) => x.outcome)).toEqual(['REPLAYED', 'REPLAYED']);
      expect((await ingest([{ ...e1, props: { personRef: 'per_1', channel: 'DIRECT' } }])).results[0]).toMatchObject({ outcome: 'CONFLICT', code: 'EVENT_ID_REUSED' });
      expect((await ingest([ev('evt_rep_000003', 'booking.completed', 'BOOKING', 'bk_1', '2026-12-05', { personRef: 'per_1', channel: 'MARKETPLACE' })])).results[0].outcome).toBe('DUPLICATE_SUBJECT');
      expect(await c.prisma.passportGrowthEvent.count()).toBe(2);
      expect(await metric('first_confirmed_bookings')).toMatchObject({ value: 1, unit: 'PEOPLE' }); expect(await metric('first_completed_marketplace')).toMatchObject({ value: 1 });
    });

    it('synthetic and staff traffic is excluded from commercial figures; the synthetic view is labelled', async () => {
      await ingest([ev('evt_syn_000001', 'account.activated', 'ACCOUNT', 'a1', '2026-12-01', { source: 'PROVIDER_INVITE' }), ev('evt_syn_000002', 'account.activated', 'ACCOUNT', 'a2', '2026-12-01', { source: 'PROVIDER_INVITE' }, { staff: true, synthetic: false }), ev('evt_real_00001', 'account.activated', 'ACCOUNT', 'a3', '2026-12-01', { source: 'PROVIDER_INVITE' }, { synthetic: false })]);
      expect((await metric('activated_accounts', 'COMMERCIAL')).value).toBe(1); expect((await metric('activated_accounts', 'TEST_SYNTHETIC')).value).toBe(1);
      const m = (await http().get(`${base}/growth/metrics${window}&view=COMMERCIAL`).set(await OPS()).expect(200)).body; expect(m.excluded).toEqual({ synthetic: 1, staff: 1 }); expect(m.label).toBe('COMMERCIAL');
      expect((await http().get(`${base}/growth/metrics${window}&view=TEST_SYNTHETIC`).set(await OPS()).expect(200)).body.label).toBe('TEST_SYNTHETIC_NOT_COMMERCIAL');
      await http().get(`${base}/growth/metrics${window}&view=ALL`).set(await OPS()).expect(400);
    });

    it('opt-out erases what was stored and later events are dropped, including events that only reference the person', async () => {
      await ingest([ev('evt_opt_000001', 'person.linked', 'PERSON', 'per_9', '2026-12-01', { recordRef: 'rec_1' }), ev('evt_opt_000002', 'booking.confirmed', 'BOOKING', 'bk_9', '2026-12-02', { personRef: 'per_9', channel: 'DIRECT', direct: true })]);
      expect(await c.prisma.passportGrowthEvent.count()).toBe(2);
      const o = (await http().post(`${base}/growth/opt-out`).set(await A()).send({ subjects: [{ kind: 'PERSON', id: 'per_9' }] }).expect(200)).body; expect(o.eventsErased).toBe(2);
      expect(await c.prisma.passportGrowthEvent.count()).toBe(0);
      expect((await ingest([ev('evt_opt_000003', 'person.linked', 'PERSON', 'per_9', '2026-12-03', { recordRef: 'rec_1' }), ev('evt_opt_000004', 'booking.confirmed', 'BOOKING', 'bk_10', '2026-12-03', { personRef: 'per_9', channel: 'DIRECT', direct: true })])).results.map((x: { outcome: string }) => x.outcome)).toEqual(['DROPPED_OPT_OUT', 'DROPPED_OPT_OUT']);
      // the person's own opt-out route
      const self = (await http().post('/api/v1/me/passport/analytics/opt-out').set(await c.as('sub_self')).expect(200)).body; expect(self.optedOut).toBe(2);
      expect((await ingest([ev('evt_opt_000005', 'portal.session', 'ACCOUNT', 'sub_self', '2026-12-03')])).results[0].outcome).toBe('DROPPED_OPT_OUT');
    });

    it('hypotheses: raw counts, window, confidence; an immature or small cohort is NOT_EVALUABLE and zero false links is a hard check', async () => {
      const ev40 = Array.from({ length: 40 }, (_, i) => [ev(`evt_inv_${String(i).padStart(5, '0')}`, 'invitation.sent', 'PERSON', `inv_${i}`, '2026-11-20', { source: 'PROVIDER_INVITE', cohort: 'TREATED' }), ...(i < 18 ? [ev(`evt_act_${String(i).padStart(5, '0')}`, 'account.activated', 'ACCOUNT', `inv_${i}`, '2026-11-25', { source: 'PROVIDER_INVITE' })] : [])]).flat();
      for (let i = 0; i < ev40.length; i += 50) await ingest(ev40.slice(i, i + 50));
      const h = (await http().get(`${base}/growth/hypotheses${window}&view=TEST_SYNTHETIC`).set(await OPS()).expect(200)).body;
      expect(h.provisional).toBe(true); expect(h.hypotheses.find((x: { id: string }) => x.id === 'invitation_activation')).toMatchObject({ numerator: 18, denominator: 40, rate: 0.45, status: 'WITHIN', immature: false });
      expect(h.hypotheses.find((x: { id: string }) => x.id === 'return_within_90_days')).toMatchObject({ status: 'NOT_EVALUABLE' }); expect(h.safety).toMatchObject({ status: 'OK', requiredZero: true });
      await ingest([ev('evt_safe_00001', 'safety.false_link_confirmed', 'PERSON', 'per_1', '2026-12-01')]);
      expect((await http().get(`${base}/growth/hypotheses${window}&view=TEST_SYNTHETIC`).set(await OPS()).expect(200)).body.safety).toMatchObject({ falseLinksConfirmed: 1, status: 'INVARIANT_VIOLATED' });
    });

    it('cost per incremental activation and per first completed Marketplace patient, with the attribution window', async () => {
      const events = [...Array.from({ length: 10 }, (_, i) => ev(`evt_ct_${String(i).padStart(6, '0')}`, 'cohort.eligible', 'PERSON', `t${i}`, '2026-11-18', { cohort: 'TREATED' })), ...Array.from({ length: 10 }, (_, i) => ev(`evt_ch_${String(i).padStart(6, '0')}`, 'cohort.eligible', 'PERSON', `h${i}`, '2026-11-18', { cohort: 'HOLDOUT' })),
        ...Array.from({ length: 6 }, (_, i) => ev(`evt_at_${String(i).padStart(6, '0')}`, 'account.activated', 'ACCOUNT', `acct_t${i}`, '2026-11-25', { personRef: `t${i}`, source: 'PROVIDER_INVITE', cohort: 'TREATED' })), ...Array.from({ length: 2 }, (_, i) => ev(`evt_ah_${String(i).padStart(6, '0')}`, 'account.activated', 'ACCOUNT', `acct_h${i}`, '2026-11-25', { personRef: `h${i}`, source: 'PATIENT_SEARCH', cohort: 'HOLDOUT' })),
        ...Array.from({ length: 2 }, (_, i) => ev(`evt_bk_${String(i).padStart(6, '0')}`, 'booking.completed', 'BOOKING', `bk${i}`, '2026-12-01', { personRef: `pp${i}`, channel: 'MARKETPLACE' }))];
      await ingest(events);
      for (const [category, amountMinor] of [['MESSAGING', 3000], ['INCENTIVE', 2000], ['SUPPORT', 1000], ['ATTRIBUTED_ACQUISITION', 4000]] as const) await http().post(`${base}/growth/costs`).set(await A()).send({ category, amountMinor, occurredAt: '2026-11-22T10:00:00Z' }).expect(201);
      // treated 6/10 = 0.6, holdout 2/10 = 0.2 -> incremental = 6 - 0.2 x 10 = 4; total 10000 -> 2500 per incremental activation; 2 first completed Marketplace patients -> 5000 each
      const r = (await http().get(`${base}/growth/costs${window}&view=TEST_SYNTHETIC&attributionWindowDays=14`).set(await OPS()).expect(200)).body;
      expect(r).toMatchObject({ totalCostMinor: 10000, incrementalActivations: 4, costPerIncrementalActivationMinor: 2500, firstCompletedMarketplacePatients: 2, costPerFirstCompletedMarketplacePatientMinor: 5000, attributionWindowDays: 14, label: 'TEST_SYNTHETIC_NOT_COMMERCIAL' });
      expect(r.cohorts).toMatchObject({ treatedRate: 0.6, holdoutRate: 0.2 });
      const comm = (await http().get(`${base}/growth/costs${window}&view=COMMERCIAL`).set(await OPS()).expect(200)).body; expect(comm.totalCostMinor).toBe(0);
      await http().get(`${base}/growth/costs${window}&attributionWindowDays=500`).set(await OPS()).expect(400);
    });

    it('sensitivity model: the editable baseline reproduces 2,340 provider-months, 87,750 activations and 17,550 opt-ins labelled MODELED; edits are validated, versioned and audited', async () => {
      const m = (await http().post(`${base}/growth/model`).set(await OPS()).send({}).expect(200)).body;
      expect(m).toMatchObject({ label: 'MODELED', observed: false, providerMonths: 2340, modeledActivations: 87750, potentialOptIns: 17550, reproducesFounderIllustration: true });
      expect((await http().post(`${base}/growth/model`).set(await OPS()).send({ params: { onboardingLagMonths: 2, monthlyChurnRate: 0.05, unverifiedContactRate: 0.1, bookingConversionRate: 0.3 } }).expect(200)).body).toMatchObject({ reproducesFounderIllustration: false, label: 'MODELED' });
      await http().post(`${base}/growth/model`).set(await OPS()).send({ params: { activationRate: 2 } }).expect(400);
      const s1 = (await http().put(`${base}/growth/scenarios`).set(await A()).send({ name: 'conservative', params: { activationRate: 0.4 } }).expect(200)).body;
      const s2 = (await http().put(`${base}/growth/scenarios`).set(await A()).send({ name: 'conservative', params: { activationRate: 0.35 } }).expect(200)).body;
      expect([s1.version, s2.version]).toEqual([1, 2]); expect(s2.result.modeledActivations).toBe(61425); // 175500 x 0.35
      expect((await http().get(`${base}/growth/scenarios`).set(await OPS()).expect(200)).body.scenarios[0]).toMatchObject({ name: 'conservative', label: 'MODELED', version: 2 });
      expect(await c.prisma.auditLog.count({ where: { action: 'passport_scale.growth.scenario.save' } })).toBe(2);
    });
  });
});
