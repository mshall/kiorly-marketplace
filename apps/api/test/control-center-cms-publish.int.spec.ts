import { createCtx, TestCtx } from './harness';

/**
 * ENT-02 CMS publishing HTTP smoke. Synthetic content only. Proves: OFF by default (403 FEATURE_DISABLED),
 * Draft→Publish→Verify→Rollback writes CmsPublishStaging, maker-checker blocks self-approve, unsafe HTML refused.
 */
const B = '/api/v1/admin/internal/control-center/cms';
const ENV = 'CONTROL_CENTER_CMS_PUBLISH_ENABLED';

describe('Control Center CMS publishing (ENT-02)', () => {
  let c: TestCtx;
  const prev = { cms: process.env[ENV], writes: process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED };
  const tok = async (roles: string[], sub?: string) => ({ Authorization: `Bearer ${await c.token({ sub: sub ?? `cms_${roles.join('_')}`, roles })}` });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => {
    for (const [k, v] of [[ENV, prev.cms], ['CONTROL_CENTER_ADMIN_WRITES_ENABLED', prev.writes]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    process.env[ENV] = 'true';
    delete process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED;
  });

  it('is OFF by default: 403 FEATURE_DISABLED naming the env key', async () => {
    delete process.env[ENV];
    const r = await c.http().get(`${B}/catalogue`).set(await tok(['platform_owner']));
    expect([r.status, r.body.code, r.body.key]).toEqual([403, 'FEATURE_DISABLED', ENV]);
  });

  it('runs the publishing workflow and stages EN+AR for the SEO pipeline', async () => {
    // Maker must hold CMS_APPROVE_ROLES so self-approve reaches MAKER_CANNOT_DECIDE
    // (growth_admin can write but not approve → FORBIDDEN_ROLE at the @Roles gate).
    // Checker must also reach GLOBAL CMS routes: marketplace_super_admin is marketplace-only
    // and gets 403 FORBIDDEN_WORKSPACE on admin/internal/control-center/cms/* (prefix → global).
    const maker = await tok(['legal'], 'cms_maker');
    const checker = await tok(['platform_owner'], 'cms_checker');

    const cat = await c.http().get(`${B}/catalogue`).set(maker);
    expect(cat.status).toBe(200);
    expect(cat.body.pipeline).toEqual(['DRAFT', 'VALIDATED', 'PREVIEWED', 'IN_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED', 'VERIFIED']);
    expect(cat.body.hub.some((h: { id: string }) => h.id === 'seo')).toBe(true);

    const bad = await c.http().post(`${B}/documents`).set(maker).send({
      type: 'ANNOUNCEMENT', slug: 'unsafe', reason: 'test',
      payload: { locales: { en: { title: 'Hi', bodyHtml: '<script>alert(1)</script><p>x</p>' } } },
    });
    expect([bad.status, bad.body.code]).toEqual([422, 'CMS_PAYLOAD_INVALID']);

    const created = await c.http().post(`${B}/documents`).set(maker).send({
      type: 'ANNOUNCEMENT', slug: 'pilot-notice', reason: 'pilot announcement',
      payload: {
        locales: {
          en: { title: 'Pilot notice', bodyHtml: '<p>We are testing publish staging.</p>', severity: 'info' },
          ar: { title: 'إشعار تجريبي', bodyHtml: '<p>نختبر نشر المحتوى.</p>', severity: 'info' },
        },
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.document.id as string;

    for (const step of ['validate', 'preview', 'submit']) {
      const r = await c.http().post(`${B}/documents/${id}/${step}`).set(maker);
      expect([step, r.status]).toEqual([step, expect.any(Number)]);
      expect([200, 201]).toContain(r.status);
    }
    const self = await c.http().post(`${B}/documents/${id}/approve`).set(maker);
    expect([self.status, self.body.code]).toEqual([403, 'MAKER_CANNOT_DECIDE']);

    const approved = await c.http().post(`${B}/documents/${id}/approve`).set(checker);
    expect([approved.status, approved.body?.code ?? null]).toEqual([200, null]);
    const pub = await c.http().post(`${B}/documents/${id}/publish`).set(checker);
    expect([200, 201]).toContain(pub.status);
    expect(pub.body.document.status).toBe('PUBLISHED');
    expect(pub.body.staging).toHaveLength(2);

    const staging = await c.http().get(`${B}/staging`).set(checker);
    expect(staging.status).toBe(200);
    expect(staging.body.items.some((i: { contentKey: string }) => i.contentKey.includes('announcement/EG/pilot-notice/en'))).toBe(true);

    expect([200, 201]).toContain((await c.http().post(`${B}/documents/${id}/verify`).set(checker)).status);
    const rb = await c.http().post(`${B}/documents/${id}/rollback`).set(checker).send({ version: 1, reason: 'revise copy' });
    expect([200, 201]).toContain(rb.status);
    expect(rb.body.document).toEqual(expect.objectContaining({ status: 'DRAFT', currentVersion: 2 }));
    expect(await c.prisma.auditLog.count({ where: { action: 'cms.publish.publish', resourceId: id } })).toBe(1);
  });

  it('denies support and anonymous callers', async () => {
    expect((await c.http().get(`${B}/catalogue`)).status).toBe(401);
    const r = await c.http().get(`${B}/catalogue`).set(await tok(['support']));
    expect([r.status, ['FORBIDDEN_ROLE', 'FORBIDDEN_WORKSPACE', 'FORBIDDEN_SURFACE'].includes(r.body.code)]).toEqual([403, true]);
  });

  it('CMS-AT01/AT02: marketplace and business editors create on their own surface', async () => {
    const mx = await tok(['marketing'], 'cms_mx_editor');
    const biz = await tok(['kiorly_marketing'], 'cms_biz_editor');

    const mxDoc = await c.http().post(`${B}/documents`).set(mx).send({
      type: 'MARKETPLACE_PAGE', slug: 'mx-home', surface: 'marketplace', reason: 'marketplace draft',
      payload: { locales: { en: { title: 'Marketplace home', bodyHtml: '<p>Safe</p>' } } },
    });
    expect([mxDoc.status, mxDoc.body.document?.surface]).toEqual([201, 'marketplace']);

    const bizDoc = await c.http().post(`${B}/documents`).set(biz).send({
      type: 'BUSINESS_PAGE', slug: 'biz-home', surface: 'business', reason: 'business draft',
      payload: { locales: { en: { title: 'Business home', bodyHtml: '<p>Safe</p>' } } },
    });
    expect([bizDoc.status, bizDoc.body.document?.surface]).toEqual([201, 'business']);

    const summary = await c.http().get(`${B}/ops-summary`).set(mx);
    expect(summary.status).toBe(200);
    expect(summary.body.contract).toBe('kiorly.cms-ops-summary.v1');
    expect(typeof summary.body.documents).toBe('number');
    expect(summary.body.note).toMatch(/no fabricated traffic/i);
  });

  it('CMS-AT03/AT10: marketplace editor cannot mutate business content (and vice versa)', async () => {
    const owner = await tok(['platform_owner'], 'cms_owner');
    const mx = await tok(['marketing'], 'cms_mx_deny');
    const biz = await tok(['kiorly_marketing'], 'cms_biz_deny');

    const bizDoc = await c.http().post(`${B}/documents`).set(owner).send({
      type: 'BUSINESS_PAGE', slug: 'biz-locked', surface: 'business', reason: 'seed business',
      payload: { locales: { en: { title: 'Locked business', bodyHtml: '<p>x</p>' } } },
    });
    expect(bizDoc.status).toBe(201);
    const bizId = bizDoc.body.document.id as string;

    const mxDenied = await c.http().patch(`${B}/documents/${bizId}`).set(mx).send({
      reason: 'cross product',
      payload: { locales: { en: { title: 'Hijack', bodyHtml: '<p>no</p>' } } },
    });
    expect([mxDenied.status, mxDenied.body.code]).toEqual([403, 'FORBIDDEN_SURFACE']);

    const mxDoc = await c.http().post(`${B}/documents`).set(owner).send({
      type: 'MARKETPLACE_PAGE', slug: 'mx-locked', surface: 'marketplace', reason: 'seed marketplace',
      payload: { locales: { en: { title: 'Locked marketplace', bodyHtml: '<p>x</p>' } } },
    });
    expect(mxDoc.status).toBe(201);
    const mxDeniedBiz = await c.http().patch(`${B}/documents/${mxDoc.body.document.id}`).set(biz).send({
      reason: 'cross product',
      payload: { locales: { en: { title: 'Hijack', bodyHtml: '<p>no</p>' } } },
    });
    expect([mxDeniedBiz.status, mxDeniedBiz.body.code]).toEqual([403, 'FORBIDDEN_SURFACE']);

    const createCross = await c.http().post(`${B}/documents`).set(mx).send({
      type: 'BUSINESS_PAGE', slug: 'mx-tries-biz', surface: 'business', reason: 'should fail',
      payload: { locales: { en: { title: 'Nope', bodyHtml: '<p>x</p>' } } },
    });
    expect([createCross.status, createCross.body.code]).toEqual([403, 'FORBIDDEN_SURFACE']);
  });

  it('CMS-AT04: unsafe HTML and clinical media are refused', async () => {
    const mx = await tok(['marketing'], 'cms_mx_html');
    const badHtml = await c.http().post(`${B}/documents`).set(mx).send({
      type: 'MARKETPLACE_PAGE', slug: 'unsafe-html', surface: 'marketplace', reason: 'probe',
      payload: { locales: { en: { title: 'Bad', bodyHtml: '<script>alert(1)</script><p>x</p>' } } },
    });
    expect([badHtml.status, badHtml.body.code]).toEqual([422, 'CMS_PAYLOAD_INVALID']);

    const badBlocks = await c.http().post(`${B}/blocks/validate`).set(mx).send({
      blocks: [{ type: 'richText', props: { bodyHtml: '<script>x</script>' } }],
    });
    expect([badBlocks.status, badBlocks.body.code]).toEqual([422, 'CMS_BLOCKS_INVALID']);

    const badMedia = await c.http().post(`${B}/media/validate`).set(mx).send({
      mimeType: 'image/png', byteSize: 1000, filename: 'patient-scan.dcm', clinicalAttachment: true,
    });
    expect([badMedia.status, badMedia.body.code]).toEqual([422, 'CMS_MEDIA_INVALID']);

    const okMedia = await c.http().post(`${B}/media/validate`).set(mx).send({
      mimeType: 'image/webp', byteSize: 2048, filename: 'hero.webp',
    });
    expect(okMedia.status).toBe(200);
    expect(okMedia.body.ok).toBe(true);
  });
});
