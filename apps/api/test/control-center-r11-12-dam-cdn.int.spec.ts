import { createCtx, TestCtx } from './harness';

/**
 * R11-12 CMS DAM public delivery. Isolated CMS flag + mock scanner.
 * CLEAN resolves a version-aware URL and origin bytes; non-CLEAN never does.
 * Unauthorized product/market is denied on admin resolve. No hosted CDN PASS.
 */
const DAM = '/api/v1/admin/internal/control-center/cms/dam';
const PUB = '/api/v1/public/cms-dam';
const ENV = 'CONTROL_CENTER_CMS_PUBLISH_ENABLED';

describe('R11-12 CMS DAM public delivery', () => {
  let c: TestCtx;
  const prev = {
    cms: process.env[ENV],
    writes: process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED,
    malware: process.env.CMS_DAM_MALWARE_MODE,
    markets: process.env.CONTROL_CENTER_MARKETS,
    purge: process.env.SITE_CDN_PURGE_MODE,
    dist: process.env.SITE_CDN_DISTRIBUTION_ID,
  };

  const auth = async (sub: string, roles: string[], assignments?: unknown) => ({
    Authorization: `Bearer ${await c.token({
      sub,
      roles,
      claims: assignments === undefined ? undefined : { kx_role_assignments: assignments },
    })}`,
  });

  const mxEg = () => ({
    role: 'marketing',
    productScope: 'marketplace',
    countries: ['EG'],
    verticals: ['*'],
    status: 'ACTIVE',
  });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => {
    for (const [k, v] of [
      [ENV, prev.cms],
      ['CONTROL_CENTER_ADMIN_WRITES_ENABLED', prev.writes],
      ['CMS_DAM_MALWARE_MODE', prev.malware],
      ['CONTROL_CENTER_MARKETS', prev.markets],
      ['SITE_CDN_PURGE_MODE', prev.purge],
      ['SITE_CDN_DISTRIBUTION_ID', prev.dist],
    ] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    process.env[ENV] = 'true';
    process.env.CMS_DAM_MALWARE_MODE = 'mock';
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA,AE';
    process.env.SITE_CDN_PURGE_MODE = 'real';
    delete process.env.SITE_CDN_DISTRIBUTION_ID;
    delete process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED;
  });

  const png = () => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]);

  it('CLEAN ACTIVE asset resolves a public URL, exposes alt text, and serves cacheable bytes', async () => {
    const mx = await auth('r11_12_mx', ['marketing']);
    const up = await c.http().post(`${DAM}/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', filename: 'hero.png', mimeType: 'image/png',
      contentBase64: png().toString('base64'), altTextEn: 'Clinic hero', altTextAr: 'بطل العيادة',
    });
    expect(up.status).toBe(201);
    expect(up.body.asset.scanStatus).toBe('CLEAN');
    expect(up.body.asset.publicUrl).toMatch(/\/api\/v1\/public\/cms-dam\/cmsa_[^/]+\/v\/1$/);
    const id = up.body.asset.id as string;

    const resolved = await c.http().get(`${DAM}/assets/${id}`).set(mx);
    expect(resolved.status).toBe(200);
    expect(resolved.body.asset.publicUrl).toBe(up.body.asset.publicUrl);
    expect(resolved.body.asset.altText).toEqual({ en: 'Clinic hero', ar: 'بطل العيادة' });
    const cat = await c.http().get(`${DAM}/catalogue`).set(mx);
    expect(cat.body.delivery.cdn.failClosed).toBe(true);

    const meta = await c.http().get(`${PUB}/${id}`);
    expect(meta.status).toBe(200);
    expect(meta.headers['cache-control']).toMatch(/public/);
    expect(meta.body.altText.en).toBe('Clinic hero');
    expect(meta.body.publicUrl).toBe(up.body.asset.publicUrl);

    const file = await c.http().get(`${PUB}/${id}/v/1`);
    expect(file.status).toBe(200);
    expect(file.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(file.headers['content-type']).toMatch(/image\/png/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');
  });

  it('QUARANTINED / INFECTED / SCAN_FAILED / REJECTED cannot resolve a public URL or bytes', async () => {
    const mx = await auth('r11_12_scan', ['marketing']);
    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
    const infected = await c.http().post(`${DAM}/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', filename: 'bad.png', mimeType: 'image/png',
      contentBase64: Buffer.concat([png(), Buffer.from(eicar)]).toString('base64'),
    });
    expect([infected.status, infected.body.code]).toEqual([422, 'CMS_DAM_MALWARE']);
    const infectedId = infected.body.assetId as string;
    expect(infected.body.publicUrl).toBeNull();

    const infectedResolve = await c.http().get(`${DAM}/assets/${infectedId}`).set(mx);
    expect(infectedResolve.status).toBe(200);
    expect(infectedResolve.body.asset.publicUrl).toBeNull();
    expect(infectedResolve.body.asset.scanStatus).toBe('INFECTED');

    const infectedPub = await c.http().get(`${PUB}/${infectedId}`);
    expect(infectedPub.status).toBe(404);
    expect(infectedPub.body.code).toBe('DAM_NOT_PUBLIC');
    expect(infectedPub.headers['cache-control']).toBe('no-store');
    const infectedBytes = await c.http().get(`${PUB}/${infectedId}/v/1`);
    expect(infectedBytes.status).toBe(404);

    process.env.CMS_DAM_MALWARE_MODE = 'clamav';
    process.env.CMS_DAM_CLAMD_HOST = '127.0.0.1';
    process.env.CMS_DAM_CLAMD_PORT = '1';
    process.env.CMS_DAM_MALWARE_TIMEOUT_MS = '400';
    process.env.CMS_DAM_CLAMSCAN_BIN = '/nonexistent/clamscan-r11-12';
    const failClosed = await c.http().post(`${DAM}/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', filename: 'fail.png', mimeType: 'image/png',
      contentBase64: png().toString('base64'),
    });
    expect([failClosed.status, failClosed.body.code]).toEqual([503, 'CMS_DAM_SCANNER_UNAVAILABLE']);
    const failedId = failClosed.body.assetId as string;
    process.env.CMS_DAM_MALWARE_MODE = 'mock';
    delete process.env.CMS_DAM_CLAMD_HOST;
    delete process.env.CMS_DAM_CLAMD_PORT;
    delete process.env.CMS_DAM_MALWARE_TIMEOUT_MS;
    delete process.env.CMS_DAM_CLAMSCAN_BIN;

    const failedResolve = await c.http().get(`${DAM}/assets/${failedId}`).set(mx);
    expect(failedResolve.body.asset.publicUrl).toBeNull();
    expect(failedResolve.body.asset.scanStatus).toBe('SCAN_FAILED');
    expect((await c.http().get(`${PUB}/${failedId}`)).status).toBe(404);

    await c.prisma.cmsDamAsset.update({
      where: { id: infectedId },
      data: { scanStatus: 'REJECTED', status: 'QUARANTINED' },
    });
    expect((await c.http().get(`${DAM}/assets/${infectedId}`).set(mx)).body.asset.publicUrl).toBeNull();
    expect((await c.http().get(`${PUB}/${infectedId}`)).status).toBe(404);

    await c.prisma.cmsDamAsset.update({
      where: { id: infectedId },
      data: { scanStatus: 'QUARANTINED', status: 'QUARANTINED' },
    });
    expect((await c.http().get(`${PUB}/${infectedId}/file`)).status).toBe(404);
  });

  it('unauthorized product/market cannot resolve another seat’s public URL', async () => {
    const owner = await auth('r11_12_owner', ['platform_owner']);
    const egEditor = await auth('r11_12_eg', ['marketing'], [mxEg()]);
    const saUp = await c.http().post(`${DAM}/assets`).set(owner).send({
      product: 'marketplace', market: 'SA', filename: 'sa.png', mimeType: 'image/png',
      contentBase64: png().toString('base64'), altTextEn: 'SA',
    });
    expect(saUp.status).toBe(201);
    const saId = saUp.body.asset.id as string;

    const denied = await c.http().get(`${DAM}/assets/${saId}`).set(egEditor);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toMatch(/FORBIDDEN_/);

    const bizDenied = await c.http().post(`${DAM}/assets`).set(egEditor).send({
      product: 'business', market: 'EG', filename: 'biz.png', mimeType: 'image/png',
      contentBase64: png().toString('base64'),
    });
    expect(bizDenied.status).toBe(403);
  });

  it('archived CLEAN assets lose their public URL; clinical uploads never mint one', async () => {
    const mx = await auth('r11_12_arch', ['marketing']);
    const up = await c.http().post(`${DAM}/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', filename: 'arch.png', mimeType: 'image/png',
      contentBase64: png().toString('base64'),
    });
    const id = up.body.asset.id as string;
    const arch = await c.http().post(`${DAM}/assets/${id}/archive`).set(mx);
    expect(arch.status).toBe(200);
    expect(arch.body.asset.publicUrl).toBeNull();
    expect((await c.http().get(`${PUB}/${id}`)).status).toBe(404);
    expect((await c.http().get(`${PUB}/${id}/v/1`)).status).toBe(404);

    const clinical = await c.http().post(`${DAM}/assets`).set(mx).send({
      product: 'marketplace', market: 'EG', filename: 'scan.dcm', mimeType: 'image/png',
      contentBase64: png().toString('base64'), clinicalAttachment: true,
    });
    expect([clinical.status, clinical.body.code]).toEqual([422, 'CMS_DAM_INVALID']);
    expect(clinical.body.publicUrl ?? null).toBeNull();
  });
});
