import { createCtx, TestCtx } from './harness';

/** PASSPORT V3 g5 section 11 (Patient App & Marketplace Growth) on a real database. Synthetic data only. */
const FLAG = 'PASSPORT_V3_APP_GROWTH_ENABLED';
const API = '/api/v1';
type R = Record<string, unknown>;

describe('passport v3 g5 app growth', () => {
  let c: TestCtx;
  const http = () => c.http();
  const as = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles })}` });
  beforeAll(async () => { process.env[FLAG] = 'true'; c = await createCtx(); }, 120_000);
  afterAll(async () => { delete process.env[FLAG]; await c.close(); });
  beforeEach(async () => { await c.reset(); process.env[FLAG] = 'true'; });
  const now = () => new Date(Date.now() - 60_000).toISOString();
  const ev = (o: R = {}): R => ({ eventId: `evt_${Math.random().toString(36).slice(2, 12)}`, type: 'app.session', version: 1, subject: { kind: 'ACCOUNT', id: 'client-claims-this' }, occurredAt: now(), channel: 'MOBILE', market: 'EG', synthetic: true, staff: false, consent: 'GRANTED', props: { personRef: 'client-claims-person', installationRef: 'inst_1', deviceRef: 'dev_1' }, ...o });
  const me = `${API}/me/passport-v3/app-growth`; const adm = `${API}/admin/passport-v3/app-growth`;

  it('flag off answers 403 FEATURE_DISABLED', async () => {
    delete process.env[FLAG];
    const r = await http().post(`${me}/events`).set(await as('p1', ['patient'])).send({ events: [ev()] }).expect(403);
    expect(JSON.stringify(r.body)).toMatch(/FEATURE_DISABLED/);
  });

  it('the server derives account and person from the session, stores only pseudonyms, and a replay is idempotent', async () => {
    const h = await as('patient_sub_1', ['patient']); const e = ev({ eventId: 'evt_replay_0001' });
    const a = (await http().post(`${me}/events`).set(h).send({ events: [e] }).expect(200)).body;
    expect(a.results[0]).toMatchObject({ outcome: 'STORED' });
    expect((await http().post(`${me}/events`).set(h).send({ events: [e] }).expect(200)).body.results[0]).toMatchObject({ outcome: 'REPLAYED' });
    const rows = await c.prisma.passportV3AppGrowthEvent.findMany(); expect(rows).toHaveLength(1);
    const json = JSON.stringify(rows[0]);
    expect(json).not.toContain('patient_sub_1'); expect(json).not.toContain('client-claims'); expect(json).not.toContain('inst_1');
    expect(rows[0]!.staff).toBe(false);
    const changed = { ...e, props: { personRef: 'x', installationRef: 'inst_2', deviceRef: 'dev_1' } };
    expect((await http().post(`${me}/events`).set(h).send({ events: [changed] }).expect(200)).body.results[0]).toMatchObject({ outcome: 'CONFLICT' });
  });

  it('consent other than GRANTED stores nothing; server-origin types and unsafe properties are refused from the app', async () => {
    const h = await as('p2', ['patient']);
    const r = (await http().post(`${me}/events`).set(h).send({ events: [
      ev({ consent: 'DENIED' }), ev({ consent: 'UNKNOWN' }),
      ev({ type: 'booking.marketplace_confirmed', subject: { kind: 'BOOKING', id: 'b1' }, props: { personRef: 'p' } }),
      ev({ props: { personRef: 'p', installationRef: 'i', deviceRef: 'd', diagnosis: 'x' } }),
      ev({ type: 'app.meaningful_use', props: { personRef: 'p', action: 'VIEW_PASSPORT', documentName: 'lab.pdf' } }),
    ] }).expect(200)).body.results as { outcome: string; code?: string }[];
    expect(r.map((x) => x.outcome)).toEqual(['DROPPED_NO_CONSENT', 'DROPPED_NO_CONSENT', 'REJECTED', 'REJECTED', 'REJECTED']);
    expect(r[2]!.code).toBe('TYPE_NOT_ALLOWED_FROM_APP'); expect(r[3]!.code).toBe('PROP_BANNED'); expect(r[4]!.code).toBe('PROP_BANNED');
    expect(await c.prisma.passportV3AppGrowthEvent.count()).toBe(0);
  });

  it('a signed-in ops user is marked staff by the server whatever the client says', async () => {
    await http().post(`${me}/events`).set(await as('ops_1', ['ops_admin'])).send({ events: [ev({ staff: false })] }).expect(200);
    expect((await c.prisma.passportV3AppGrowthEvent.findFirst())!.staff).toBe(true);
  });

  it('opt-out erases what was stored, is shared with ps-07 measurement, and later events are dropped', async () => {
    const h = await as('p3', ['patient']);
    await http().post(`${me}/events`).set(h).send({ events: [ev(), ev({ type: 'passport.activated', props: { personRef: 'x' } })] }).expect(200);
    expect(await c.prisma.passportV3AppGrowthEvent.count()).toBe(2);
    expect((await http().post(`${me}/opt-out`).set(h).expect(200)).body).toMatchObject({ optedOut: true, eventsErased: 2 });
    expect(await c.prisma.passportV3AppGrowthEvent.count()).toBe(0);
    expect((await http().post(`${me}/events`).set(h).send({ events: [ev()] }).expect(200)).body.results[0]).toMatchObject({ outcome: 'DROPPED_OPT_OUT' });
    expect(await c.prisma.passportGrowthOptOut.count()).toBeGreaterThanOrEqual(2);
  });

  it('the view needs an ops role; patients and anonymous callers are refused', async () => {
    await http().get(`${adm}/view`).expect(401);
    await http().get(`${adm}/view`).set(await as('p4', ['patient'])).expect(403);
    await http().get(`${adm}/dictionary`).set(await as('p4', ['patient'])).expect(403);
    await http().post(`${adm}/events`).set(await as('ops_2', ['ops_admin'])).send({ events: [ev()] }).expect(403); // writes need a super admin seat
    const d = (await http().get(`${adm}/dictionary`).set(await as('ops_2', ['ops_admin'])).expect(200)).body;
    expect(d.events.length).toBeGreaterThan(15); expect(d.never.join(' ')).toMatch(/exact location/);
  });

  it('end to end: server facts and app events give the view totals; small cells are suppressed; commercial excludes synthetic', async () => {
    const sup = await as('sup_1', ['super_admin']); const ops = await as('ops_3', ['ops_admin']);
    const day = new Date(Date.now() - 5 * 86_400_000).toISOString();
    const web = (i: number, type: string, props: R) => ({ eventId: `web_${type.replace('.', '_')}_${i}_xx`, type, version: 1, subject: { kind: 'WEB_VISITOR', id: `vis_${i}` }, occurredAt: day, channel: 'WEB', market: 'EG', synthetic: true, staff: false, consent: 'GRANTED', props });
    const batch = [] as R[];
    for (let i = 0; i < 30; i++) batch.push(web(i, 'store.click', { store: 'PLAY', landingRef: 'lp_1' }));
    for (let i = 0; i < 25; i++) batch.push({ eventId: `open_${i}_xxxxxx`, type: 'app.first_open', version: 1, subject: { kind: 'INSTALLATION', id: `inst_${i}` }, occurredAt: day, channel: 'MOBILE', market: 'EG', synthetic: true, staff: false, consent: 'GRANTED', props: i < 20 ? { store: 'PLAY', attribution: 'DETERMINISTIC_LINK', visitorRef: `vis_${i}` } : { store: 'PLAY', attribution: 'UNAVAILABLE' } });
    const out = (await http().post(`${adm}/events`).set(sup).send({ events: batch }).expect(200)).body;
    expect(out.stored).toBe(55);
    const t = (await http().get(`${adm}/view?view=TEST_SYNTHETIC`).set(ops).expect(200)).body;
    expect(t.label).toBe('TEST_SYNTHETIC_NOT_COMMERCIAL');
    const m = Object.fromEntries((t.metrics as { id: string; status: string }[]).map((x) => [x.id, x]));
    expect(m.first_open_installations).toMatchObject({ status: 'MEASURED', value: 25 });
    expect(m.web_to_app_conversion).toMatchObject({ status: 'MEASURED', numerator: 20, denominator: 30 });
    expect(m.attributed_first_opens).toMatchObject({ status: 'MEASURED', value: 20 });
    expect(m.unattributed_first_opens).toMatchObject({ status: 'SUPPRESSED', value: null }); // 5 < 10
    expect(m.installations_from_historic_downloads.status).toBe('UNAVAILABLE');
    expect(t.attribution.confidence).toBe('PARTIAL');
    const commercial = (await http().get(`${adm}/view`).set(ops).expect(200)).body;
    expect(commercial.label).toBe('COMMERCIAL');
    expect(commercial.metrics.find((x: { id: string }) => x.id === 'first_open_installations').value).toBe(0);
    expect(commercial.exclusions.synthetic).toBe(55);
    await http().get(`${adm}/view?view=BOGUS`).set(ops).expect(400);
    await http().get(`${adm}/view?market=Cairo`).set(ops).expect(400);
  });
});
