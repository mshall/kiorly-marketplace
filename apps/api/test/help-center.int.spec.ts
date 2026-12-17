import { createCtx, TestCtx } from './harness';

/**
 * Help Center (Workstream F). Synthetic users only. Proves, over HTTP and a real database, that visibility follows the caller's effective access on every path
 * (catalogue, search, direct article, export), that unauthorised and unknown articles are indistinguishable, that reading help never grants authority,
 * that feedback becomes a support ticket without sensitive text, and that archive / restore are governed, reasoned and audited.
 */
const H = '/api/v1/admin/internal/help';

describe('Help Center: permission-aware visibility, feedback and governance', () => {
  let c: TestCtx;
  const tok = async (roles: string[], sub?: string) => ({ Authorization: `Bearer ${await c.token({ sub: sub ?? `help_${roles.join('_')}`, roles })}` });
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const ids = (b: { articles: Array<{ articleId: string }> }) => b.articles.map((a) => a.articleId);

  it('the owner sees payment help; a Marketing seat does not (listing, direct URL, search, export)', async () => {
    const owner = await tok(['platform_owner']); const mkt = await tok(['marketing']);
    const o = await c.http().get(`${H}/catalogue`).set(owner).expect(200);
    const m = await c.http().get(`${H}/catalogue`).set(mkt).expect(200);
    expect(ids(o.body)).toContain('payment-integrations');
    expect(ids(m.body)).not.toContain('payment-integrations');
    expect(ids(m.body)).toContain('cms-lifecycle');
    // direct URL: unauthorised is indistinguishable from unknown
    const denied = await c.http().get(`${H}/articles/payment-integrations`).set(mkt);
    const unknown = await c.http().get(`${H}/articles/no-such-article`).set(mkt);
    expect([denied.status, unknown.status]).toEqual([404, 404]);
    expect(denied.body.code).toBe(unknown.body.code);
    await c.http().get(`${H}/articles/payment-integrations`).set(owner).expect(200);
    // search and snippets
    const sm = await c.http().get(`${H}/search`).query({ q: 'webhook' }).set(mkt).expect(200);
    expect(JSON.stringify(sm.body)).not.toMatch(/payment-integrations/);
    const so = await c.http().get(`${H}/search`).query({ q: 'webhook' }).set(owner).expect(200);
    expect(so.body.matches.map((x: { articleId: string }) => x.articleId)).toContain('payment-integrations');
    // export contains only what the caller may read, and is audited
    const ex = await c.http().get(`${H}/export`).set(mkt).expect(200);
    expect(JSON.stringify(ex.body)).not.toMatch(/payment-integrations|Payment integrations and webhooks/);
    expect(await c.prisma.auditLog.count({ where: { action: 'help.export' } })).toBe(1);
  });

  it('the generated guide index follows effective access, not role names (one family per access)', async () => {
    const fin = await c.http().get(`${H}/catalogue`).set(await tok(['finance'])).expect(200);
    expect(fin.body.guides.map((g: { articleId: string }) => g.articleId)).toContain('guide-finance');
    expect(fin.body.guides.map((g: { articleId: string }) => g.articleId)).not.toContain('guide-platform-owner');
    const own = await c.http().get(`${H}/catalogue`).set(await tok(['platform_owner'])).expect(200);
    expect(own.body.guides.map((g: { articleId: string }) => g.articleId)).toContain('guide-platform-owner');
  });

  it('language: ar is served with rtl and a machine-draft notice; an unknown language falls back to English', async () => {
    const h = await tok(['platform_owner']);
    const ar = await c.http().get(`${H}/articles/provider-registry`).query({ lang: 'ar' }).set(h).expect(200);
    expect(ar.body).toMatchObject({ language: 'ar', dir: 'rtl' });
    expect(ar.body.translation.notice).toBe('MACHINE_DRAFT');
    const xx = await c.http().get(`${H}/articles/provider-registry`).query({ lang: 'xx' }).set(h).expect(200);
    expect(xx.body).toMatchObject({ language: 'en', dir: 'ltr' });
  });

  it('reading help grants no operational authority', async () => {
    const mkt = await tok(['marketing']);
    await c.http().get(`${H}/articles/cms-lifecycle`).set(mkt).expect(200);
    await c.http().get('/api/v1/admin/payments/connection-check').set(mkt).expect(403);
  });

  it('feedback becomes a LOW GENERAL support ticket with feature, version and language; sensitive text is refused', async () => {
    const h = await tok(['platform_owner'], 'help_fb_user');
    const ok = await c.http().post(`${H}/feedback`).set(h).send({ articleId: 'provider-registry', kind: 'unclear', comment: 'Step 3 is hard to follow', language: 'fr', appVersion: 'ops' }).expect(201);
    const t = await c.prisma.controlCenterSupportTicket.findUnique({ where: { id: ok.body.ticketId } });
    expect(t).toMatchObject({ queue: 'GENERAL', priority: 'LOW', createdBy: 'help_fb_user' });
    expect(t!.subject).toContain('CC.PROVIDER-REGISTRY');
    expect(t!.note).toMatch(/articleVersion=1\.0\.0/); expect(t!.note).toMatch(/language=fr/); expect(t!.note).toMatch(/featureId=CC\.PROVIDER-REGISTRY/);
    for (const comment of ['write to me at someone@example.com', 'call +201099887766', `token ${['sk', 'live', 'abcdefghijklmnop'].join('_')}`, 'card 4111 1111 1111 1111']) {
      const r = await c.http().post(`${H}/feedback`).set(h).send({ articleId: 'provider-registry', kind: 'wrong', comment });
      expect([comment, r.status, r.body.code]).toEqual([comment, 400, 'FEEDBACK_SENSITIVE']);
    }
    // an article the caller may not read cannot receive feedback either
    await c.http().post(`${H}/feedback`).set(await tok(['marketing'])).send({ articleId: 'payment-integrations', kind: 'wrong' }).expect(404);
  });

  it('governance: only help.govern seats; reason required; archive hides from everyone and restore brings it back; both audited', async () => {
    const owner = await tok(['platform_owner']); const mkt = await tok(['marketing']);
    await c.http().get(`${H}/governance`).set(mkt).expect(403);
    await c.http().post(`${H}/governance/articles/cms-lifecycle/archive`).set(mkt).send({ reason: 'not allowed' }).expect(403);
    await c.http().post(`${H}/governance/articles/cms-lifecycle/archive`).set(owner).send({ reason: 'no' }).expect(400);
    await c.http().post(`${H}/governance/articles/cms-lifecycle/archive`).set(owner).send({ reason: 'Wrong screen described' }).expect(201);
    expect(ids((await c.http().get(`${H}/catalogue`).set(owner).expect(200)).body)).not.toContain('cms-lifecycle');
    await c.http().get(`${H}/articles/cms-lifecycle`).set(mkt).expect(404);
    await c.http().post(`${H}/governance/articles/cms-lifecycle/archive`).set(owner).send({ reason: 'again' }).expect(400);
    await c.http().post(`${H}/governance/articles/cms-lifecycle/restore`).set(owner).send({ reason: 'Fixed in 1.0.1' }).expect(201);
    expect(ids((await c.http().get(`${H}/catalogue`).set(mkt).expect(200)).body)).toContain('cms-lifecycle');
    expect(await c.prisma.helpArticleControl.count({ where: { articleId: 'cms-lifecycle' } })).toBe(2);
    expect(await c.prisma.auditLog.count({ where: { action: { in: ['help.archive', 'help.restore'] } } })).toBe(2);
    const g = await c.http().get(`${H}/governance`).set(owner).expect(200);
    expect(g.body.workflow.publicCms).toMatch(/never read by the public CMS/);
  });

  it('every request needs an internal role: a patient token and no token are refused', async () => {
    await c.http().get(`${H}/catalogue`).expect(401);
    const patient = await c.as('sub_help_patient');
    await c.http().get(`${H}/catalogue`).set(patient).expect(403);
  });
});
