import { createCtx, TestCtx } from '../test/harness';
import { resetLeadSubmissionLimits } from '../src/leads/leads.service';
import { LeadRevealService } from '../src/leads/lead-reveal.service';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { LINK_TEMPLATE_ID, OTP_TEMPLATE_ID } from '../src/leads/lead-reveal';
import { sha256Hex } from '@kiorly/platform/common/crypto';

const PUB = '/api/v1/public/leads';
const ADM = '/api/v1/admin/leads';
const OB = '/api/v1/admin/lead-onboarding';
const RV = '/api/v1/public/lead-enrolment';
let n = 0;
const key = () => `idem_rv_${Date.now().toString(36)}_${++n}_abcd`;
const PHONE = '+201012345678';
const body = (over: object = {}) => ({
  source: 'kiorly-site', env: 'test', mode: 'CONNECTED', providerType: 'LAB', legalName: `Reveal Lab ${n} LLC`, contactName: 'Dr Secret Person', phone: PHONE, email: 'secret.person@lab-rv.example.org',
  governorate: 'CAIRO', city: 'Nasr City', specialties: [], modules: ['LAB'], goLive: 'WITHIN_1_MONTH', locale: 'en', note: 'private applicant note', answers: {}, consent: { accepted: true, textVersion: 'draft-2' }, ...over,
});

