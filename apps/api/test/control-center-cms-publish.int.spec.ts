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
    expect([r.status, ['FORBIDDEN_ROLE', 'FORBIDDEN_WORKSPACE'].includes(r.body.code)]).toEqual([403, true]);
  });
});
