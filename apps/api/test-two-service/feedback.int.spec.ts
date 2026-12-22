import { signKiorlyRequest, signSurveyToken } from '@kiorly/contracts';
import { createCtx, futureSlot, seedProvider, TestCtx } from '../test/harness';
import { encryptField } from '@kiorly/platform/common/crypto';
import { FeedbackService } from '../src/feedback/feedback-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { setProviderOnlyEnv } from '../test/two-service';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Patient feedback engine (contracts 1.64.0, kiorly.patient_feedback): one review after any completed service, asked once by Kiorly; dimensions per provider type;
 * offensive-language and personal-data filter before publishing; ops moderation; provider reply over the signed API; ProviderRatingUpdated to the product.
 * SYNTHETIC patients, providers, registrations and tokens; VERTICALS_MODE=mock records what would be sent.
 */
describe('patient feedback engine (contracts 1.64.0)', () => {
  let c: TestCtx; let fb: FeedbackService;
  // the product the survey answer is delivered to: a recorder the provider reaches over HTTP (VERTICALS_MODE=real on the provider; the in-memory mock list lives in the provider process)
  let productSrv: Server; let productUrl = ''; const delivered: { surveyRef: string; orgRef: string; body: Record<string, unknown> }[] = [];
  const until = async (ok: () => boolean, ms = 15_000) => { for (let t = 0; t < ms && !ok(); t += 250) await new Promise((r) => setTimeout(r, 250)); };
  let amira: { Authorization: string }; let hassan: { Authorization: string }; let ops: { Authorization: string }; let mkt: { Authorization: string };
  let pid: string;
  const RAD = { id: 'pr_rad_fb', key: 'kp_rad_fb', secret: 'whs_rad_fb_' + '0123456789abcd' }; // gitleaks:allow
  const PH = { id: 'pr_ph_fb', key: 'kp_ph_fb', secret: 'whs_ph_fb_' + '0123456789abcd' }; // gitleaks:allow
  const radToken = (o: Partial<Parameters<typeof signSurveyToken>[1]> = {}) => signSurveyToken(RAD.secret, { product: 'RADIOLOGY', clientKey: RAD.key, orgRef: RAD.id, orgName: 'Demo Imaging, Nasr City', surveyRef: 'ex_0001', providerRef: 'fac_demo_1', expiresAt: new Date(Date.now() + 86_400_000), locale: 'en', ...o });
  const signed = (method: 'GET' | 'PUT', path: string, body?: object, k = RAD, centre?: string) => {
    const raw = body ? JSON.stringify(body) : '';
    const sig = signKiorlyRequest({ clientKey: k.key, clientSecret: k.secret, method, path: path.split('?')[0], body: raw });
    const req = method === 'GET' ? c.http().get(path) : c.http().put(path);
    return req.set({ ...sig.headers, 'content-type': 'application/json', ...(centre ? { 'X-Kiorly-Org-Ref': centre } : {}) }).send(raw || undefined);
  };

  beforeAll(async () => {
    productSrv = createServer((req, res) => {
      let raw = ''; req.on('data', (d) => { raw += d; });
      req.on('end', () => { const m = /\/surveys\/([^/]+)\/responses$/.exec(req.url ?? ''); if (req.method === 'POST' && m) delivered.push({ surveyRef: decodeURIComponent(m[1]!), orgRef: String(req.headers['x-kiorly-org-ref'] ?? ''), body: JSON.parse(raw || '{}') }); res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); });
    });
    await new Promise<void>((r) => productSrv.listen(0, '127.0.0.1', () => r()));
    productUrl = `http://127.0.0.1:${(productSrv.address() as AddressInfo).port}`;
    setProviderOnlyEnv('VERTICALS_MODE', 'real'); // only the provider delivers the product survey for real; the marketplace keeps recording rating updates in memory
    c = await createCtx(); fb = c.get(FeedbackService);
  });
  afterAll(async () => { setProviderOnlyEnv('VERTICALS_MODE', null); await c.close(); await new Promise<void>((r) => productSrv.close(() => r())); });
  beforeEach(async () => {
    await c.reset(); fb.delivered.length = 0; delivered.length = 0;
    c.kiorly.slots = [futureSlot(72), futureSlot(73), futureSlot(74)];
    pid = await seedProvider(c, {});
    amira = await c.as('sub_amira'); hassan = await c.as('sub_hassan');
    ops = await c.as('ops1', { roles: ['ops_admin'] }); mkt = await c.as('mkt1', { roles: ['marketing'] });
    await c.http().put('/api/v1/me/profile').set(amira).send({ nameEn: 'Amira Samy' });
    for (const [kind, k] of [['RADIOLOGY', RAD], ['PHARMACY', PH]] as const) await c.prisma.partnerRegistration.create({ data: { id: k.id, kind, name: k.id, baseUrl: kind === 'RADIOLOGY' ? productUrl : 'http://127.0.0.1:1', clientKey: k.key, clientSecretEnc: encryptField(k.secret), webhookSecretEnc: encryptField(k.secret) } });
  });

  const visit = async (complete = true, slot = 72) => {
    const h = await c.http().post('/api/v1/bookings').set(amira).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(slot) }).expect(201);
    await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(amira).send({ marketplaceConsent: true }).expect(200);
    if (complete) { await c.webhook('CHECKED_IN', { externalReference: h.body.id }); await c.webhook('COMPLETED', { externalReference: h.body.id }); }
    return h.body.id as string;
  };
  const rate = (id: string, body: object, who = amira) => c.http().post(`/api/v1/feedback/services/booking/${id}`).set(who).send(body);

  it('a completed Kiorly visit: doctor dimensions, tags, personal data stripped, first name and initial only, one review per visit with an edit window', async () => {
    const open = await visit(false);
    expect((await rate(open, { overall: 5 })).body.code).toBe('NOT_A_COMPLETED_SERVICE');
    const done = await visit(true, 73);
    const form = (await c.http().get(`/api/v1/feedback/services/booking/${done}`).set(amira).expect(200)).body;
    expect(form.providerType).toBe('CLINIC_DOCTOR');
    expect(form.config.dimensions.map((d: any) => d.key)).toEqual(['overall', 'friendliness', 'professionalism', 'explanation', 'waiting_time', 'cleanliness', 'value', 'recommend']);
    expect(form.config.dimensions[1]).toMatchObject({ en: 'Friendliness of the doctor', ar: 'لطف الطبيب' });
    expect(form.review).toBeNull();
    await c.http().get(`/api/v1/feedback/services/booking/${done}`).set(hassan).expect(404); // someone else's visit
    expect((await rate(done, { overall: 5, dimensions: { bogus: 3 } })).body.code).toBe('UNKNOWN_DIMENSION');
    expect((await rate(done, { overall: 5, tags: ['not_a_tag'] })).body.code).toBe('UNKNOWN_TAG');
    const r = (await rate(done, { overall: 4, dimensions: { friendliness: 5, professionalism: 5, waiting_time: 2 }, tags: ['explained_clearly', 'long_wait'], comment: 'Kind and clear. Call me on 01012345678', locale: 'en' }).expect(200)).body;
    expect(r.outcome).toBe('PUBLISHED');
    expect(r.stripped).toEqual(['PHONE']);
    expect(r.review.comment).toBe('Kind and clear. Call me on •••');
    // one per visit: posting again inside the window edits the same review
    const e = (await rate(done, { overall: 5, dimensions: { friendliness: 5 }, comment: 'Excellent' }).expect(200)).body;
    expect(e.review.id).toBe(r.review.id);
    expect(await c.prisma.review.count({ where: { bookingId: done } })).toBe(1);
    await c.prisma.review.update({ where: { id: r.review.id }, data: { editableUntil: new Date(Date.now() - 1000) } });
    expect((await rate(done, { overall: 1 })).body.code).toBe('REVIEW_EDIT_WINDOW_CLOSED');
    // public: summary, list, listing card mirror; never the patient, the visit or anything clinical
    const sum = (await c.http().get(`/api/v1/feedback/providers/CLINIC_DOCTOR/${pid}/summary`).expect(200)).body;
    expect(sum).toMatchObject({ average: 5, count: 1, isNew: true, distribution: { '5': 1 } });
    expect(sum.dimensions.find((d: any) => d.key === 'friendliness')).toMatchObject({ average: 5, en: 'Friendliness of the doctor' });
    const list = (await c.http().get(`/api/v1/feedback/providers/CLINIC_DOCTOR/${pid}/reviews`).expect(200)).body;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ overall: 5, comment: 'Excellent', author: 'Amira S.', verified: true, providerType: 'CLINIC_DOCTOR' });
    expect(JSON.stringify(list)).not.toMatch(/sub_amira|Samy|bookingId|typ_1|kiorly|appointment/i);
    expect((await c.http().get(`/api/v1/providers/${pid}`)).body.rating).toEqual({ average: 5, count: 1 });
    expect((await c.http().get(`/api/v1/feedback/ratings?ids=CLINIC_DOCTOR:${pid},PHARMACY:none`).expect(200)).body).toEqual([
      { id: `CLINIC_DOCTOR:${pid}`, average: 5, count: 1, isNew: true, bayesScore: expect.any(Number) }, { id: 'PHARMACY:none', average: 0, count: 0, isNew: true, bayesScore: null },
    ]);
    // ProviderRatingUpdated (mock delivery): ids and numbers only
    await c.get(OutboxService).processBatch();
    const ev = fb.delivered.at(-1)!.body;
    expect(ev).toMatchObject({ ratingId: `CLINIC_DOCTOR:${pid}`, providerType: 'CLINIC_DOCTOR', average: 5, count: 1 });
    expect(Object.keys(ev).sort()).toEqual(expect.arrayContaining(['eventId', 'ratingId', 'providerType', 'providerRef', 'average', 'count', 'distribution', 'dimensions', 'updatedAt']));
    expect(JSON.stringify(ev)).not.toMatch(/Excellent|Amira|comment|text/);
  });

  it('offensive comments (EN, AR, Arabizi) wait for moderation; stars count per setting; ops approve, hide or edit-mask with a reason (audited)', async () => {
    const samples = ['The doctor is a f*cking joke', 'الدكتور ده عرص', 'el doctor da 5awal'];
    const ids: string[] = [];
    for (const [i, text] of samples.entries()) {
      const done = await visit(true, 72 + i);
      const r = (await rate(done, { overall: 1, comment: text }).expect(200)).body;
      expect(r.outcome).toBe('PENDING_MODERATION');
      expect(r.review.status).toBe('PENDING_MODERATION');
      ids.push(r.review.id);
    }
    expect((await c.http().post('/api/v1/feedback/check').send({ comment: 'ya ibn el a7ba' }).expect(200)).body).toMatchObject({ outcome: 'NEEDS_REPHRASE' });
    expect((await c.http().post('/api/v1/feedback/check').send({ comment: 'Long wait but a careful doctor' }).expect(200)).body).toMatchObject({ outcome: 'OK' });
    // default: stars count while the comment waits; the comment is never public
    expect((await c.http().get(`/api/v1/feedback/providers/CLINIC_DOCTOR/${pid}/summary`)).body).toMatchObject({ count: 3, average: 1 });
    expect((await c.http().get(`/api/v1/feedback/providers/CLINIC_DOCTOR/${pid}/reviews`)).body.items).toHaveLength(0);
    // ops queue: categories, never a verdict without a reason
    const q = (await c.http().get('/api/v1/admin/feedback/moderation').set(ops).expect(200)).body;
    expect(q).toHaveLength(3);
    expect(q[0]).toMatchObject({ kind: 'FILTER', matches: { categories: expect.arrayContaining(['PROFANITY']) }, review: { commentState: 'PENDING_MODERATION' } });
    await c.http().get('/api/v1/admin/feedback/moderation').set(amira).expect(403);
    const byReview = (id: string) => q.find((x: any) => x.review.id === id).id;
    expect((await c.http().post(`/api/v1/admin/feedback/moderation/${byReview(ids[0])}/decide`).set(ops).send({ action: 'APPROVE', reason: '' }).expect(400)).status).toBe(400);
    expect((await c.http().post(`/api/v1/admin/feedback/moderation/${byReview(ids[0])}/decide`).set(ops).send({ action: 'MASK', reason: 'masking', maskedText: 'still a f*cking joke' }).expect(422)).body.code).toBe('MASK_STILL_OFFENSIVE');
    await c.http().post(`/api/v1/admin/feedback/moderation/${byReview(ids[0])}/decide`).set(ops).send({ action: 'MASK', reason: 'insult removed, opinion kept', maskedText: 'The doctor is a [removed] joke' }).expect(200);
    await c.http().post(`/api/v1/admin/feedback/moderation/${byReview(ids[1])}/decide`).set(ops).send({ action: 'HIDE', reason: 'abusive, no opinion' }).expect(200);
    const pub = (await c.http().get(`/api/v1/feedback/providers/CLINIC_DOCTOR/${pid}/reviews`)).body.items;
    expect(pub).toHaveLength(1);
    expect(pub[0]).toMatchObject({ comment: 'The doctor is a [removed] joke', edited: false });
    expect((await c.http().get(`/api/v1/feedback/providers/CLINIC_DOCTOR/${pid}/summary`)).body.count).toBe(2); // hidden one no longer counts
    const audit = await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'feedback.moderation.' } } });
    expect(audit.map((a) => a.action).sort()).toEqual(['feedback.moderation.hidden', 'feedback.moderation.masked']);
    expect(audit.every((a) => a.actor === 'ops1' && (a.metadata as any).reason)).toBe(true);
    // setting: stars only count after approval
    await c.http().put('/api/v1/admin/feedback/settings').set(ops).send({ starsCountWhilePending: false }).expect(200);
    const late = await visit(true, 75);
    await rate(late, { overall: 1, comment: 'شرموطة' }).expect(200);
    expect((await c.http().get(`/api/v1/feedback/providers/CLINIC_DOCTOR/${pid}/summary`)).body.count).toBe(2);
    expect((await c.http().put('/api/v1/admin/feedback/settings').set(ops).send({ bogus: 1 })).body.code).toBe('SETTING_UNKNOWN');
  });

  it('a product invitation link opens the one review form without a login, lands on the provider profile and still answers the product survey (asked once)', async () => {
    const t = radToken();
    const form = (await c.http().get(`/api/v1/feedback/invite/${t}`).expect(200)).body;
    expect(form).toMatchObject({ providerType: 'RADIOLOGY', providerName: { en: 'Demo Imaging, Nasr City' }, source: 'PRODUCT_INVITATION', review: null, editable: true });
    expect(form.config.dimensions.map((d: any) => d.key)).toContain('report_turnaround');
    const r = (await c.http().post(`/api/v1/feedback/invite/${t}`).send({ overall: 5, dimensions: { comfort: 5, report_turnaround: 4 }, tags: ['calm_staff'], comment: 'Calm and quick. mail me at a@b.com', recommendNps: 9 }).expect(200)).body;
    expect(r).toMatchObject({ outcome: 'PUBLISHED', stripped: ['EMAIL'] });
    // the product's own survey got the 0-10 answer and the cleaned comment
    await until(() => delivered.length >= 1);
    expect(delivered).toEqual([{ surveyRef: 'ex_0001', orgRef: RAD.id, body: expect.objectContaining({ nps: 9, comment: 'Calm and quick. mail me at •••' }) }]);
    // same link again = edit (one review per service), never a second review, never a second survey answer
    await c.http().post(`/api/v1/feedback/invite/${t}`).send({ overall: 4, recommendNps: 7 }).expect(200);
    expect(await c.prisma.review.count()).toBe(1);
    await new Promise((r) => setTimeout(r, 1500)); // a second delivery would have arrived by now
    expect(delivered).toHaveLength(1);
    const pub = (await c.http().get('/api/v1/feedback/providers/RADIOLOGY/fac_demo_1/reviews').expect(200)).body.items;
    expect(pub[0]).toMatchObject({ overall: 4, author: null, verified: true, tags: [] });
    await c.get(OutboxService).processBatch();
    expect(fb.delivered.at(-1)!.body).toMatchObject({ ratingId: 'RADIOLOGY:fac_demo_1', orgRef: RAD.id, average: 4, count: 1 });
    // forged and expired links
    expect((await c.http().get(`/api/v1/feedback/invite/${signSurveyToken('whs_someone_else_0123456789', { product: 'RADIOLOGY', clientKey: RAD.key, orgRef: RAD.id, orgName: 'X', surveyRef: 'ex_2', expiresAt: new Date(Date.now() + 9e6) })}`).expect(404)).body.code).toBe('SURVEY_INVALID');
    expect((await c.http().get(`/api/v1/feedback/invite/${radToken({ surveyRef: 'ex_3', expiresAt: new Date(Date.now() - 1000) })}`).expect(410)).body.code).toBe('SURVEY_EXPIRED');
    // a low score tells the product so it can open an internal complaint (no text)
    const low = (await c.http().post(`/api/v1/feedback/invite/${radToken({ surveyRef: 'ex_4' })}`).send({ overall: 1 }).expect(200)).body;
    await c.get(OutboxService).processBatch();
    expect(fb.delivered.at(-1)!.body).toMatchObject({ lowScoreReviewRef: low.review.id });
  });

  it('contracts 1.68.0: a link without orgName shows the listing named by providerRef (else the registration name)', async () => {
    const t = signSurveyToken(RAD.secret, { product: 'RADIOLOGY', clientKey: RAD.key, orgRef: RAD.id, surveyRef: 'ex_noname', expiresAt: new Date(Date.now() + 86_400_000) } as any);
    expect((await c.http().get(`/api/v1/feedback/invite/${t}`).expect(200)).body.providerName).toEqual({ en: RAD.id, ar: RAD.id }); // registration name (the fixture names it by id)
    const clinic = signSurveyToken('kx_dev_webhook_secret', { product: 'CLINIC', clientKey: 'kx_dev_client', orgRef: 'tn_1', surveyRef: 'fb_noname', providerRef: pid, expiresAt: new Date(Date.now() + 86_400_000) } as any);
    const f = (await c.http().get(`/api/v1/feedback/invite/${clinic}`).expect(200)).body;
    expect(f).toMatchObject({ providerType: 'CLINIC_DOCTOR', providerName: { en: 'Dr Sara Hassan', ar: 'د. سارة حسن' } });
  });

  it('providers read and reply over the signed API (once, editable, filtered); other organisations see nothing', async () => {
    const r = (await c.http().post(`/api/v1/feedback/invite/${radToken()}`).send({ overall: 3, comment: 'OK but slow report' }).expect(200)).body.review;
    const mine = (await signed('GET', '/api/v1/vertical/reviews').expect(200)).body;
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ id: r.id, overall: 3, comment: 'OK but slow report', reply: null });
    expect((await signed('GET', '/api/v1/vertical/reviews', undefined, PH).expect(200)).body.items).toHaveLength(0);
    await signed('PUT', `/api/v1/vertical/reviews/${r.id}/reply`, { text: 'Thank you, we are speeding up reports.' }, PH).expect(404);
    expect((await signed('PUT', `/api/v1/vertical/reviews/${r.id}/reply`, { text: 'shut up you bitch' }).expect(422)).body.code).toBe('REPLY_NEEDS_REPHRASE');
    await signed('PUT', `/api/v1/vertical/reviews/${r.id}/reply`, { text: 'Thank you. Call 01012345678.' }).expect(200);
    await signed('PUT', `/api/v1/vertical/reviews/${r.id}/reply`, { text: 'Thank you, we are speeding up reports.' }).expect(200);
    expect((await c.http().get('/api/v1/feedback/providers/RADIOLOGY/fac_demo_1/reviews')).body.items[0].reply).toMatchObject({ text: 'Thank you, we are speeding up reports.' });
    expect(await c.prisma.auditLog.count({ where: { action: { in: ['feedback.reply.create', 'feedback.reply.edit'] } } })).toBe(2);
    await c.http().get('/api/v1/vertical/reviews').expect(401);
  });

  it('a partner signing links with its own organisation id (not the registration id) still sees and answers its reviews', async () => {
    const t = signSurveyToken(RAD.secret, { product: 'RADIOLOGY', clientKey: RAD.key, orgRef: 'rad_tenant_42', orgName: 'Demo Imaging', surveyRef: 'ex_tenant', expiresAt: new Date(Date.now() + 86_400_000) });
    const r = (await c.http().post(`/api/v1/feedback/invite/${t}`).send({ overall: 4, comment: 'Clear and calm' }).expect(200)).body.review;
    const mine = (await signed('GET', '/api/v1/vertical/reviews').expect(200)).body.items;
    expect(mine.map((x: any) => x.id)).toContain(r.id);
    expect((await signed('GET', '/api/v1/vertical/reviews', undefined, PH).expect(200)).body.items.map((x: any) => x.id)).not.toContain(r.id);
    await signed('PUT', `/api/v1/vertical/reviews/${r.id}/reply`, { text: 'Thank you!' }).expect(200);
    // multi-centre: one registration, two centres; each centre's staff (X-Kiorly-Org-Ref) see and answer only their own centre's reviews
    const t2 = signSurveyToken(RAD.secret, { product: 'RADIOLOGY', clientKey: RAD.key, orgRef: 'rad_tenant_77', orgName: 'Other Centre', surveyRef: 'ex_other', expiresAt: new Date(Date.now() + 86_400_000) });
    const other = (await c.http().post(`/api/v1/feedback/invite/${t2}`).send({ overall: 2 }).expect(200)).body.review;
    expect((await signed('GET', '/api/v1/vertical/reviews', undefined, RAD, 'rad_tenant_42').expect(200)).body.items.map((x: any) => x.id)).toEqual([r.id]);
    expect((await signed('GET', '/api/v1/vertical/reviews', undefined, RAD, 'rad_tenant_77').expect(200)).body.items.map((x: any) => x.id)).toEqual([other.id]);
    await signed('PUT', `/api/v1/vertical/reviews/${other.id}/reply`, { text: 'Not yours' }, RAD, 'rad_tenant_42').expect(404);
    await signed('PUT', `/api/v1/vertical/reviews/${other.id}/reply`, { text: 'Sorry about the wait' }, RAD, 'rad_tenant_77').expect(200);
  });

  it('pharmacy orders: only a dispensed order of this patient; report abuse sends a review back to moderation at the threshold', async () => {
    const order = (id: string, status: string) => c.prisma.pharmacyOrder.create({ data: { id, sub: 'sub_amira', pharmacyId: 'ph_demo_1', registrationId: PH.id, status, items: [], subtotalMinor: 1000, totalMinor: 1000, deliveryMethod: 'PICKUP' } });
    await order('kx_ph_open', 'READY'); await order('kx_ph_done', 'DISPENSED');
    expect((await c.http().post('/api/v1/feedback/services/pharmacy/kx_ph_open').set(amira).send({ overall: 5 })).body.code).toBe('NOT_A_COMPLETED_SERVICE');
    await c.http().get('/api/v1/feedback/services/pharmacy/kx_ph_done').set(hassan).expect(404);
    const form = (await c.http().get('/api/v1/feedback/services/pharmacy/kx_ph_done').set(amira).expect(200)).body;
    expect(form.config.dimensions.map((d: any) => d.key)).toEqual(expect.arrayContaining(['availability', 'advice']));
    const r = (await c.http().post('/api/v1/feedback/services/pharmacy/kx_ph_done').set(amira).send({ overall: 5, dimensions: { availability: 5, advice: 4 }, tags: ['fast_delivery'], comment: 'Everything in stock' }).expect(200)).body.review;
    expect((await c.http().get('/api/v1/feedback/providers/PHARMACY/ph_demo_1/summary')).body).toMatchObject({ count: 1, average: 5 });
    for (let i = 0; i < 3; i++) {
      const res = await c.http().post(`/api/v1/feedback/reviews/${r.id}/report`).set('X-Forwarded-For', `203.0.113.${i + 1}`).send({ reason: 'FAKE' });
      expect(res.status).toBe(200);
    }
    const reported = await c.prisma.review.findUniqueOrThrow({ where: { id: r.id } });
    expect(reported.reportCount).toBeGreaterThanOrEqual(1);
    expect(await c.prisma.moderationCase.count({ where: { reviewId: r.id, kind: 'REPORT', status: 'OPEN' } })).toBe(1);
  });

  it('questions and the lexicon are configuration: marketing edits a type (AR/EN), ops add a term; invalid edits are refused', async () => {
    const cur = (await c.http().get('/api/v1/admin/feedback/config/LAB').set(mkt).expect(200)).body;
    const dims = [...cur.dimensions.map((d: any) => (d.key === 'value' ? { ...d, active: false } : d)), { key: 'parking', en: 'Parking', ar: 'مواقف السيارات', active: true, order: 20 }];
    expect((await c.http().put('/api/v1/admin/feedback/config/LAB').set(mkt).send({ dimensions: dims.filter((d: any) => d.key !== 'overall'), tags: cur.tags }).expect(400)).body.code).toBe('CONFIG_INVALID');
    const saved = (await c.http().put('/api/v1/admin/feedback/config/LAB').set(mkt).send({ dimensions: dims, tags: cur.tags }).expect(200)).body;
    expect(saved.version).toBe(2);
    const pub = (await c.http().get('/api/v1/feedback/config/LAB').expect(200)).body.dimensions.map((d: any) => d.key);
    expect(pub).toContain('parking'); expect(pub).not.toContain('value');
    await c.http().put('/api/v1/admin/feedback/config/LAB').set(amira).send({ dimensions: dims, tags: cur.tags }).expect(403);
    expect((await c.http().post('/api/v1/feedback/check').send({ comment: 'what a muppet' })).body.outcome).toBe('OK');
    await c.http().post('/api/v1/admin/feedback/lexicon').set(ops).send({ term: 'muppet', lang: 'EN', category: 'PROFANITY', active: true }).expect(200);
    expect((await c.http().post('/api/v1/feedback/check').send({ comment: 'what a muppet' })).body.outcome).toBe('NEEDS_REPHRASE');
    const audit = await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'feedback.' } } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['feedback.config.update', 'feedback.lexicon.on']));
    expect(JSON.stringify(audit)).not.toMatch(/muppet/); // the term is not copied into the audit trail
  });
});