describe('secure delivery of the enrolment code: link, phone code, shown once', () => {
  let c: TestCtx; let ops: { Authorization: string }; let sup: { Authorization: string }; let sup2: { Authorization: string }; let kadmin: { Authorization: string }; let svc: LeadRevealService;
  const create = async (over: object = {}) => { const r = await c.http().post(PUB).set('Idempotency-Key', key()).send(body(over)).expect(201); return (await c.prisma.lead.findFirstOrThrow({ where: { ref: r.body.reference } })).id; };
  const patch = (id: string, b: object) => c.http().patch(`${ADM}/${id}`).set(ops).send(b);
  /** an APPROVED connected draft (submitted by ops, approved by a different super admin) */
  const approved = async (over: object = {}) => {
    const id = await create(over); for (const s of ['QUALIFIED', 'ONBOARDING']) await patch(id, { status: s }).expect(200);
    const d = await c.prisma.leadOnboardingRequest.findUniqueOrThrow({ where: { leadId: id } }); await c.http().post(`${OB}/${d.id}/submit`).set(ops).expect(200);
    const ok = await c.http().post(`${OB}/${d.id}/approve`).set(sup).expect(200); return { id, d, approvalCode: ok.body.enrolmentCode as string | undefined };
  };
  const send = (draftId: string, who = sup) => c.http().post(`${OB}/${draftId}/send-secure`).set(who);
  const messages = (tpl: string) => c.prisma.messageLog.findMany({ where: { templateId: tpl }, orderBy: { createdAt: 'desc' } });
  const tokenOfLatest = async () => { const m = (await messages(LINK_TEMPLATE_ID))[0]!; return /#([A-Za-z0-9_-]{43})/.exec(m.body ?? '')![1]!; };
  const otpOfLatest = async () => /(\d{6})/.exec(((await messages(OTP_TEMPLATE_ID))[0]!).body ?? '')![1]!;
  /** skip the 60 s resend wait */
  const unthrottle = (token: string) => c.prisma.leadEnrolmentReveal.updateMany({ where: { tokenHash: sha256Hex(token) }, data: { otpSentAt: new Date(Date.now() - 120_000) } });
  const rowOf = (token: string) => c.prisma.leadEnrolmentReveal.findUniqueOrThrow({ where: { tokenHash: sha256Hex(token) } });

  beforeAll(async () => {
    c = await createCtx(); svc = c.get(LeadRevealService);
    ops = await c.as('rv_ops', { roles: ['ops_admin'] }); sup = await c.as('rv_sup', { roles: ['super_admin'] }); sup2 = await c.as('rv_sup2', { roles: ['super_admin'] }); kadmin = await c.as('rv_kadmin', { roles: ['kiorly_admin'] });
    const routing = { roundRobin: { enabled: false, eligibleSubs: [], activeWithinDays: 30 }, reminders: { enabled: false, remindAfterWorkingHours: 4, escalateAfterWorkingHours: 8 }, workWeek: { days: [0, 1, 2, 3, 4], startHour: 9, endHour: 17 } };
    await c.prisma.leadSetting.upsert({ where: { key: 'routing' }, create: { key: 'routing', version: 1, value: routing }, update: { value: routing } });
  });
  afterAll(async () => { await c.prisma.lead.deleteMany({}); await c.prisma.leadSetting.deleteMany({ where: { key: 'routing' } }); await c.prisma.leadRoutingState.deleteMany({}); await c.prisma.opsStaffContact.deleteMany({}); await c.prisma.partnerEnrolment.deleteMany({}); await c.close(); });
  beforeEach(async () => { await resetLeadSubmissionLimits(); await svc.resetLimits(); });

  it('happy path: link sent, page loads, phone code, the code is shown ONCE and then gone; the code and the token are in no list, audit line, trail line or API view', async () => {
    const { d, id, approvalCode } = await approved({ legalName: 'Happy Reveal Lab LLC' });
    const r = await send(d.id).expect(200);
    expect(r.body).toMatchObject({ secureLinkSent: true, status: 'APPROVED' }); expect(['EMAIL']).toContain(r.body.secureLinkChannel); // an address was given: the link goes by e-mail, the phone code by phone
    expect(r.body.enrolmentCode).toBeUndefined(); expect(r.body.secureLink).toMatchObject({ state: 'SENT', channel: 'EMAIL', otpSends: 0 });
    const token = await tokenOfLatest(); expect(token).toHaveLength(43);
    // only the hash of the token and a sealed code are stored
    const row = await rowOf(token); expect(row.codeEnc).toMatch(/^v1\./); expect(row.tokenHash).toBe(sha256Hex(token)); expect(JSON.stringify(row)).not.toContain(token);
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(23.9 * 3_600_000); expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);
    // the approval code was replaced by a new one for the link: the earlier unused one no longer works
    const enr = await c.prisma.partnerEnrolment.findMany({ where: { label: { contains: 'Happy Reveal' } }, orderBy: { createdAt: 'asc' } });
    expect(enr.map((e) => e.status)).toEqual(['REVOKED', 'ACTIVE']); expect(approvalCode).toMatch(/^kxe_/);

    // the page: HTML, no store, no index, nonce CSP, no token in it
    const page = await c.http().get(RV).expect(200);
    expect(page.headers['content-type']).toMatch(/text\/html/); expect(page.headers['cache-control']).toMatch(/no-store/); expect(page.headers['x-robots-tag']).toMatch(/noindex/);
    const nonce = /script-src 'nonce-([^']+)'/.exec(String(page.headers['content-security-policy']))![1]!; expect(page.text).toContain(`nonce="${nonce}"`); expect(page.text).not.toContain(token);
    expect(String(page.headers['content-security-policy'])).toContain("default-src 'none'");

    const st = await c.http().post(`${RV}/status`).send({ token }).expect(200); expect(st.body).toMatchObject({ valid: true }); expect(st.body.phoneMasked).toMatch(/\*\*\*\*/); expect(JSON.stringify(st.body)).not.toContain(PHONE);
    // no code without the phone code
    expect((await c.http().post(`${RV}/reveal`).send({ token, otp: '123456' }).expect(409)).body.code).toBe('OTP_REQUIRED');
    const sent = await c.http().post(`${RV}/code`).send({ token }).expect(200); expect(sent.body).toMatchObject({ sent: true, sendsLeft: 2 }); expect(JSON.stringify(sent.body)).not.toContain(PHONE);
    const otp = await otpOfLatest(); const wrong = otp === '000000' ? '000001' : '000000';
    const bad = await c.http().post(`${RV}/reveal`).send({ token, otp: wrong }).expect(400); expect(bad.body).toMatchObject({ code: 'OTP_INVALID', attemptsLeft: 4 });
    const ok = await c.http().post(`${RV}/reveal`).send({ token, otp }).expect(200);
    expect(ok.headers['cache-control']).toMatch(/no-store/); expect(ok.body.code).toMatch(/^kxe_/); expect(ok.body.code).toContain(enr[1]!.id); expect(ok.body.kind).toBe('LAB');
    const code = ok.body.code as string;
    // burned: the sealed copy is erased, the same link and the same phone code never work again
    const after = await rowOf(token); expect(after).toMatchObject({ status: 'REVEALED', codeEnc: null, otpHash: null }); expect(after.revealedAt).not.toBeNull();
    expect((await c.http().post(`${RV}/reveal`).send({ token, otp }).expect(404)).body.code).toBe('LINK_UNAVAILABLE');
    expect((await c.http().post(`${RV}/status`).send({ token }).expect(200)).body).toMatchObject({ valid: false, reason: 'USED' });
    expect((await c.http().post(`${RV}/code`).send({ token })).status).toBe(404);

    // the code and the token appear nowhere that is listed, audited or shown
    const dump = JSON.stringify({
      audit: await c.prisma.auditLog.findMany({}), trail: await c.prisma.leadEvent.findMany({ where: { leadId: id } }), reveals: await c.prisma.leadEnrolmentReveal.findMany({}),
      draft: (await c.http().get(`${OB}/${d.id}`).set(ops).expect(200)).body, list: (await c.http().get(OB).set(ops).expect(200)).body, lead: (await c.http().get(`${ADM}/${id}`).set(ops).expect(200)).body,
      enrolments: (await c.http().get('/api/v1/admin/onboarding/enrolments').set(ops).expect(200)).body, otpMessages: (await messages(OTP_TEMPLATE_ID)).map((m) => ({ ...m, body: undefined })),
    });
    expect(dump).not.toContain(code); expect(dump).not.toContain(token); expect(dump).not.toContain(otp);
    // the audit trail names what happened, with ids only
    const actions = (await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'lead_enrolment_reveal.' } } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['lead_enrolment_reveal.secure_link_sent', 'lead_enrolment_reveal.otp_sent', 'lead_enrolment_reveal.revealed']));
    // only the link message carries the token, only the phone message carries the phone code; neither carries the enrolment code
    expect((await messages(LINK_TEMPLATE_ID))[0]!.body).not.toContain(code); expect((await messages(OTP_TEMPLATE_ID))[0]!.body).not.toContain('#');
    expect((await c.prisma.partnerEnrolment.findUniqueOrThrow({ where: { id: enr[1]!.id } })).status).toBe('ACTIVE'); // the code is still valid for the partner step
  });

  it('only a super admin sends it, only for an APPROVED CONNECTED draft; the link goes to the phone when there is no e-mail', async () => {
    const sub = await (async () => { const id = await create({ legalName: 'Not Approved Lab LLC' }); for (const s of ['QUALIFIED', 'ONBOARDING']) await patch(id, { status: s }).expect(200); return c.prisma.leadOnboardingRequest.findUniqueOrThrow({ where: { leadId: id } }); })();
    await send(sub.id).expect(409); // still a DRAFT
    const { d } = await approved({ legalName: 'Role Check Lab LLC', email: undefined });
    await send(d.id, ops).expect(403); await send(d.id, kadmin).expect(403);
    const ok = await send(d.id).expect(200); expect(ok.body.secureLinkChannel).toBe('WHATSAPP');
    // a standalone draft has no code to send
    const st = await approved({ mode: 'STANDALONE', legalName: 'Standalone Reveal LLC' }); await send(st.d.id).expect(409);
  });

  it('a new link revokes the older one and its code; at most five links per request in 24 hours', async () => {
    const { d } = await approved({ legalName: 'Resend Lab LLC' });
    await send(d.id).expect(200); const t1 = await tokenOfLatest();
    await send(d.id).expect(200); const t2 = await tokenOfLatest(); expect(t2).not.toBe(t1);
    expect(await rowOf(t1)).toMatchObject({ status: 'REVOKED', codeEnc: null }); expect((await rowOf(t2)).status).toBe('ACTIVE');
    expect((await c.http().post(`${RV}/status`).send({ token: t1 }).expect(200)).body).toMatchObject({ valid: false });
    expect(await c.prisma.partnerEnrolment.count({ where: { label: { contains: 'Resend Lab' }, status: 'ACTIVE' } })).toBe(1);
    for (let i = 0; i < 3; i++) await send(d.id).expect(200);
    expect((await send(d.id).expect(429)).body.code).toBe('LINK_LIMIT');
  });

  it('a link that is not delivered by any channel is burned and the admin is told; the unused code stays valid for the show-once path', async () => {
    const { d } = await approved({ legalName: 'Undelivered Lab LLC' });
    const spy = jest.spyOn(c.get(MessagingHub), 'sendWithFailover').mockResolvedValueOnce({ ok: false, channel: undefined, attempts: [], row: undefined } as never);
    const r = await send(d.id).expect(200); spy.mockRestore();
    expect(r.body).toMatchObject({ secureLinkSent: false, secureLinkError: 'NOT_DELIVERED' }); expect(r.body.secureLink.state).toBe('REVOKED');
    expect(await c.prisma.leadEnrolmentReveal.count({ where: { requestId: d.id, status: 'ACTIVE' } })).toBe(0);
    expect((await c.prisma.leadEnrolmentReveal.findFirstOrThrow({ where: { requestId: d.id } })).codeEnc).toBeNull();
    expect((await c.http().post(`${OB}/${d.id}/enrolment`).set(sup).expect(200)).body.enrolmentCode).toMatch(/^kxe_/); // the existing show-once path still works
  });

  it('the phone code: three sends per link, 60 seconds apart; five wrong codes need a new one; eight close the link and burn the code', async () => {
    const { d } = await approved({ legalName: 'Lockout Lab LLC' }); await send(d.id).expect(200); const token = await tokenOfLatest();
    await c.http().post(`${RV}/code`).send({ token }).expect(200);
    expect((await c.http().post(`${RV}/code`).send({ token }).expect(429)).body.code).toBe('OTP_TOO_SOON');
    let otp = await otpOfLatest(); const wrong = otp === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) await c.http().post(`${RV}/reveal`).send({ token, otp: wrong }).expect(400);
    expect((await c.http().post(`${RV}/reveal`).send({ token, otp }).expect(409)).body.code).toBe('OTP_REQUIRED'); // even the right code is refused after five misses
    await unthrottle(token); await c.http().post(`${RV}/code`).send({ token }).expect(200); otp = await otpOfLatest();
    for (let i = 0; i < 2; i++) await c.http().post(`${RV}/reveal`).send({ token, otp: otp === '000000' ? '000001' : '000000' }).expect(400);
    const third = await c.http().post(`${RV}/reveal`).send({ token, otp: otp === '000000' ? '000001' : '000000' }).expect(423);
    expect(third.body.code).toBe('LINK_LOCKED'); expect(await rowOf(token)).toMatchObject({ status: 'LOCKED', codeEnc: null });
    expect((await c.http().post(`${RV}/reveal`).send({ token, otp }).expect(423)).body.code).toBe('LINK_LOCKED');
    // send limit on a fresh link: three, then no more
    await send(d.id).expect(200); const t2 = await tokenOfLatest();
    for (let i = 0; i < 3; i++) { await unthrottle(t2); await c.http().post(`${RV}/code`).send({ token: t2 }).expect(200); }
    await unthrottle(t2); expect((await c.http().post(`${RV}/code`).send({ token: t2 }).expect(429)).body.code).toBe('OTP_LIMIT');
  });

  it('a link ends after 24 hours: the page says so, the code is burned (also by the sweep), nothing can be revealed', async () => {
    const { d } = await approved({ legalName: 'Expiry Lab LLC' }); await send(d.id).expect(200); const token = await tokenOfLatest();
    await c.http().post(`${RV}/code`).send({ token }).expect(200); const otp = await otpOfLatest();
    await c.prisma.leadEnrolmentReveal.updateMany({ where: { tokenHash: sha256Hex(token) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await c.http().post(`${RV}/status`).send({ token }).expect(200)).body).toMatchObject({ valid: false, reason: 'EXPIRED' });
    expect((await c.http().post(`${RV}/reveal`).send({ token, otp }).expect(404)).body.code).toBe('LINK_UNAVAILABLE');
    expect(await rowOf(token)).toMatchObject({ status: 'EXPIRED', codeEnc: null });
    // the sweep burns links nobody opened again
    await send(d.id).expect(200); const t2 = await tokenOfLatest(); await c.prisma.leadEnrolmentReveal.updateMany({ where: { tokenHash: sha256Hex(t2) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await svc.purgeExpired()).toBe(1); expect(await rowOf(t2)).toMatchObject({ status: 'EXPIRED', codeEnc: null }); expect(await svc.purgeExpired()).toBe(0);
    expect((await c.http().get(`${OB}/${d.id}`).set(ops).expect(200)).body.secureLink.state).toBe('EXPIRED');
  });

  it('two simultaneous reveals with the right code: exactly one gets the code', async () => {
    const { d } = await approved({ legalName: 'Race Lab LLC' }); await send(d.id).expect(200); const token = await tokenOfLatest();
    await c.http().post(`${RV}/code`).send({ token }).expect(200); const otp = await otpOfLatest();
    const res = await Promise.all([c.http().post(`${RV}/reveal`).send({ token, otp }), c.http().post(`${RV}/reveal`).send({ token, otp })]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await c.prisma.auditLog.count({ where: { action: 'lead_enrolment_reveal.revealed' } })).toBeGreaterThanOrEqual(1);
  });

  it('guessing: unknown or malformed tokens look alike, are counted per address, and end in 429; the route is not found for a GET with a token in the path', async () => {
    for (const token of ['x', 'A'.repeat(43), undefined]) { const r = await c.http().post(`${RV}/status`).send({ token }).expect(200); expect(r.body).toMatchObject({ valid: false, reason: 'UNAVAILABLE' }); }
    expect((await c.http().post(`${RV}/reveal`).send({ token: 'A'.repeat(43), otp: '123456' }).expect(404)).body.code).toBe('LINK_UNAVAILABLE');
    const codes: number[] = []; for (let i = 0; i < 30; i++) codes.push((await c.http().post(`${RV}/status`).send({ token: 'B'.repeat(43) })).status);
    expect(codes).toContain(429);
    await c.http().get(`${RV}/${'A'.repeat(43)}`).expect(404);
  });

  it('the lead alone sees the page: a join request without a phone number cannot get a link', async () => {
    const { d, id } = await approved({ legalName: 'No Phone Lab LLC' });
    await c.prisma.lead.update({ where: { id }, data: { phoneEnc: '' } }); // unreadable phone
    expect((await send(d.id).expect(409)).body.code).toBe('LEAD_PHONE_MISSING'); expect(await c.prisma.leadEnrolmentReveal.count({ where: { requestId: d.id } })).toBe(0);
  });

  it('a used enrolment code is not replaced by a link, and another super admin cannot race a second link into a duplicate code', async () => {
    const { d } = await approved({ legalName: 'Race Send Lab LLC' });
    const two = await Promise.all([send(d.id, sup), send(d.id, sup2)]); expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await c.prisma.partnerEnrolment.count({ where: { label: { contains: 'Race Send Lab' }, status: 'ACTIVE' } })).toBe(1);
    const cur = (await c.prisma.leadOnboardingRequest.findUniqueOrThrow({ where: { id: d.id } })).enrolmentId!; await c.prisma.partnerEnrolment.update({ where: { id: cur }, data: { status: 'USED', usedAt: new Date() } });
    expect((await send(d.id).expect(409)).body.code).toBe('ENROLMENT_USED');
  });
});
