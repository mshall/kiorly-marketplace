import { createCtx, TestCtx } from './harness';
import { resetLeadSubmissionLimits } from '../src/leads/leads.service';
import { LeadRoutingService } from '../src/leads/lead-routing.service';

/**
 * Depth Master 07 / T19: a synthetic demo request from the business site reaches its destination. The sector chosen in the preview is carried, optional contact time and region are
 * kept, a sales owner is assigned, the visitor is given a reference, a double submission makes no second lead, no licence is needed, and progress is tracked with a trail.
 */
const PUB = '/api/v1/public/leads';
const ADM = '/api/v1/admin/leads';
let n = 0;
const phone = () => `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const demo = (over: object = {}) => ({ source: 'kiorly-site', env: 'test', intent: 'DEMO', providerType: 'PHARMACY', contactName: 'Synthetic Contact', phone: phone(), locale: 'ar', consent: { accepted: true, textVersion: 'draft-2' }, ...over });

describe('demo request delivery from the business site (T19)', () => {
  let c: TestCtx; let svc: LeadRoutingService; let a: { Authorization: string }; let b: { Authorization: string };
  const key = () => `t19_${Date.now().toString(36)}_${++n}_abcdefgh`;
  const post = (body: object, k = key()) => c.http().post(PUB).set('Idempotency-Key', k).send(body);
  const setRoutingTo = async (subs: string[]) => {
    const v = { roundRobin: { enabled: true, eligibleSubs: subs, activeWithinDays: 30 }, reminders: { enabled: false, remindAfterWorkingHours: 4, escalateAfterWorkingHours: 8 }, workWeek: { days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 } };
    await c.prisma.leadSetting.upsert({ where: { key: 'routing' }, create: { key: 'routing', version: 1, value: v }, update: { value: v } }); svc.invalidate();
  };
  beforeAll(async () => {
    c = await createCtx(); svc = c.get(LeadRoutingService);
    await c.prisma.opsStaffContact.deleteMany({});
    a = await c.as('t19_a', { roles: ['ops_admin'] }); b = await c.as('t19_b', { roles: ['ops_admin'] });
    for (const who of [a, b]) await c.http().get(`${ADM}/summary`).set(who).expect(200);
    await setRoutingTo(['t19_a', 't19_b']);
  });
  afterAll(async () => { for (const k of ['LEADS_RATE_IP_PER_10MIN', 'LEADS_RATE_IP_PER_DAY', 'LEADS_RATE_PHONE_PER_DAY', 'LEADS_RATE_GLOBAL_PER_HOUR']) delete process.env[k]; await c.prisma.lead.deleteMany({}); await c.prisma.leadSetting.deleteMany({ where: { key: 'routing' } }); await c.prisma.leadRoutingState.deleteMany({}); await c.prisma.opsStaffContact.deleteMany({}); await c.close(); });
  beforeEach(async () => { process.env.LEADS_RATE_IP_PER_10MIN = '100'; process.env.LEADS_RATE_IP_PER_DAY = '100'; process.env.LEADS_RATE_PHONE_PER_DAY = '100'; process.env.LEADS_RATE_GLOBAL_PER_HOUR = '1000'; await resetLeadSubmissionLimits(); await c.prisma.lead.deleteMany({}); await c.prisma.leadRoutingState.deleteMany({}); });

  it('each sector chosen in the preview arrives as that sector, with optional contact time and region, a reference, an owner, and no licence', async () => {
    for (const providerType of ['CLINIC', 'PHARMACY', 'LAB', 'NURSE', 'RADIOLOGY_CENTRE', 'DENTAL_PRACTICE', 'HOSPITAL']) {
      const r = await post(demo({ providerType, contactTime: 'MORNING', governorate: 'CAIRO' })).expect(201);
      expect(r.body.reference).toMatch(/^KL-/);
      const row = await c.prisma.lead.findFirstOrThrow({ where: { ref: r.body.reference } });
      expect(row).toMatchObject({ intent: 'DEMO', providerType, contactTime: 'MORNING', governorate: 'CAIRO', status: 'NEW', assignedVia: 'ROUND_ROBIN', licencesEnc: null });
      expect(['t19_a', 't19_b']).toContain(row.ownerSub);
    }
  });

  it('the optional fields really are optional: sector, contact and consent are enough', async () => {
    const r = await post(demo({ providerType: 'LAB' })).expect(201);
    expect(await c.prisma.lead.findFirstOrThrow({ where: { ref: r.body.reference } })).toMatchObject({ providerType: 'LAB', contactTime: null, governorate: null });
    await post(demo({ consent: { accepted: false, textVersion: 'draft-2' } })).expect(400);
    await post(demo({ providerType: 'SPACESHIP' })).expect(400);
    await post(demo({ contactTime: 'WHENEVER' })).expect(400);
  });

  it('a double submission with the same key makes one lead and returns the same reference', async () => {
    const k = key(); const body = demo();
    const first = await post(body, k).expect(201); const second = await post(body, k);
    expect([200, 201]).toContain(second.status);
    expect(second.body.reference).toBe(first.body.reference);
    expect(await c.prisma.lead.count()).toBe(1);
  });

  it('owners take turns, and the people who work the request see the sector, owner and a trail as it progresses', async () => {
    const refs = [] as string[];
    for (let i = 0; i < 4; i++) refs.push((await post(demo({ providerType: i % 2 ? 'LAB' : 'CLINIC' })).expect(201)).body.reference);
    const owners = (await c.prisma.lead.findMany({ where: { ref: { in: refs } } })).map((l) => l.ownerSub);
    expect(owners.filter((o) => o === 't19_a')).toHaveLength(2); expect(owners.filter((o) => o === 't19_b')).toHaveLength(2);
    const id = (await c.prisma.lead.findFirstOrThrow({ where: { ref: refs[0]! } })).id;
    await c.http().patch(`${ADM}/${id}`).set(a).send({ status: 'CONTACTED' }).expect(200);
    await c.http().patch(`${ADM}/${id}`).set(a).send({ status: 'QUALIFIED' }).expect(200);
    const detail = (await c.http().get(`${ADM}/${id}`).set(a).expect(200)).body;
    expect(detail).toMatchObject({ ref: refs[0], status: 'QUALIFIED', intent: 'DEMO', providerType: 'CLINIC' });
    const kinds = (await c.prisma.leadEvent.findMany({ where: { leadId: id }, orderBy: { createdAt: 'asc' } })).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['ASSIGN', 'STATUS']));
    const summary = (await c.http().get(`${ADM}/summary`).set(a).expect(200)).body;
    expect(JSON.stringify(summary)).toMatch(/QUALIFIED/);
  });

  it('the contact is stored encrypted and the admin list does not carry it', async () => {
    const body = demo(); await post(body).expect(201);
    const row = await c.prisma.lead.findFirstOrThrow({});
    expect(JSON.stringify(row)).not.toContain(body.phone);
    expect(JSON.stringify((await c.http().get(`${ADM}?intent=DEMO`).set(a).expect(200)).body)).not.toContain(body.phone);
    await c.http().get(`${ADM}?intent=DEMO`).expect(401);
  });
});
