import { createCtx, TestCtx } from '../test/harness';
import { resetLeadSubmissionLimits } from '../src/leads/leads.service';
import { LeadRoutingService } from '../src/leads/lead-routing.service';

const PUB = '/api/v1/public/leads';
let n = 0;
const body = () => ({
  source: 'kiorly-site', env: 'test', mode: 'STANDALONE', providerType: 'CLINIC', legalName: `First Sign-in Clinic ${++n}`, contactName: 'Dr Secret Person', phone: `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
  governorate: 'CAIRO', city: 'Nasr City', specialties: ['PEDIATRICS'], modules: ['CLINIC'], goLive: 'WITHIN_1_MONTH', locale: 'en', note: '', answers: {}, consent: { accepted: true, textVersion: 'draft-2' },
});

describe('a new console user enters the round-robin on their FIRST authenticated request (not only after opening Join requests)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.prisma.lead.deleteMany({}); await c.prisma.leadRoutingState.deleteMany({}); await c.prisma.opsStaffContact.deleteMany({}); await c.close(); });
  beforeEach(async () => { await resetLeadSubmissionLimits(); await c.prisma.lead.deleteMany({}); await c.prisma.leadRoutingState.deleteMany({}); await c.prisma.opsStaffContact.deleteMany({}); await c.prisma.leadSetting.deleteMany({ where: { key: 'routing' } }); c.get(LeadRoutingService).invalidate(); });
  const submit = async () => { const r = await c.http().post(PUB).set('Idempotency-Key', `idem_fs_${Date.now().toString(36)}_${n}_abcd`).send(body()).expect(201); return c.prisma.lead.findFirstOrThrow({ where: { ref: r.body.reference } }); };

  it('the first call of a new ops user to ANY console route registers them; the next join request goes to them (default settings: everyone active)', async () => {
    const fresh = await c.as('first_signin_ops', { roles: ['ops_admin'] });
    expect(await c.prisma.opsStaffContact.count({ where: { sub: 'first_signin_ops' } })).toBe(0);
    await c.http().get('/api/v1/admin/onboarding/enrolments').set(fresh).expect(200); // not a join-requests route
    const row = await c.prisma.opsStaffContact.findUniqueOrThrow({ where: { sub: 'first_signin_ops' } });
    expect(row.roles).toEqual(['ops_admin']); expect(row.lastSeenAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    const lead = await submit(); expect(lead).toMatchObject({ ownerSub: 'first_signin_ops', assignedVia: 'ROUND_ROBIN', routingFlag: null });
  });

  it('every console role counts (Kiorly roles too); a person with no console role, and a request without a token, never do', async () => {
    const kops = await c.as('first_signin_kops', { roles: ['kiorly_ops'] }); const sup = await c.as('first_signin_sup', { roles: ['super_admin'] }); const patient = await c.as('first_signin_patient', { roles: ['patient'] });
    await c.http().get('/api/v1/admin/leads/summary').set(kops).expect(200); await c.http().get('/api/v1/admin/onboarding/enrolments').set(sup).expect(200);
    await c.http().get('/api/v1/admin/onboarding/enrolments').set(patient).expect(403); await c.http().get('/api/v1/admin/onboarding/enrolments').expect(401);
    expect((await c.prisma.opsStaffContact.findMany({ orderBy: { sub: 'asc' } })).map((s) => s.sub)).toEqual(['first_signin_kops', 'first_signin_sup']);
  });

  it('the optional list still wins: a new user who is not on the configured list is registered but not given requests', async () => {
    const a = await c.as('list_ops_a', { roles: ['ops_admin'] }); const b = await c.as('list_ops_b', { roles: ['ops_admin'] });
    await c.http().get('/api/v1/admin/onboarding/enrolments').set(a).expect(200);
    const cfg = { roundRobin: { enabled: true, eligibleSubs: ['list_ops_a'], activeWithinDays: 30 }, reminders: { enabled: false, remindAfterWorkingHours: 4, escalateAfterWorkingHours: 8 }, workWeek: { days: [0, 1, 2, 3, 4], startHour: 9, endHour: 17 } };
    await c.prisma.leadSetting.create({ data: { key: 'routing', version: 1, value: cfg } }); c.get(LeadRoutingService).invalidate();
    await c.http().get('/api/v1/admin/onboarding/enrolments').set(b).expect(200);
    expect(await c.prisma.opsStaffContact.count({ where: { sub: 'list_ops_b' } })).toBe(1);
    for (let i = 0; i < 3; i++) expect((await submit()).ownerSub).toBe('list_ops_a');
  });
});
