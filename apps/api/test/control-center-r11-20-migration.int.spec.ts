import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { createCtx, TestCtx } from './harness';

/**
 * R11-20: Control Center reads the independent Migration Hub.
 * Unconfigured hub stays UNKNOWN. Foreign jobs are not returned. No clinical payload.
 */
const B = '/api/v1/admin/internal/control-center/providers';
const ENV = 'CONTROL_CENTER_PROVIDER_360_ENABLED';

type HubJob = {
  id: string;
  projectId: string;
  stage: string;
  residencyCell: string;
  version: number;
  tenantId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

describe('R11-20 Provider 360 Migration Hub', () => {
  let c: TestCtx;
  const prev = {
    flag: process.env[ENV],
    markets: process.env.CONTROL_CENTER_MARKETS,
    url: process.env.KX_MIGRATION_HUB_BASE_URL,
    token: process.env.KX_MIGRATION_HUB_SERVICE_TOKEN,
  };
  const jobs = new Map<string, HubJob>();

  const tok = async (roles: string[]) => ({
    Authorization: `Bearer ${await c.token({ sub: `mig_${roles.join('_')}`, roles })}`,
  });

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
  });

  afterAll(async () => {
    for (const [k, v] of [
      [ENV, prev.flag],
      ['CONTROL_CENTER_MARKETS', prev.markets],
      ['KX_MIGRATION_HUB_BASE_URL', prev.url],
      ['KX_MIGRATION_HUB_SERVICE_TOKEN', prev.token],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await c.close();
  });

  beforeEach(async () => {
    await c.reset();
    jobs.clear();
    process.env[ENV] = 'true';
    delete process.env.KX_MIGRATION_HUB_BASE_URL;
    delete process.env.KX_MIGRATION_HUB_SERVICE_TOKEN;
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_mig_live',
        kind: 'DENTAL',
        orgRef: 'prov_org_live',
        name: 'Synthetic migration org',
        nameAr: 'منشأة ترحيل',
        market: 'EG',
        statusTokenHash: 'h',
        status: 'LIVE',
        liveAt: new Date(),
        readiness: { steps: [{ key: 'a', status: 'done' }] },
      },
    });
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_mig_sa',
        kind: 'DENTAL',
        orgRef: 'prov_org_sa',
        name: 'Synthetic SA org',
        market: 'SA',
        statusTokenHash: 'h',
        status: 'IN_REVIEW',
        readiness: { steps: [] },
      },
    });
  });

  it('unconfigured hub leaves migration UNKNOWN and does not invent NOT_STARTED', async () => {
    const r = await c.http().get(`${B}/prov_org_live`).set(await tok(['business_super_admin']));
    expect(r.status).toBe(200);
    expect(r.body.allowedTabs).toEqual(expect.arrayContaining(['migration']));
    expect(r.body.migration.availability).toBe('UNAVAILABLE');
    expect(r.body.migration.migrationStatus).toBe('UNKNOWN');
    expect(r.body.migration.clinical).toBe('DENIED');
    expect(r.body.migration.jobs).toEqual([]);
  });

  it('returns only this organisation hub jobs and hides a foreign tenant job', async () => {
    const now = '2026-12-18T09:00:00.000Z';
    jobs.set('mhjob_own', {
      id: 'mhjob_own',
      projectId: 'prov_org_live',
      stage: 'QUALITY_VALIDATION',
      residencyCell: 'eu-central-1',
      version: 2,
      tenantId: 'prov_org_live',
      createdBy: 'hub',
      createdAt: now,
      updatedAt: now,
    });
    jobs.set('mhjob_other', {
      id: 'mhjob_other',
      projectId: 'other_org',
      stage: 'COMPLETED',
      residencyCell: 'eu-central-1',
      version: 9,
      tenantId: 'other_org',
      createdBy: 'hub',
      createdAt: now,
      updatedAt: now,
    });
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (req.headers.authorization !== 'Bearer mh.fixture-token-value') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'missing_token' }));
        return;
      }
      const url = req.url ?? '';
      if (req.method === 'GET' && url.startsWith('/api/v1/migration/jobs/') ) {
        const id = decodeURIComponent(url.slice('/api/v1/migration/jobs/'.length));
        const job = jobs.get(id);
        res.writeHead(job ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(job ? { job, phi: false } : { error: 'not_found' }));
        return;
      }
      if (req.method === 'GET' && url.startsWith('/api/v1/migration/jobs')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jobs: [...jobs.values()], phi: false }));
        return;
      }
      if (req.method === 'POST' && url === '/api/v1/migration/jobs') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id: string; projectId: string; residencyCell: string; requestedTenantId: string };
          const job: HubJob = {
            id: body.id,
            projectId: body.projectId,
            stage: 'REQUESTED',
            residencyCell: body.residencyCell,
            version: 1,
            tenantId: body.requestedTenantId,
            createdBy: 'cc',
            createdAt: now,
            updatedAt: now,
          };
          jobs.set(job.id, job);
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ job, phi: false }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    process.env.KX_MIGRATION_HUB_BASE_URL = `http://127.0.0.1:${port}`;
    process.env.KX_MIGRATION_HUB_SERVICE_TOKEN = 'mh.fixture-token-value';
    try {
      const view = await c.http().get(`${B}/prov_org_live/migration`).set(await tok(['business_super_admin']));
      expect(view.status).toBe(200);
      expect(view.body.availability).toBe('AVAILABLE');
      expect(view.body.migrationStatus).toBe('QUALITY_VALIDATION');
      expect(view.body.jobs.map((j: { id: string }) => j.id)).toEqual(['mhjob_own']);
      expect(JSON.stringify(view.body)).not.toContain('mhjob_other');

      const denied = await c.http().get(`${B}/prov_org_sa/migration`).set(await tok(['business_super_admin']));
      expect(denied.status).toBe(404);

      const created = await c.http()
        .post(`${B}/prov_org_live/migration/jobs`)
        .set(await tok(['business_super_admin']))
        .send({ idempotencyKey: 'idem-mig-001' });
      expect(created.status).toBe(201);
      expect(created.body.job.stage).toBe('REQUESTED');
      expect(created.body.clinical).toBe('DENIED');
      const again = await c.http()
        .post(`${B}/prov_org_live/migration/jobs`)
        .set(await tok(['business_super_admin']))
        .send({ idempotencyKey: 'idem-mig-001' });
      expect(again.status).toBe(201);
      expect(again.body.job.id).toBe(created.body.job.id);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
