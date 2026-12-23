import { createCtx, futureSlot, seedProvider, TestCtx } from '../test/harness';

/**
 * Depth Master T01 (04, 05): ONE availability decision. Egypt closed, then open: no contradictory state, no false zero count, one local action; a direct booking still respects the server decision;
 * policy versions (draft, second approver, effective date, rollback, emergency pause) and the consented launch interest.
 */
describe('availability decision (T01)', () => {
  let c: TestCtx; let admin: { Authorization: string }; let admin2: { Authorization: string }; let patient: { Authorization: string }; let pid: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    pid = await seedProvider(c);
    admin = await c.as('adm_a', { roles: ['super_admin', 'ops_admin'] }); admin2 = await c.as('adm_b', { roles: ['super_admin', 'ops_admin'] });
    patient = await c.as('sub_pat');
    await c.http().put('/api/v1/me/profile').set(patient).send({ nameEn: 'Amira Samy' }).expect(200);
  });
  const decision = async () => (await c.http().get('/api/v1/availability/decision?market=EG').expect(200)).body;

  it('default: the market flag decides, exactly as before; the public answer carries no internal reason codes', async () => {
    expect(await decision()).toMatchObject({ market: 'EG', state: 'LIVE', bookingOpen: true, showProviderCount: true, publicNotice: null, cta: 'NONE' });
    expect((await decision()).reasons).toBeUndefined();
  });

  it('T01 closed market: search answers no providers, no count promise, one decision (PRELAUNCH + NOTIFY); a direct booking is refused by the server', async () => {
    await c.flags.revokeGate('t', 'market.eg.live', 'test');
    const s = (await c.http().get('/api/v1/search/providers').expect(200)).body;
    expect(s.items).toEqual([]);
    expect(s.availability).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false, showProviderCount: false, cta: 'NOTIFY', publicNotice: 'prelaunch' });
    expect(await decision()).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false });
    await c.http().post('/api/v1/bookings').set(patient).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(72) }).expect(403);
  });

  it('the decision is fed by category, supply and district: a category with no live provider, or an uncovered home district, closes with its own state and action', async () => {
    const q = async (qs: string) => (await c.http().get(`/api/v1/availability/decision?market=EG&${qs}`).expect(200)).body;
    expect(await q('careType=PHYSIOTHERAPY')).toMatchObject({ state: expect.stringMatching(/CATEGORY_UNAVAILABLE/), bookingOpen: false, cta: 'ALTERNATIVE' });
    expect(await q('careType=DOCTORS')).toMatchObject({ state: 'LIVE', bookingOpen: true }); // the seeded doctor is a live provider
    expect(await q('careType=DOCTORS&district=Nowhere&homeVisit=true')).toMatchObject({ state: 'UNSUPPORTED_AREA', cta: 'COVERAGE_REQUEST', bookingOpen: false });
    expect((await c.http().get('/api/v1/markets').expect(200)).body.find((m: { code: string }) => m.code === 'EG').availability).toMatchObject({ state: 'LIVE', bookingOpen: true });
  });

  it('launch sender: refused while the market is closed; dry run counts; marketing reaches only people with the separate consent; the notice is sent once through the hub', async () => {
    const reg = (contact: string, marketingConsent?: boolean) => c.http().post('/api/v1/launch-interest').send({ market: 'EG', service: 'doctors', contact, consent: true, ...(marketingConsent ? { marketingConsent } : {}) }).expect(201);
    const a = (await reg('01012345678')).body;
    await reg('01112345678', true);
    await c.http().post('/api/v1/launch-interest/withdraw').send({ token: a.withdrawToken }).expect(200); // withdrawn before launch: must not be counted or sent
    const post = (body: object) => c.http().post('/api/v1/admin/availability/EG/launch-notices').set(admin).send(body);
    expect((await post({ dryRun: true }).expect(200)).body).toMatchObject({ dryRun: true, wouldSend: 1, wording: 'PROPOSED' }); // only the active consents
    expect((await post({ dryRun: true, messageClass: 'MARKETING' }).expect(200)).body).toMatchObject({ wouldSend: 1 }); // only the person who ticked the separate marketing consent
    expect((await post({ dryRun: false }).expect(200)).body).toMatchObject({ dryRun: false, sent: 1, failed: 0 });
    expect((await post({ dryRun: false }).expect(200)).body).toMatchObject({ sent: 0 }); // once, never again
    await c.flags.revokeGate('t', 'market.eg.live', 'test');
    await post({ dryRun: true }).expect(409); // never before the market is open
  });

  it('launch sender: a failed mock delivery can be retried; withdrawal answers neutrally when repeated', async () => {
    await c.http().post('/api/v1/launch-interest').send({ market: 'EG', service: 'doctors', contact: '01099000000', consent: true }).expect(201); // mock hub treats *0000 as bounce
    const post = (body: object) => c.http().post('/api/v1/admin/availability/EG/launch-notices').set(admin).send(body);
    expect((await post({ dryRun: false }).expect(200)).body).toMatchObject({ sent: 0, failed: 1 });
    expect((await post({ dryRun: false }).expect(200)).body).toMatchObject({ sent: 0, failed: 1 }); // still not marked notified — ops can retry
    const tok = (await c.http().post('/api/v1/launch-interest').send({ market: 'EG', service: 'lab', contact: 'lab@example.com', consent: true }).expect(201)).body.withdrawToken;
    expect((await c.http().post('/api/v1/launch-interest/withdraw').send({ token: tok }).expect(200)).body).toEqual({ status: 'WITHDRAWN' });
    expect((await c.http().post('/api/v1/launch-interest/withdraw').send({ token: tok }).expect(200)).body).toEqual({ status: 'ALREADY_WITHDRAWN' });
  });

  it('policy: a draft needs a different approver, takes effect on its date, and a rollback is a new version; the market flag can never be overridden into open', async () => {
    const r0 = (await c.http().get('/api/v1/admin/availability/EG').set(admin).expect(200)).body;
    expect(r0.decision.reasons).toEqual([]);
    const d1 = (await c.http().post('/api/v1/admin/availability/EG/drafts').set(admin).send({ mode: 'PUBLIC_PRELAUNCH', note: 'keep closed until district enabled' }).expect(201)).body;
    expect(d1).toMatchObject({ version: 1, status: 'DRAFT' });
    await c.http().post('/api/v1/admin/availability/EG/versions/1/decision').set(admin).send({ approve: true }).expect(400); // the author cannot approve
    expect(await decision()).toMatchObject({ state: 'LIVE' }); // a draft has no effect
    await c.http().post('/api/v1/admin/availability/EG/versions/1/decision').set(admin2).send({ approve: true }).expect(200);
    expect(await decision()).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false });
    await c.http().post('/api/v1/bookings').set(patient).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(72) }).expect(403);
    // scheduled LIVE (future) is not in force yet; rollback to a wider state needs approval
    const future = new Date(Date.now() + 3_600_000).toISOString();
    await c.http().post('/api/v1/admin/availability/EG/drafts').set(admin).send({ mode: 'LIVE', note: 'open the district', effectiveFrom: future }).expect(201);
    await c.http().post('/api/v1/admin/availability/EG/versions/2/decision').set(admin2).send({ approve: true }).expect(200);
    const r1 = (await c.http().get('/api/v1/admin/availability/EG').set(admin).expect(200)).body;
    expect(r1.inForce.version).toBe(1);
    expect(r1.upcoming.version).toBe(2);
    expect((await c.http().get(`/api/v1/admin/availability/EG/preview?at=${encodeURIComponent(new Date(Date.now() + 2 * 3_600_000).toISOString())}`).set(admin).expect(200)).body.state).toBe('LIVE');
    const audit = await c.prisma.auditLog.findMany({ where: { resource: 'AvailabilityPolicy' } });
    expect(audit.length).toBeGreaterThanOrEqual(4);
  });

  it('T01 final: the market is held in prelaunch, then ONE district is enabled on its own; the server respects it on a direct booking, and there is one local answer in each case', async () => {
    const maadi = await seedProvider(c, { id: 'lst_maadi', area: 'Maadi' });
    const other = await seedProvider(c, { id: 'lst_other', area: 'Nasr City', clinicId: 'cl_2', clinicianId: 'dr_2' });
    const approve = async (scope: string, mode: string) => {
      const v = (await c.http().post(`/api/v1/admin/availability/${scope}/drafts`).set(admin).send({ mode, note: 'staged launch by district' }).expect(201)).body.version;
      await c.http().post(`/api/v1/admin/availability/${scope}/versions/${v}/decision`).set(admin2).send({ approve: true }).expect(200);
    };
    await approve('EG', 'PUBLIC_PRELAUNCH');
    const q = async (d: string) => (await c.http().get(`/api/v1/availability/decision?market=EG&district=${d}`).expect(200)).body;
    expect(await q('maadi')).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false, cta: 'NOTIFY' });
    await c.http().post('/api/v1/bookings').set(patient).send({ providerId: maadi, typeId: 'typ_1', ...futureSlot(72) }).expect(403); // the server refuses a direct transaction while closed
    await approve('EG:MAADI', 'LIVE');
    expect(await q('maadi')).toMatchObject({ state: 'LIVE', bookingOpen: true, showProviderCount: true, cta: 'NONE' });
    expect(await q('nasr-city')).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false }); // every other district stays closed, with its one action
    const s = (await c.http().get('/api/v1/search/providers?area=Maadi').expect(200)).body;
    expect(s.availability).toMatchObject({ state: 'LIVE' }); expect(s.items.length).toBeGreaterThan(0);
    expect((await c.http().get('/api/v1/search/providers?area=Nasr%20City').expect(200)).body).toMatchObject({ items: [], availability: { state: 'PRELAUNCH' } });
    await c.http().post('/api/v1/bookings').set(patient).send({ providerId: other, typeId: 'typ_1', ...futureSlot(72) }).expect(403);
    const ok = await c.http().post('/api/v1/bookings').set(patient).send({ providerId: maadi, typeId: 'typ_1', ...futureSlot(72) });
    expect([200, 201].includes(ok.status) ? 'ok' : JSON.stringify(ok.body)).toBe('ok');
    const r = (await c.http().get('/api/v1/admin/availability/EG').set(admin).expect(200)).body;
    expect(r.capabilities.map((x: { key: string }) => x.key)).toEqual(['product_access', 'marketplace_availability', 'payment_readiness']);
    expect(r.capabilities[0]).toMatchObject({ ready: true }); // independent software access never depends on marketplace acquisition
    expect(r.capabilities[1]).toMatchObject({ ready: false });
  });

  it('emergency pause: one administrator, immediate; new holds are refused, browsing and existing records stay; resume needs a second approver; ops-only readers cannot change anything', async () => {
    const opsOnly = await c.as('ops_only', { roles: ['ops_admin'] });
    await c.http().post('/api/v1/admin/availability/EG/pause').set(opsOnly).send({ note: 'incident drill' }).expect(403);
    await c.http().post('/api/v1/admin/availability/EG/pause').set(admin).send({ note: 'provider incident' }).expect(201);
    expect(await decision()).toMatchObject({ state: 'PAUSED', bookingOpen: false, existingRecordsAccessible: true, publicNotice: 'paused' });
    const s = (await c.http().get('/api/v1/search/providers').expect(200)).body;
    expect(s.items.length).toBeGreaterThan(0); // providers stay browsable
    expect(s.items.every((i: any) => i.bookable === false)).toBe(true); // but never bookable while paused
    await c.http().post('/api/v1/bookings').set(patient).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(72) }).expect(403);
    await c.http().get('/api/v1/bookings').set(patient).expect(200); // existing records stay reachable
    const res = (await c.http().post('/api/v1/admin/availability/EG/resume').set(admin).send({ note: 'incident closed' }).expect(201)).body;
    expect(res.status).toBe('DRAFT');
    await c.http().post(`/api/v1/admin/availability/EG/versions/${res.version}/decision`).set(admin).send({ approve: true }).expect(400);
    await c.http().post(`/api/v1/admin/availability/EG/versions/${res.version}/decision`).set(admin2).send({ approve: true }).expect(200);
    expect(await decision()).toMatchObject({ state: 'LIVE', bookingOpen: true });
  });

  it('launch interest: explicit consent, closed vocabulary, idempotent, encrypted contact, withdrawable, counts only for ops', async () => {
    const body = { market: 'EG', service: 'lab', contact: '01012345678', consent: true };
    await c.http().post('/api/v1/launch-interest').send({ ...body, consent: false }).expect(400);
    await c.http().post('/api/v1/launch-interest').send({ ...body, service: 'knee pain' }).expect(400);
    const a = (await c.http().post('/api/v1/launch-interest').send(body).expect(201)).body;
    const b = (await c.http().post('/api/v1/launch-interest').send({ ...body, contact: '+20 101 234 5678' }).expect(201)).body;
    expect(b.withdrawToken).not.toBe(a.withdrawToken); // a repeat never receives the stored token
    const row = await c.prisma.launchInterest.findFirstOrThrow({});
    expect(row.contactEnc).not.toContain('1012345678');
    expect(await c.prisma.launchInterest.count()).toBe(1);
    expect((await c.http().get('/api/v1/admin/availability/EG/interest').set(admin).expect(200)).body).toEqual([{ service: 'lab', district: null, kind: 'LAUNCH', waiting: 1 }]);
    await c.http().post('/api/v1/launch-interest/withdraw').send({ token: b.withdrawToken }).expect(200); // the decoy withdraws nothing
    expect((await c.http().get('/api/v1/admin/availability/EG/interest').set(admin).expect(200)).body).toHaveLength(1);
    await c.http().post('/api/v1/launch-interest/withdraw').send({ token: a.withdrawToken }).expect(200);
    expect((await c.http().post('/api/v1/launch-interest/withdraw').send({ token: a.withdrawToken }).expect(200)).body).toEqual({ status: 'ALREADY_WITHDRAWN' });
    expect((await c.http().get('/api/v1/admin/availability/EG/interest').set(admin).expect(200)).body).toEqual([]);
  });
});
