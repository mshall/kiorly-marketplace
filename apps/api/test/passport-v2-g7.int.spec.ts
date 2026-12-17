import { createCtx, TestCtx } from './harness';

/** PASSPORT V2 g7 (s22 to s25) on a real database. Synthetic data only. */
const FLAGS = ['PASSPORT_V2_CONNECTIVITY_ENABLED', 'PASSPORT_V2_OPS_CONSOLE_ENABLED', 'PASSPORT_V2_ACQUISITION_ENABLED', 'PASSPORT_V2_PROVIDER_TOOLKIT_ENABLED'];
const API = '/api/v1';
const HASH = 'a'.repeat(64);
type Seat = Record<string, unknown>;

describe('passport v2 g7', () => {
  let c: TestCtx;
  const on = () => { for (const f of FLAGS) process.env[f] = 'true'; process.env.SITE_ENVIRONMENT = 'test'; };
  const http = () => c.http();
  const seat = (extra: Seat = {}): Seat => ({ role: 'reception', productScope: 'business', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', organizations: ['org_a'], branches: ['br_1'], ...extra });
  const as = async (sub: string, roles: string[], seats?: Seat[], claims: Seat = {}) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { ...(seats ? { kx_role_assignments: seats } : {}), ...claims } })}` });
  beforeAll(async () => { on(); c = await createCtx(); }, 120_000);
  afterAll(async () => { for (const f of FLAGS) delete process.env[f]; delete process.env.SITE_ENVIRONMENT; await c.close(); });
  beforeEach(async () => { await c.reset(); on(); });
  const SUPER = () => as('sub_super', ['super_admin']);

  describe('s22 connectivity', () => {
    const base = `${API}/me/passport-v2/connectivity`;
    const item = (o: Seat = {}) => ({ kind: 'CHECKIN_DRAFT', idempotencyKey: 'key-1', contextRef: 'visit-1', baseRevision: 1, payloadHash: HASH, clientCreatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), ...o });
    const target = async (o: Seat = {}) => http().put(`${API}/admin/passport-v2/connectivity/targets/visit-1`).set(await SUPER()).send({ orgRef: 'org_a', branchRef: 'br_1', bump: false, ...o }).expect((r) => { if (r.status !== 200) throw new Error(`PUT target ${r.status} ${JSON.stringify(r.body)}`); });

    it('flag off answers 403 FEATURE_DISABLED', async () => { delete process.env.PASSPORT_V2_CONNECTIVITY_ENABLED; await http().get(`${base}/policy`).set(await as('u1', ['reception'], [seat()])).expect(403); on(); });
    it('admits a safe action after re-checking authority and keeps only the payload hash; the repeat is a duplicate, different content under the same key is refused', async () => {
      await target(); const h = await as('u1', ['reception'], [seat()]);
      const a = (await http().post(`${base}/actions`).set(h).send(item()).expect(200)).body;
      expect(a).toMatchObject({ outcome: 'ADMIT', state: 'SYNCED', authorityRechecked: true }); expect(a.admissionRef).toBeTruthy();
      const rows = await c.prisma.passportV2QueuedAction.findMany(); expect(rows).toHaveLength(1); expect(JSON.stringify(rows[0])).not.toMatch(/note|plaintext/);
      expect((await http().post(`${base}/actions`).set(h).send(item()).expect(200)).body).toMatchObject({ outcome: 'DUPLICATE', admissionRef: a.admissionRef });
      expect(await c.prisma.passportV2QueuedAction.count()).toBe(1);
      await http().post(`${base}/actions`).set(h).send(item({ payloadHash: 'b'.repeat(64) })).expect(409);
    });
    it('simultaneous repeated upload still yields one admission', async () => {
      await target(); const h = await as('u1', ['reception'], [seat()]);
      const rs = await Promise.all([1, 2, 3, 4].map(() => http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'race' }))));
      expect(rs.every((r) => r.status === 200)).toBe(true); expect(await c.prisma.passportV2QueuedAction.count({ where: { idempotencyKey: 'race' } })).toBe(1);
    });
    it.each(['TAKE_PAYMENT', 'HOLD_SLOT', 'REDEEM_SESSION', 'VERIFY_IDENTITY', 'GRANT_CONSENT'])('never accepts %s from a queue', async (kind) => {
      await target(); const r = (await http().post(`${base}/actions`).set(await as('u1', ['reception'], [seat()])).send(item({ kind, idempotencyKey: `k-${kind}` })).expect(200)).body;
      expect(r).toMatchObject({ outcome: 'REJECT', code: 'NOT_QUEUEABLE', state: 'REJECTED' });
    });
    it('wrong branch, closed visit, withdrawn consent, unknown target and a record that moved on are each refused with their own code', async () => {
      const h = await as('u1', ['reception'], [seat()]);
      expect((await http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'a' })).expect(200)).body.code).toBe('TARGET_UNKNOWN');
      await target({ branchRef: 'br_2' }); expect((await http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'b' })).expect(200)).body.code).toBe('WRONG_BRANCH');
      await target({ branchRef: 'br_1', closed: true }); expect((await http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'c' })).expect(200)).body.code).toBe('TARGET_CLOSED');
      await target({ closed: false, consentRevoked: true }); expect((await http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'd' })).expect(200)).body.code).toBe('CONSENT_REVOKED');
      await target({ consentRevoked: false, bump: true }); const r = (await http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'e', baseRevision: 1 })).expect(200)).body;
      expect(r).toMatchObject({ outcome: 'CONFLICT', state: 'CONFLICT' }); expect(r.currentRevision).toBeGreaterThan(1);
      await http().post(`${base}/actions/${r.id}/cancel`).set(h).expect(200);
    });
    it('an expired assignment, an expired item and a different signed-in person are refused', async () => {
      await target();
      const expired = await as('u1', ['reception'], [seat({ effectiveUntil: new Date(Date.now() - 1000).toISOString() })]);
      expect(['ASSIGNMENT_EXPIRED', 'NO_ACTIVE_SEAT']).toContain((await http().post(`${base}/actions`).set(expired).send(item({ idempotencyKey: 'x' })).expect(200)).body.code);
      const h = await as('u1', ['reception'], [seat()]);
      expect((await http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'y', expiresAt: new Date(Date.now() - 1000).toISOString() })).expect(200)).body).toMatchObject({ outcome: 'EXPIRE', state: 'EXPIRED' });
      expect((await http().post(`${base}/actions`).set(h).send(item({ idempotencyKey: 'z', sessionLocked: true })).expect(200)).body.code).toBe('SESSION_LOCKED');
      const other = await as('u2', ['reception'], [seat()]); // u2 has a separate key space: u1's queue is never visible
      expect((await http().get(`${base}/actions`).set(other).expect(200)).body.items).toEqual([]);
    });
  });

  describe('s23 operations console', () => {
    const base = `${API}/admin/passport-v2/ops-console`;
    const open = (o: Seat = {}) => ({ queue: 'DUPLICATES', reason: 'SAME_PHONE', subjectRef: 'subject_ref_01', sourceRef: 'source_ref_01', market: 'EG', orgRef: 'org_a', branchRef: 'br_1', summary: { reasonCode: 'SAME_PHONE', count: 2 }, nextStep: 'REVIEW_EVIDENCE', ...o });
    const seatId = async () => as('op_id', ['passport_ops_identity']);
    it('opens a case idempotently with a safe summary and refuses clinical-looking summary keys', async () => {
      const h = await SUPER();
      const a = (await http().post(`${base}/cases`).set(h).send(open()).expect(200)).body; expect(a.created).toBe(true); expect(a.case.priority).toBe('P3');
      expect((await http().post(`${base}/cases`).set(h).send(open()).expect(200)).body.created).toBe(false);
      expect((await http().post(`${base}/cases`).set(h).send(open({ sourceRef: 'source_ref_02', summary: { diagnosis: 'x' } })).expect(400)).body.code).toBe('SUMMARY_KEY_FORBIDDEN');
      expect(await c.prisma.passportV2OpsCase.count()).toBe(1);
    });
    it('a seat sees only its own queues; wrong-branch staff cannot find a case', async () => {
      const sup = await SUPER(); const id = (await http().post(`${base}/cases`).set(sup).send(open()).expect(200)).body.case.id;
      const priv = await as('op_priv', ['passport_ops_privacy']); expect((await http().get(`${base}/cases`).set(priv).expect(200)).body.items).toEqual([]);
      await http().get(`${base}/cases/${id}`).set(priv).expect(404);
      const wrong = await as('op_wrong', ['passport_ops_identity'], [{ role: 'passport_ops_identity', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', branches: ['br_9'] }]);
      await http().get(`${base}/cases/${id}`).set(wrong).expect(404);
      await http().post(`${base}/cases/${id}/actions/CLAIM`).set(wrong).send({}).expect(404);
      const ok = await as('op_ok', ['passport_ops_identity'], [{ role: 'passport_ops_identity', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', branches: ['br_1'] }]);
      expect((await http().get(`${base}/cases/${id}`).set(ok).expect(200)).body.case.id).toBe(id);
    });
    it('two operators claiming at once: exactly one wins, the other is told the case changed', async () => {
      const sup = await SUPER(); const id = (await http().post(`${base}/cases`).set(sup).send(open()).expect(200)).body.case.id;
      const a = await as('op_a', ['passport_ops_identity']), b = await as('op_b', ['passport_ops_identity']);
      const [r1, r2] = await Promise.all([http().post(`${base}/cases/${id}/actions/CLAIM`).set(a).send({ expectedVersion: 1 }), http().post(`${base}/cases/${id}/actions/CLAIM`).set(b).send({ expectedVersion: 1 })]);
      expect([r1.status, r2.status].sort()).toEqual([200, 409]);
      const row = await c.prisma.passportV2OpsCase.findUniqueOrThrow({ where: { id } }); expect(row.state).toBe('CLAIMED'); expect(['op_a', 'op_b']).toContain(row.ownerSub);
      expect(await c.prisma.passportV2OpsCaseEvent.count({ where: { caseId: id, action: 'CLAIM' } })).toBe(1);
    });
    it('a disputed merge needs a different second person; escalation never touches a clinical document', async () => {
      const sup = await SUPER(); const id = (await http().post(`${base}/cases`).set(sup).send(open({ queue: 'DUPLICATES', reason: 'DISPUTED_MERGE', sourceRef: 'source_ref_03', summary: { reasonCode: 'DISPUTED_MERGE' } })).expect(200)).body.case.id;
      const a = await as('op_a', ['passport_ops_identity']), b = await as('op_b', ['passport_ops_identity']);
      await http().post(`${base}/cases/${id}/actions/CLAIM`).set(a).send({}).expect(200);
      const p = (await http().post(`${base}/cases/${id}/actions/RESOLVE`).set(a).send({ resolution: 'Unmerge confirmed' }).expect(200)).body; expect(p.case.state).toBe('CLAIMED'); expect(p.case.awaitingSecondReview).toBe(true);
      await http().post(`${base}/cases/${id}/actions/APPROVE_RESOLUTION`).set(a).send({}).expect(409);
      expect((await http().post(`${base}/cases/${id}/actions/APPROVE_RESOLUTION`).set(b).send({}).expect(200)).body.case.state).toBe('RESOLVED');
      const re = (await http().post(`${base}/cases/${id}/actions/REOPEN`).set(b).send({}).expect(200)).body; expect(re.case).toMatchObject({ state: 'REOPENED', reopenCount: 1 });
      const esc = await http().post(`${base}/cases/${id}/actions/CLAIM`).set(a).send({}).expect(200); expect(esc.body.case.state).toBe('CLAIMED');
      const e = (await http().post(`${base}/cases/${id}/actions/ESCALATE`).set(a).send({ escalateToRole: 'passport_ops_privacy', note: 'fraud concern, call 01012345678' }).expect(200)).body;
      expect(e.case.state).toBe('ESCALATED'); expect(JSON.stringify(e)).not.toContain('01012345678');
      expect(await c.prisma.auditLog.count({ where: { action: { startsWith: 'passport_v2.ops.case' } } })).toBeGreaterThan(5);
    });
    it('exceptional access needs fresh MFA, a purpose, a bounded expiry and a different reviewer; nothing is served', async () => {
      const sup = await SUPER(); const id = (await http().post(`${base}/cases`).set(sup).send(open({ queue: 'SUSPECTED_UNAUTHORIZED_ACCESS', reason: 'UNUSUAL_ACCESS', sourceRef: 'source_ref_04', summary: { reasonCode: 'UNUSUAL_ACCESS' } })).expect(200)).body.case.id;
      const stale = await as('sub_sup2', ['super_admin'], undefined, { acr: 'urn:kiorex:acr:pwd', amr: ['otp'], auth_time: Math.floor(Date.now() / 1000) - 7200 });
      await http().post(`${base}/cases/${id}/exceptional-access`).set(stale).send({ purpose: 'SAFETY_INVESTIGATION', ttlMinutes: 30, scopeRef: 'item_ref_0001' }).expect(403);
      await http().post(`${base}/cases/${id}/exceptional-access`).set(sup).send({ purpose: 'CURIOSITY', ttlMinutes: 30, scopeRef: 'item_ref_0001' }).expect(400);
      await http().post(`${base}/cases/${id}/exceptional-access`).set(sup).send({ purpose: 'LEGAL_REQUEST', ttlMinutes: 600, scopeRef: 'item_ref_0001' }).expect(400);
      const rq = (await http().post(`${base}/cases/${id}/exceptional-access`).set(sup).send({ purpose: 'SAFETY_INVESTIGATION', ttlMinutes: 30, scopeRef: 'item_ref_0001' }).expect(201)).body;
      await http().post(`${base}/exceptional-access/${rq.id}/approve`).set(sup).expect(409); // same person
      const rev = await as('sub_rev', ['super_admin']);
      expect((await http().post(`${base}/exceptional-access/${rq.id}/approve`).set(rev).expect(200)).body.status).toBe('APPROVED');
      await http().post(`${base}/exceptional-access/${rq.id}/reject`).set(rev).expect(409);
      const g = (await http().get(`${base}/cases/${id}`).set(sup).expect(200)).body; expect(g.exceptionalAccess[0]).toMatchObject({ status: 'APPROVED', active: true });
    });
  });

  describe('s24 acquisition economics', () => {
    const base = `${API}/admin/passport-v2/acquisition`;
    const ev = (i: number, o: Seat = {}) => ({ eventKey: `ev_${i}`, stage: 'ACTIVATED', product: 'CLINIC', facility: 'org_a', branch: 'br_1', channel: 'SMS', recordRef: `rec_${i}`, occurredAt: new Date().toISOString(), synthetic: false, ...o });
    it('keeps synthetic out of the commercial view, dedupes only through verified mappings, and suppresses small groups', async () => {
      const h = await SUPER();
      const batch = [...Array.from({ length: 12 }, (_, i) => ev(i, { personRef: `p_${i}`, verifiedMapping: true })), ...Array.from({ length: 12 }, (_, i) => ev(100 + i, { product: 'LAB', facility: 'org_b', personRef: `p_${i}`, verifiedMapping: true })), ...Array.from({ length: 30 }, (_, i) => ev(200 + i, { synthetic: true })), ev(300, { personRef: 'p_x' })];
      const r = (await http().post(`${base}/events`).set(h).send({ events: batch }).expect(200)).body.results;
      expect(r.filter((x: { outcome: string }) => x.outcome === 'STORED')).toHaveLength(54); expect(r.at(-1)).toMatchObject({ outcome: 'REJECTED', code: 'UNVERIFIED_MAPPING' });
      expect((await http().post(`${base}/events`).set(h).send({ events: [ev(0, { personRef: 'p_0', verifiedMapping: true })] }).expect(200)).body.results[0].outcome).toBe('REPLAYED');
      const f = (await http().get(`${base}/funnel?groupBy=product`).set(h).expect(200)).body;
      expect(f.label).toBe('COMMERCIAL'); expect(f.unique.activated).toBe(12); expect(f.channelSums.activated).toBe(24); expect(f.overlap.activated).toBe(12);
      const t = (await http().get(`${base}/funnel?view=TEST_SYNTHETIC`).set(h).expect(200)).body; expect(t.label).toBe('TEST_SYNTHETIC_NOT_COMMERCIAL'); expect(t.total.activatedPeople).toBe(30);
      const raw = JSON.stringify(await c.prisma.passportV2AcquisitionEvent.findMany()); expect(raw).not.toContain('p_1"'); expect(raw).not.toContain('rec_1"');
    });
    it('the fixture shows the stated counts and that their sum is not unique growth; unit costs state missing denominators', async () => {
      const h = await SUPER(); const r = (await http().get(`${base}/fixture`).set(h).expect(200)).body;
      expect(r.channelSumActivated).toBe(22900); expect(r.uniqueActivated).toBe(22900 - 4150); expect(r.commercialView).toMatch(/EMPTY/);
      expect(r.byProduct.find((p: { product: string }) => p.product === 'CLINIC')).toMatchObject({ eligible: 10000, activated: 5500 });
      await http().post(`${base}/costs`).set(h).send({ kind: 'MESSAGING', amountMinor: 1000, product: 'CLINIC', channel: 'SMS', synthetic: false }).expect(201);
      const u = (await http().get(`${base}/unit-costs`).set(h).expect(200)).body; expect(u.unitCosts.find((x: { id: string }) => x.id === 'cost_per_invitation').valueMinor).toBeNull();
      delete process.env.SITE_ENVIRONMENT; process.env.SITE_ENVIRONMENT = 'prod'; await http().get(`${base}/fixture`).set(h).expect(403); process.env.SITE_ENVIRONMENT = 'test';
    });
  });

  describe('s25 provider growth toolkit', () => {
    const base = (o = 'org_a') => `${API}/provider/passport-v2/toolkit/${o}`;
    const owner = () => as('owner_a', ['clinic_admin'], [seat({ role: 'clinic_admin' })]);
    it('is tenant scoped: another organization answers 404 for every route', async () => {
      const other = await as('owner_b', ['clinic_admin'], [seat({ role: 'clinic_admin', organizations: ['org_b'] })]);
      for (const p of ['metrics', 'profile', 'join-codes', 'training']) await http().get(`${base()}/${p}`).set(other).expect(404);
      await http().put(`${base()}/profile`).set(other).send({ displayName: 'Mine now' }).expect(404);
    });
    it('profile, join code, poster per language and size, training, and a public branded context that redeems nothing', async () => {
      const h = await owner();
      await http().post(`${base()}/join-codes`).set(h).send({ locale: 'ar' }).expect(400);
      await http().put(`${base()}/profile`).set(h).send({ displayName: 'Nile Clinic', brandColor: '#1d3a8a', languages: ['ar', 'en'], hoursSet: true, servicesCount: 4, addressSet: true, contactSet: true }).expect(200);
      expect((await http().get(`${base()}/profile`).set(h).expect(200)).body.displayName).toBe('Nile Clinic');
      const code = (await http().post(`${base()}/join-codes`).set(h).send({ locale: 'ar', branchRef: 'br_1', branchName: 'Maadi' }).expect(201)).body; expect(code.code).toMatch(/^[a-z2-9]{10}$/); expect(code.url).toContain(`/p/join/${code.code}`);
      const p = (await http().get(`${base()}/posters/${code.code}?size=A4`).set(h).expect(200)).body; expect(p.svg).toContain('width="210mm"'); expect(p.svg).toContain('direction="rtl"'); expect(p.svg).toContain('Maadi'); expect(p.check.ok).toBe(true); expect(p.translation).toBe('REVIEW_PENDING');
      expect((await http().get(`${base()}/posters/${code.code}?size=CARD`).set(h).expect(200)).body.svg).toContain('width="85.6mm"'); await http().get(`${base()}/posters/${code.code}?size=B0`).set(h).expect(400);
      expect((await http().get(`${base()}/training?locale=fr`).set(h).expect(200)).body.modules).toHaveLength(3);
      const pub = (await http().get(`${API}/public/passport-v2/join/${code.code}`).expect(200)).body; expect(pub).toMatchObject({ organization: { displayName: 'Nile Clinic' }, branchName: 'Maadi', rtl: true });
      expect(JSON.stringify(pub)).not.toMatch(/org_a|br_1/);
      await http().get(`${API}/public/passport-v2/join/${code.code}`).expect(200);
      expect((await c.prisma.passportV2JoinCode.findUniqueOrThrow({ where: { code: code.code } })).scans).toBe(2);
      await http().delete(`${base()}/join-codes/${code.code}`).set(h).expect(200); await http().get(`${API}/public/passport-v2/join/${code.code}`).expect(404);
      await http().get(`${API}/public/passport-v2/join/zzzzzzzzzz`).expect(404);
      expect((await http().post(`${base()}/copy-check`).set(h).send({ text: 'Link now and get a free checkup' }).expect(200)).body.ok).toBe(false);
    });
    it('metrics carry MEASURED, ESTIMATED or UNAVAILABLE labels, with a stated baseline for time saved', async () => {
      const h = await owner(); await SUPER();
      await http().post(`${API}/admin/passport-v2/acquisition/events`).set(await SUPER()).send({ events: Array.from({ length: 5 }, (_, i) => ({ eventKey: `t_${i}`, stage: 'ACTIVATED', product: 'CLINIC', facility: 'org_a', branch: 'br_1', channel: 'SMS', recordRef: `r${i}`, occurredAt: new Date().toISOString(), synthetic: false })) }).expect(200);
      await http().post(`${base()}/records`).set(h).send({ type: 'counter', kind: 'SELF_CHECKIN', count: 3 }).expect(201); await http().post(`${base()}/records`).set(h).send({ type: 'counter', kind: 'ELIGIBLE_ARRIVAL', count: 10 }).expect(201); await http().post(`${base()}/records`).set(h).send({ type: 'counter', kind: 'REGISTRATION_COMPLETED', count: 5 }).expect(201);
      await http().post(`${base()}/records`).set(h).send({ type: 'sample', kind: 'REGISTRATION_SECONDS_PASSPORT', value: 15 }).expect(201); await http().post(`${base()}/records`).set(h).send({ type: 'sample', kind: 'SATISFACTION_1_5', value: 9 }).expect(400);
      const m = Object.fromEntries((await http().get(`${base()}/metrics`).set(h).expect(200)).body.metrics.map((x: { id: string }) => [x.id, x]));
      expect(m.linked_patients).toMatchObject({ value: 5, label: 'MEASURED' }); expect(m.self_check_in).toMatchObject({ value: 30, label: 'MEASURED' }); expect(m.time_saved_seconds).toMatchObject({ label: 'ESTIMATED', value: 75 * 5 }); expect(m.time_saved_seconds.baseline).toMatch(/ASSUMED/);
      expect(m.private_satisfaction.label).toBe('UNAVAILABLE'); expect(m.communication_cost.label).toBe('UNAVAILABLE');
    });
  });
});
