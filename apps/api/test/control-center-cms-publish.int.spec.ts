import { createCtx, TestCtx } from './harness';

/**
 * ENT-02 CMS publishing HTTP smoke. Synthetic content only. Proves: OFF by default (403 FEATURE_DISABLED),
 * Draft→Publish→Verify→Rollback writes CmsPublishStaging, maker-checker blocks self-approve, unsafe HTML refused.
 */
const B = '/api/v1/admin/internal/control-center/cms';
const ENV = 'CONTROL_CENTER_CMS_PUBLISH_ENABLED';

describe('Control Center CMS publishing (ENT-02)', () => {
  let c: TestCtx;
  const prev = {
    cms: process.env[ENV],
    writes: process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED,
    malware: process.env.CMS_DAM_MALWARE_MODE,
  };
  const tok = async (roles: string[], sub?: string) => ({ Authorization: `Bearer ${await c.token({ sub: sub ?? `cms_${roles.join('_')}`, roles })}` });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => {
    for (const [k, v] of [
      [ENV, prev.cms],
      ['CONTROL_CENTER_ADMIN_WRITES_ENABLED', prev.writes],
      ['CMS_DAM_MALWARE_MODE', prev.malware],
    ] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    process.env[ENV] = 'true';
    // Isolated fixture path: mock scanner only when explicitly set (R11-03).
    process.env.CMS_DAM_MALWARE_MODE = 'mock';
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

    // R11-13: published staging is a public read. JwtAuthGuard must not demand a bearer token.
    const publicHtml = await c.http().get('/api/v1/public/cms/shared/announcement/EG/pilot-notice/html?locale=en');
    expect(publicHtml.status).toBe(200);
    expect(String(publicHtml.text)).toContain('We are testing publish staging.');
    const publicJson = await c.http().get('/api/v1/public/cms/shared/announcement/EG/pilot-notice?locale=ar');
    expect(publicJson.status).toBe(200);
    expect(publicJson.body.title).toBe('إشعار تجريبي');
    const missing = await c.http().get('/api/v1/public/cms/shared/announcement/EG/not-published/html?locale=en');
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('CMS_NOT_FOUND');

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

  it('R10-08: page-builder block ops persist draft revisions and restore versions', async () => {
    const mx = await tok(['marketing'], 'cms_builder');
    const created = await c.http().post(`${B}/documents`).set(mx).send({
      type: 'MARKETPLACE_PAGE', slug: 'builder-home', surface: 'marketplace', reason: 'builder seed',
      payload: {
        locales: { en: { title: 'Builder home', summary: 'Home', bodyHtml: '<p>Base</p>' } },
        blocks: [{ id: 'h1', type: 'heading', props: { text: 'One', level: 2 } }],
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.document.id as string;

    const ops = await c.http().post(`${B}/documents/${id}/blocks`).set(mx).send({
      reason: 'add cta',
      ops: [
        { op: 'add', block: { type: 'cta', props: { label: 'Book', href: '/en/eg' } } },
        { op: 'duplicate', index: 0 },
      ],
    });
    expect(ops.status).toBe(200);
    expect(ops.body.blocks.length).toBeGreaterThanOrEqual(3);

    for (const step of ['validate', 'preview', 'submit']) {
      expect([200, 201]).toContain((await c.http().post(`${B}/documents/${id}/${step}`).set(mx)).status);
    }
    const checker = await tok(['platform_owner'], 'cms_builder_checker');
    expect([200, 201]).toContain((await c.http().post(`${B}/documents/${id}/approve`).set(checker)).status);
    const pub = await c.http().post(`${B}/documents/${id}/publish`).set(checker);
    expect([200, 201]).toContain(pub.status);
    const staged = await c.prisma.cmsPublishStaging.findFirst({ where: { documentId: id, locale: 'en' } });
    expect(staged).toBeTruthy();
    expect((staged!.payload as { blocks?: unknown[] }).blocks?.length).toBeGreaterThan(0);

    const restored = await c.http().post(`${B}/documents/${id}/restore`).set(checker).send({ version: 1, reason: 'restore builder' });
    expect([200, 201]).toContain(restored.status);
    expect(restored.body.document.status).toBe('DRAFT');
  });

  it('R10-09 / R11-03: DAM upload / browse / archive / safe-delete when referenced', async () => {
    const mx = await tok(['marketing'], 'cms_dam');
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]);
    const cat = await c.http().get(`${B}/dam/catalogue`).set(mx);
    expect(cat.status).toBe(200);
    expect(cat.body.malware.adapter).toBe('MockMalwareScanner');
    expect(cat.body.malware.mode).toBe('mock');
    expect(cat.body.malware.residual).toMatch(/ClamAV Test adapter/);
    expect(cat.body.malware.needsHuman).toContain('NH-CMS-DAM-GUARDDUTY');

    const up = await c.http().post(`${B}/dam/assets`).set(mx).send({
      product: 'marketplace',
      market: 'EG',
      folder: '/heroes',
      filename: 'hero.png',
      mimeType: 'image/png',
      contentBase64: png.toString('base64'),
      altTextEn: 'Hero',
      tags: ['hero'],
    });
    expect(up.status).toBe(201);
    expect(up.body.asset.scanStatus).toBe('CLEAN');
    expect(up.body.asset.publiclyAuthorized).toBe(true);
    const assetId = up.body.asset.id as string;

    const list = await c.http().get(`${B}/dam/assets?product=marketplace&tag=hero`).set(mx);
    expect(list.status).toBe(200);
    expect(list.body.items.some((i: { id: string }) => i.id === assetId)).toBe(true);

    const dl = await c.http().get(`${B}/dam/assets/${assetId}/content`).set(mx);
    expect(dl.status).toBe(200);
    expect(dl.body.contentBase64).toBeTruthy();

    // EICAR fixture (in-process only): infected → no public URL / content quarantined
    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
    const badPng = Buffer.concat([png, Buffer.from(eicar)]);
    const infected = await c.http().post(`${B}/dam/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', folder: '/heroes',
      filename: 'bad.png', mimeType: 'image/png', contentBase64: badPng.toString('base64'),
    });
    expect([infected.status, infected.body.code]).toEqual([422, 'CMS_DAM_MALWARE']);
    expect(infected.body.publicUrl).toBeNull();
    const infectedId = infected.body.assetId as string;
    expect(infectedId).toBeTruthy();
    const row = await c.prisma.cmsDamAsset.findUnique({ where: { id: infectedId } });
    expect(row?.scanStatus).toBe('INFECTED');
    expect(row?.status).toBe('QUARANTINED');
    const blockedDl = await c.http().get(`${B}/dam/assets/${infectedId}/content`).set(mx);
    expect([blockedDl.status, blockedDl.body.code]).toEqual([403, 'DAM_CONTENT_QUARANTINED']);

    // clamav mode with unreachable scanner → fail closed (SCAN_FAILED, no public URL)
    process.env.CMS_DAM_MALWARE_MODE = 'clamav';
    process.env.CMS_DAM_CLAMD_HOST = '127.0.0.1';
    process.env.CMS_DAM_CLAMD_PORT = '1';
    process.env.CMS_DAM_MALWARE_TIMEOUT_MS = '400';
    process.env.CMS_DAM_CLAMSCAN_BIN = '/nonexistent/clamscan-r11-03';
    const failClosed = await c.http().post(`${B}/dam/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', filename: 'fail.png', mimeType: 'image/png',
      contentBase64: png.toString('base64'),
    });
    expect([failClosed.status, failClosed.body.code]).toEqual([503, 'CMS_DAM_SCANNER_UNAVAILABLE']);
    expect(failClosed.body.publicUrl ?? null).toBeNull();
    const failedId = failClosed.body.assetId as string;
    const failedRow = await c.prisma.cmsDamAsset.findUnique({ where: { id: failedId } });
    expect(failedRow?.scanStatus).toBe('SCAN_FAILED');
    expect(failedRow?.status).toBe('QUARANTINED');
    process.env.CMS_DAM_MALWARE_MODE = 'mock';
    delete process.env.CMS_DAM_CLAMD_HOST;
    delete process.env.CMS_DAM_CLAMD_PORT;
    delete process.env.CMS_DAM_MALWARE_TIMEOUT_MS;
    delete process.env.CMS_DAM_CLAMSCAN_BIN;

    // Reference in page blocks → delete blocked
    const page = await c.http().post(`${B}/documents`).set(mx).send({
      type: 'MARKETPLACE_PAGE', slug: 'dam-ref', surface: 'marketplace', reason: 'ref asset',
      payload: {
        locales: { en: { title: 'Dam ref', bodyHtml: '<p>x</p>' } },
        blocks: [{ type: 'image', props: { assetId, alt: 'Hero' } }],
      },
    });
    expect(page.status).toBe(201);
    const delBlocked = await c.http().delete(`${B}/dam/assets/${assetId}`).set(await tok(['platform_owner'], 'cms_dam_del'));
    expect([delBlocked.status, delBlocked.body.code]).toEqual([409, 'DAM_ASSET_IN_USE']);

    const arch = await c.http().post(`${B}/dam/assets/${assetId}/archive`).set(mx);
    expect(arch.status).toBe(200);
    expect(arch.body.asset.status).toBe('ARCHIVED');

    // Clinical refused
    const clinical = await c.http().post(`${B}/dam/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', filename: 'scan.dcm', mimeType: 'image/png',
      contentBase64: png.toString('base64'), clinicalAttachment: true,
    });
    expect([clinical.status, clinical.body.code]).toEqual([422, 'CMS_DAM_INVALID']);
  });
});
