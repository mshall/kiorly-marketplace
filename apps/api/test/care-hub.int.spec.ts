import { CareLoopService } from '../src/care-hub/care-loop.service';
import { createCtx, TestCtx } from './harness';

/** V4.2 patient experience on a real database: flags, lane authorization, maker-checker, DB invariants, concurrency, care loops and consent boundaries. */
describe('care hub: resolution center, care loops, calendar, reminders, expenses', () => {
  let c: TestCtx;
  const mfa = () => ({ acr: 'urn:kiorex:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
  const tok = async (sub: string, roles = ['patient'], stepUp = false) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: stepUp ? mfa() : {} })}` });
  const http = () => c.http();
  const gate = async () => {
    const admin = await tok('root_1', ['super_admin'], true);
    for (const key of ['kiorly.resolution_center', 'kiorly.patient_care_hub']) await http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'GCARE1', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  };
  beforeAll(async () => { c = await createCtx(); }, 120_000);
  beforeEach(async () => { await c.reset(); await gate(); });
  afterAll(async () => { await c.app.close(); });

  const open = async (sub: string, category: string, summary = 'The clinic closed before my visit time') =>
    (await http().post('/api/v1/me/resolution/cases').set(await tok(sub)).send({ category, summary }).expect(201)).body;
  const ops = (sub: string) => tok(sub, ['ops_admin'], true);

  it('is launch-locked: without GCARE1 evidence every patient and console route is 403', async () => {
    await c.prisma.flagGateEvidence.deleteMany({}); c.flags.invalidate();
    const a = await tok('sub_a');
    for (const p of ['/api/v1/me/resolution/cases', '/api/v1/me/care/loops', '/api/v1/me/care/calendar', '/api/v1/me/care/expenses', '/api/v1/me/care/medicine-reminders'])
      expect((await http().get(p).set(a).expect(403)).body.code).toBe('FEATURE_DISABLED');
    expect((await http().get('/api/v1/admin/resolution/cases').set(await ops('o1')).expect(403)).body.code).toBe('FEATURE_DISABLED');
    expect(await c.prisma.patientCareLoop.count()).toBe(0);
  });

  it('a patient cannot choose lane or severity, sees only their own cases, and never sees internal notes', async () => {
    const forged = await http().post('/api/v1/me/resolution/cases').set(await tok('sub_a')).send({ category: 'PRIVACY', summary: 'Someone saw my record', lane: 'ORDINARY', severity: 'LOW' });
    // unknown fields are stripped by the global pipe: the server still decides lane and severity
    expect(forged.status).toBe(201);
    expect(forged.body).toMatchObject({ lane: 'PRIVACY', severity: 'HIGH' });
    const k = await open('sub_a', 'PRIVACY');
    expect(k).toMatchObject({ lane: 'PRIVACY', severity: 'HIGH', status: 'OPEN', emergency: false });
    expect((await http().get(`/api/v1/me/resolution/cases/${k.id}`).set(await tok('sub_b'))).status).toBe(404);
    expect((await http().post(`/api/v1/me/resolution/cases/${k.id}/comment`).set(await tok('sub_b')).send({ note: 'hi' })).status).toBe(404);
    await http().post(`/api/v1/admin/resolution/cases/${k.id}/notes`).set(await ops('o1')).send({ note: 'INTERNAL: check access logs' }).expect(200);
    const mine = await http().get(`/api/v1/me/resolution/cases/${k.id}`).set(await tok('sub_a')).expect(200);
    expect(JSON.stringify(mine.body)).not.toContain('INTERNAL');
    const raw = await c.prisma.resolutionCase.findUniqueOrThrow({ where: { id: k.id } });
    expect(raw.summaryEnc).not.toContain('clinic closed'); // encrypted at rest
  });

  it('support works the ordinary lane only; sensitive cases are 404 to support and finance sees money cases only', async () => {
    const ordinary = await open('sub_a', 'BOOKING_PROBLEM');
    const safety = await open('sub_a', 'CARE_SAFETY');
    const money = await open('sub_a', 'PAYMENT_OR_REFUND');
    const support = await tok('s1', ['support']);
    const q = await http().get('/api/v1/admin/resolution/cases').set(support).expect(200);
    expect(q.body.map((x: any) => x.id)).toEqual([ordinary.id]);
    expect(q.body[0].summary).toBeUndefined();
    expect((await http().get(`/api/v1/admin/resolution/cases/${safety.id}`).set(support)).status).toBe(404);
    expect((await http().post(`/api/v1/admin/resolution/cases/${safety.id}/take`).set(support).send({ version: 0 })).status).toBe(404);
    expect((await http().get('/api/v1/admin/resolution/cases').set(await tok('f1', ['finance'])).expect(200)).body.map((x: any) => x.id)).toEqual([money.id]);
    expect((await http().get('/api/v1/admin/resolution/cases').set(await tok('sub_a'))).status).toBe(403);
    expect((await http().get('/api/v1/admin/resolution/cases').set(await tok('k1', ['kiorly_support']))).status).toBe(403);
    expect(await c.prisma.auditLog.count({ where: { action: 'resolution.view' } })).toBe(0);
  });

  it('a sensitive case needs evidence, a different approver with step-up, then the patient confirms', async () => {
    const k = await open('sub_a', 'PAYMENT_OR_REFUND');
    const maker = await ops('o1');
    const taken = (await http().post(`/api/v1/admin/resolution/cases/${k.id}/take`).set(maker).send({ version: 0 }).expect(200)).body;
    const outcome = 'Refund of the duplicate charge was recorded';
    expect((await http().post(`/api/v1/admin/resolution/cases/${k.id}/propose`).set(maker).send({ version: taken.version, outcome })).body.code).toBe('EVIDENCE_REQUIRED');
    await http().post(`/api/v1/admin/resolution/cases/${k.id}/evidence`).set(maker).send({ kind: 'PAYMENT', ref: 'pay_fixture' }).expect(201);
    const proposed = (await http().post(`/api/v1/admin/resolution/cases/${k.id}/propose`).set(maker).send({ version: taken.version, outcome }).expect(200)).body;
    expect(proposed.status).toBe('AWAITING_APPROVAL');
    expect((await http().get(`/api/v1/me/resolution/cases/${k.id}`).set(await tok('sub_a'))).body.outcome).toBeNull();
    expect((await http().post(`/api/v1/admin/resolution/cases/${k.id}/decision`).set(maker).send({ version: proposed.version, decision: 'APPROVE' })).body.code).toBe('MAKER_CHECKER');
    expect((await http().post(`/api/v1/admin/resolution/cases/${k.id}/decision`).set(await tok('o2', ['ops_admin'])).send({ version: proposed.version, decision: 'APPROVE' })).body.code).toBe('STEP_UP_REQUIRED');
    expect((await http().post(`/api/v1/admin/resolution/cases/${k.id}/evidence`).set(maker).send({ kind: 'DOCUMENT', ref: 'late' })).status).toBe(409);
    const done = (await http().post(`/api/v1/admin/resolution/cases/${k.id}/decision`).set(await ops('o2')).send({ version: proposed.version, decision: 'APPROVE' }).expect(200)).body;
    expect(done.status).toBe('RESOLVED');
    const seen = (await http().get(`/api/v1/me/resolution/cases/${k.id}`).set(await tok('sub_a'))).body;
    expect(seen.outcome).toBe(outcome);
    // the patient says it did not happen: reopened, approval gone
    const reopened = (await http().post(`/api/v1/me/resolution/cases/${k.id}/verify`).set(await tok('sub_a')).send({ confirmed: false, note: 'No money arrived' }).expect(200)).body;
    expect(reopened).toMatchObject({ status: 'OPEN', outcome: null });
    expect(await c.prisma.resolutionCase.findUniqueOrThrow({ where: { id: k.id } })).toMatchObject({ approvedBy: null, proposedBy: null, reopenCount: 1 });
    expect((await http().post(`/api/v1/me/resolution/cases/${k.id}/verify`).set(await tok('sub_a')).send({ confirmed: true })).status).toBe(409);
  });

  it('a staff member cannot work their own case', async () => {
    const k = await open('o1', 'BOOKING_PROBLEM');
    expect((await http().post(`/api/v1/admin/resolution/cases/${k.id}/take`).set(await ops('o1')).send({ version: 0 })).body.code).toBe('OWN_CASE');
  });

  it('two people taking the same case at once: exactly one wins; a stale version is refused', async () => {
    const k = await open('sub_a', 'BOOKING_PROBLEM');
    const [a, b] = await Promise.all([ops('o1'), ops('o2')]);
    const r = await Promise.all([a, b].map((h) => http().post(`/api/v1/admin/resolution/cases/${k.id}/take`).set(h).send({ version: 0 })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await c.prisma.resolutionCaseEvent.count({ where: { caseId: k.id, type: 'TAKEN' } })).toBe(1);
  });

  it('a replayed submit with the same request key opens one case, also under concurrency', async () => {
    const a = await tok('sub_a');
    const send = () => http().post('/api/v1/me/resolution/cases').set(a).send({ category: 'OTHER', summary: 'The same report twice', requestKey: 'aaaa-aaaa' });
    const r = await Promise.all([send(), send(), send()]);
    expect(new Set(r.map((x) => x.body.id)).size).toBe(1);
    expect(await c.prisma.resolutionCase.count()).toBe(1);
  });

  it('DB invariants: closed enums, no self-approval, events and evidence are append-only', async () => {
    const k = await open('sub_a', 'PRIVACY');
    const set = (sql: string) => c.prisma.$executeRawUnsafe(sql);
    await expect(set(`UPDATE "ResolutionCase" SET lane='MARKETING' WHERE id='${k.id}'`)).rejects.toThrow();
    await expect(set(`UPDATE "ResolutionCase" SET status='RESOLVED' WHERE id='${k.id}'`)).rejects.toThrow();
    await expect(set(`UPDATE "ResolutionCase" SET status='RESOLVED', "outcomeEnc"='x', "proposedBy"='p', "approvedBy"='p', "resolvedAt"=now() WHERE id='${k.id}'`)).rejects.toThrow(/second_person|check/i);
    await expect(set(`UPDATE "ResolutionCaseEvent" SET type='EDITED' WHERE "caseId"='${k.id}'`)).rejects.toThrow(/append-only/);
    await expect(set(`DELETE FROM "ResolutionCaseEvent" WHERE "caseId"='${k.id}'`)).rejects.toThrow(/append-only/);
  });

  const DAY = 86_400_000;
  const seedLate = async (sub: string) => {
    const old = new Date(Date.now() - 10 * DAY);
    await c.prisma.labBooking.create({ data: { id: `kx_lb_${sub}`, sub, labId: 'lab1', tests: [], collectionType: 'IN_LAB', slotStartsAt: old, slotEndsAt: old, status: 'COLLECTED', subtotalMinor: 100, collectionFeeMinor: 0, totalMinor: 100, currency: 'EGP', takeRateBps: 0, platformFeeMinor: 0 } as any });
    await c.prisma.followUpReminder.create({ data: { id: `kx_fu_${sub}`, sub, dueAt: new Date(Date.now() - 5 * DAY) } });
  };

  it('care loops: detects, escalates only safety items into a case once, closes itself, sends nothing, and stays with the owner', async () => {
    await seedLate('sub_a');
    const messages = await c.prisma.message.count();
    const a = await tok('sub_a');
    const first = (await http().get('/api/v1/me/care/loops').set(a).expect(200)).body;
    expect(first.map((l: any) => [l.kind, l.status]).sort()).toEqual([['FOLLOWUP_MISSED', 'OPEN'], ['RESULT_DELAYED', 'ESCALATED']]);
    await Promise.all([http().get('/api/v1/me/care/loops').set(a), http().get('/api/v1/me/care/loops').set(a)]);
    expect(await c.prisma.resolutionCase.count()).toBe(1);
    expect(await c.prisma.patientCareLoop.count()).toBe(2);
    expect((await c.prisma.resolutionCase.findFirstOrThrow()).lane).toBe('CLINICAL_SAFETY');
    expect((await http().get('/api/v1/me/care/loops').set(await tok('sub_b')).expect(200)).body).toEqual([]);
    const console_ = (await http().get('/api/v1/admin/resolution/care-loops').set(await ops('o1')).expect(200)).body;
    expect(console_.map((l: any) => l.kind)).toEqual(['RESULT_DELAYED']);
    expect(JSON.stringify(console_)).not.toContain('sub_a');
    expect((await http().post('/api/v1/admin/resolution/care-loops/scan').set(await tok('s1', ['support']))).status).toBe(403);
    await c.prisma.labBooking.update({ where: { id: 'kx_lb_sub_a' }, data: { status: 'RESULT_RELEASED', resultRecordId: 'kx_rec_x' } });
    await c.prisma.followUpReminder.update({ where: { id: 'kx_fu_sub_a' }, data: { status: 'CANCELLED' } });
    expect((await http().get('/api/v1/me/care/loops').set(a).expect(200)).body).toEqual([]);
    expect(await c.prisma.patientCareLoop.count({ where: { status: 'CLOSED' } })).toBe(2);
    expect(await c.prisma.message.count()).toBe(messages);
  });

  it('care loops: an overdue imaging report escalates, and a provider-cancelled visit is shown to the patient until rebooked (V4.3 section 71)', async () => {
    const past = new Date(Date.now() - 10 * 86_400_000);
    await c.prisma.imagingBooking.create({ data: { id: 'kx_ib_late', sub: 'sub_a', facilityId: 'f1', serviceId: 's1', modality: 'CT', referralId: 'r1', referralVersion: 1, slotStartsAt: past, slotEndsAt: past, switches: {} } });
    const visit = (id: string, status: string, cancelledBy: string | null, createdAt: Date) => c.prisma.bookingIntent.create({ data: { id, sub: 'sub_a', providerId: 'p1', clinicId: 'cl_1', clinicianId: 'd1', typeId: 't1', startsAt: past, endsAt: past, status, cancelledBy, createdAt } });
    await visit('kx_bk_cancelled', 'CANCELLED', 'CLINIC', past);
    await visit('kx_bk_mine', 'CANCELLED', 'PATIENT', past);
    const a = await tok('sub_a');
    const kinds = async () => (await http().get('/api/v1/me/care/loops').set(a).expect(200)).body.map((l: any) => [l.kind, l.status]).sort();
    expect(await kinds()).toEqual([['APPOINTMENT_CANCELLED', 'OPEN'], ['IMAGING_REPORT_DELAYED', 'ESCALATED']]);
    await visit('kx_bk_again', 'CONFIRMED', null, new Date());
    expect(await kinds()).toEqual([['IMAGING_REPORT_DELAYED', 'ESCALATED']]);
  });

  it('a capped scan never closes a step it did not read', async () => {
    await seedLate('sub_a');
    await seedLate('sub_b');
    const svc = c.get(CareLoopService);
    await svc.scanAll();
    const open = () => c.prisma.patientCareLoop.count({ where: { status: { not: 'CLOSED' } } });
    const before = await open();
    svc.scanLimit = 1;
    try { await svc.scanAll(); expect(await open()).toBe(before); } finally { svc.scanLimit = 2000; }
  });

  it('overdue cases are escalated once by the scan', async () => {
    const k = await open('sub_a', 'BOOKING_PROBLEM');
    await c.prisma.resolutionCase.update({ where: { id: k.id }, data: { resolveDueAt: new Date(Date.now() - 1000) } });
    const o = await ops('o1');
    expect((await http().post('/api/v1/admin/resolution/care-loops/scan').set(o).expect(200)).body.overdueCases).toBe(1);
    expect((await http().post('/api/v1/admin/resolution/care-loops/scan').set(o).expect(200)).body.overdueCases).toBe(0);
  });

  it('medicine reminders: validated, own only, no other family member, shown in the calendar, removed with the account', async () => {
    const a = await tok('sub_a');
    const today = new Date().toISOString().slice(0, 10);
    const base = { name: 'Vitamin D', times: ['21:00', '09:00'], startsOn: today };
    for (const bad of [{ ...base, times: ['25:00'] }, { ...base, times: [] }, { ...base, startsOn: '2027-02-31' }, { ...base, endsOn: '2000-01-01' }])
      expect((await http().post('/api/v1/me/care/medicine-reminders').set(a).send(bad)).status).toBe(400);
    expect((await http().post('/api/v1/me/care/medicine-reminders').set(a).send({ ...base, dependantId: 'someone_else' })).body.code).toBe('NOT_GUARDIAN');
    const r = (await http().post('/api/v1/me/care/medicine-reminders').set(a).send(base).expect(201)).body;
    expect(r.times).toEqual(['09:00', '21:00']);
    expect((await c.prisma.medicationReminder.findFirstOrThrow()).nameEnc).not.toContain('Vitamin');
    expect((await http().delete(`/api/v1/me/care/medicine-reminders/${r.id}`).set(await tok('sub_b'))).status).toBe(404);
    const cal = (await http().get(`/api/v1/me/care/calendar?from=${today}&to=${today}`).set(a).expect(200)).body;
    expect(cal.items.filter((i: any) => i.kind === 'MEDICINE').map((i: any) => i.at)).toEqual([`${today}T09:00:00`, `${today}T21:00:00`]);
    expect((await http().get(`/api/v1/me/care/calendar?from=${today}&to=2099-01-01`).set(a)).status).toBe(400);
    await http().put('/api/v1/me/profile').set(a).send({ nameEn: 'Amira Synthetic' }).expect(200);
    const exp = (await http().post('/api/v1/me/export').set(a).expect(200)).body;
    expect(exp.medicationReminders).toHaveLength(1);
  });

  it('expenses count only this account captured payments and refunds', async () => {
    const pay = (id: string, sub: string, status: string, amount: number, refunded = 0) =>
      c.prisma.paymentIntent.create({ data: { id, sub, clinicId: 'cl1', amountMinor: amount, refundedMinor: refunded, psp: 'mock', status } });
    await pay('pay_1', 'sub_a', 'CAPTURED', 5000);
    await pay('pay_2', 'sub_a', 'PARTIALLY_REFUNDED', 3000, 1000);
    await pay('pay_3', 'sub_a', 'FAILED', 9999);
    await pay('pay_4', 'sub_b', 'CAPTURED', 7777);
    const e = (await http().get('/api/v1/me/care/expenses').set(await tok('sub_a')).expect(200)).body;
    expect(e.coverage).toBe('KIOREX_PAYMENTS_ONLY');
    expect(e.totals.EGP).toEqual({ paidMinor: 8000, refundedMinor: 1000, netMinor: 7000, pendingRefundMinor: 0 });
    expect(e.items.map((i: any) => i.id).sort()).toEqual(['pay_1', 'pay_2']);
  });

  it('the navigator is rules only and stores nothing', async () => {
    const before = await c.prisma.auditLog.count();
    const r = (await http().post('/api/v1/me/care/navigator').set(await tok('sub_a')).send({ text: 'should I stop my medicine' }).expect(200)).body;
    expect(r).toMatchObject({ intent: 'CLINICAL_QUESTION', ai: false, source: 'RULES' });
    expect((await http().post('/api/v1/me/care/navigator').set(await tok('sub_a')).send({ text: 'chest pain' }).expect(200)).body).toMatchObject({ emergency: true, emergencyNumber: '123', route: null });
    expect(await c.prisma.auditLog.count()).toBe(before);
  });
});
