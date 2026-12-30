/**
 * Q-794 slice 2 (REG-FC-SNAPSHOT-CONTAINER-DB, Option 1 item 2): the snapshot-only owner entry of the Marketplace repository.
 * Synthetic product key and synthetic product row only; the kernel database is a recording stand-in (no database, no network), so start-up and the one served
 * route are observed exactly. Negative composition and negative authz are asserted next to the positive signed read.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CONTROL_PLANE_PRODUCT_KEY_HEADER, signKiorlyRequest, verifySnapshot } from '@kiorly/contracts';
import { encryptField } from '@kiorly/platform/common/crypto';
import { applyHttpHardening } from '@kiorly/platform/common/security';
import { ControlPlaneModule, FlagDefinitionSyncService, FlagSnapshotOwnerModule, FlagsService, SnapshotFlagsModule } from '@kiorly/platform/control-plane/control-plane-public';
import { HealthModule } from '@kiorly/platform/health/health.module';
import { OutboxModule, OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import request from 'supertest';
import { setupApp } from './app.setup';
import { assertControlPlaneEntryEnv, ControlPlaneRoot } from './control-plane-root';

const SNAPSHOT_PATH = '/api/v1/control/v1/flags/snapshot';
const KEY_ID = 'pk_synthetic_clinic';
const SECRET = 'synthetic-secret-not-real';
const PRODUCT = 'kiorly-clinic';
const OTHER_PRODUCT = 'kiorly-pharmacy';
const VERSION = 7;

type Args = { where?: Record<string, unknown>; data?: Record<string, unknown> };

/** Recording kernel-database stand-in. Every delegate call is recorded; a flag-definition write throws so a start-up or serve-time write fails loudly. */
function syntheticDb() {
  const calls: string[] = [];
  const updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  const reg = { id: 'reg_synthetic', keyId: KEY_ID, product: PRODUCT, secretEnc: encryptField(SECRET), active: true };
  const record = (name: string) => { calls.push(name); };
  const db = {
    productRegistration: {
      findUnique: async (args: Args) => {
        const where = args.where ?? {};
        record(`productRegistration.findUnique(${JSON.stringify(where)})`);
        if (typeof where.keyId === 'string') return where.keyId === KEY_ID ? reg : null;
        if (typeof where.product === 'string') return where.product === PRODUCT ? reg : null;
        return null;
      },
      update: async (args: Args) => {
        const where = args.where ?? {};
        const data = args.data ?? {};
        record(`productRegistration.update(${JSON.stringify(where)})`);
        updates.push({ where, data });
        return reg;
      },
    },
    flagDefinition: {
      findMany: async () => {
        record('flagDefinition.findMany');
        return [{ key: 'clinic.direct_site_api_v1', product: PRODUCT, class: 'LAUNCH_LOCKED', scopes: ['MARKET', 'ORG'], dependsOn: [], launchLocked: true, gateIds: [] }];
      },
      upsert: async () => { record('flagDefinition.upsert'); throw new Error('a flag-definition write is not allowed on the snapshot-only owner'); },
    },
    flagValue: {
      findMany: async () => { record('flagValue.findMany'); return []; },
    },
    flagGateEvidence: {
      findMany: async () => { record('flagGateEvidence.findMany'); return []; },
    },
    controlState: {
      findUnique: async () => { record('controlState.findUnique'); return { id: 1, version: VERSION, updatedAt: new Date('2026-12-31T00:00:00.000Z') }; },
    },
    organisationAttribute: {
      findMany: async () => { record('organisationAttribute.findMany'); return []; },
    },
    $queryRaw: async () => { record('$queryRaw'); return [{ ok: 1 }]; },
  };
  return { db, calls, updates };
}

/** Signed headers for the owner snapshot route: product key header + HMAC headers (the client-key header is replaced by the product key header, as in the BC owner spec). */
function signedHeaders(o: { key?: string; secret?: string; path?: string } = {}): Record<string, string> {
  const key = o.key ?? KEY_ID;
  const s = signKiorlyRequest({ clientKey: key, clientSecret: o.secret ?? SECRET, method: 'GET', path: o.path ?? SNAPSHOT_PATH });
  const headers: Record<string, string> = { ...s.headers, [CONTROL_PLANE_PRODUCT_KEY_HEADER]: key };
  delete headers['X-Kiorly-Client-Key'];
  return headers;
}

type RouterLayer = { route?: { path?: string; methods?: Record<string, boolean> } };

/**
 * `/api/v1/` routes actually registered on the Express router (route layers only; middleware layers carry no route). setupApp's global-prefix exclusions add
 * all-method bypass layers for the public site paths (`/r/:code`, `/q/:code`, `/a/:id`, `/appointment/:id`, `/.well-known/*`); they are not part of the API
 * surface this service exposes and no controller answers them.
 */
function routesOf(app: INestApplication): string[] {
  const http = app.getHttpAdapter().getInstance() as { router?: { stack?: RouterLayer[] } };
  const stack = http.router?.stack ?? [];
  return stack
    .flatMap((layer) => {
      const route = layer.route;
      if (!route?.path || !route.methods) return [];
      return Object.entries(route.methods).filter(([, on]) => on).map(([method]) => `${method.toUpperCase()} ${route.path}`);
    })
    .filter((line) => line.includes(' /api/v1/'))
    .sort();
}

describe('control-plane entry (Q-794 slice 2)', () => {
  const savedEnv = { jobs: process.env.JOBS_ENABLED, migrate: process.env.PRISMA_MIGRATE_ON_BOOT };
  const apps: INestApplication[] = [];

  beforeAll(() => { process.env.JOBS_ENABLED = 'false'; process.env.PRISMA_MIGRATE_ON_BOOT = 'false'; });
  afterAll(() => {
    if (savedEnv.jobs === undefined) delete process.env.JOBS_ENABLED; else process.env.JOBS_ENABLED = savedEnv.jobs;
    if (savedEnv.migrate === undefined) delete process.env.PRISMA_MIGRATE_ON_BOOT; else process.env.PRISMA_MIGRATE_ON_BOOT = savedEnv.migrate;
  });
  afterEach(async () => { while (apps.length) await apps.pop()!.close(); });

  /** Boots the real root with the real PrismaModule/OutboxModule/FlagSnapshotOwnerModule/HealthModule and only the database handle replaced. */
  async function bootApp(db: unknown): Promise<INestApplication> {
    const mod = await Test.createTestingModule({ imports: [ControlPlaneRoot] })
      .overrideProvider(PrismaService).useValue(db)
      .compile();
    const app = mod.createNestApplication({ rawBody: true, logger: false });
    setupApp(app);
    applyHttpHardening(app);
    await app.init();
    apps.push(app);
    return app;
  }

  describe('control-plane root composition (negative)', () => {
    it('imports exactly the kernel database module, the outbox module, the snapshot owner module and the health module; none of the console, snapshot consumer, auth or app root is mentioned', () => {
      const src = readFileSync(join(__dirname, 'control-plane-root.ts'), 'utf8');
      const specifiers = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]).sort();
      expect(specifiers).toEqual([
        '@nestjs/common',
        '@kiorly/platform/control-plane/control-plane-public',
        '@kiorly/platform/health/health.module',
        '@kiorly/platform/outbox/outbox-public',
        '@kiorly/platform/prisma/prisma.module',
      ].sort());
      const names = [...src.matchAll(/import\s*\{([^}]+)\}\s*from/g)].flatMap((m) => m[1].split(',').map((s) => s.trim())).sort();
      expect(names).toEqual(['FlagSnapshotOwnerModule', 'HealthModule', 'Module', 'OutboxModule', 'PrismaModule'].sort());
      for (const token of ['ControlPlaneModule', 'SnapshotFlagsModule', 'AuthModule', 'AppModule', 'FlagDefinitionSyncService', 'createServiceModule', 'composeServiceModule', 'useAppModule', 'MarketplaceFlagsModule', 'ServicePortsModule', 'PortServerController', 'OwnerClientsModule']) {
        expect({ token, mentioned: src.includes(token) }).toEqual({ token, mentioned: false });
      }
    });

    it('the booted container mounts only the owner snapshot controller and the health controller: no write/admin controller, no flag-definition sync provider, no console/auth/snapshot-consumer/app module', async () => {
      const { db } = syntheticDb();
      const app = await bootApp(db);
      const modules = app.get(ModulesContainer);
      const metatypes = [...modules.values()].flatMap((m) => (m.metatype ? [m.metatype] : []));
      const names = metatypes.map((m) => m.name);
      for (const m of [PrismaModule, OutboxModule, FlagSnapshotOwnerModule, HealthModule]) expect(metatypes).toContain(m);
      expect(metatypes).not.toContain(ControlPlaneModule);
      expect(metatypes).not.toContain(SnapshotFlagsModule);
      expect(names).not.toContain('AppModule');
      expect(names).not.toContain('AuthModule');
      expect(names).not.toContain('MarketplaceFlagsModule');
      const controllerNames = [...modules.values()]
        .flatMap((m) => [...m.controllers.values()].map((w) => w.metatype?.name))
        .filter((n): n is string => typeof n === 'string')
        .sort();
      expect(controllerNames).toEqual(['FlagSnapshotOwnerController', 'HealthController']);
      expect(() => app.get(FlagDefinitionSyncService, { strict: false })).toThrow();
      expect(app.get(FlagsService, { strict: false })).toBeInstanceOf(FlagsService);
      expect(app.get(OutboxService, { strict: false })).toBeInstanceOf(OutboxService);
    });
  });

  describe('route inventory (negative authz)', () => {
    it('answers only the snapshot GET and the health routes; control write/admin routes and products are 404 even with valid signing headers', async () => {
      const { db } = syntheticDb();
      const app = await bootApp(db);
      const server = app.getHttpServer();

      expect((await request(server).get('/api/v1/health/live')).status).toBe(200);
      const ready = await request(server).get('/api/v1/health/ready');
      expect(ready.status).toBe(200);
      expect(ready.body).toMatchObject({ status: 'ready' });
      const providers = await request(server).get('/api/v1/health/providers');
      expect(providers.status).toBe(200);
      expect(Array.isArray(providers.body.providers)).toBe(true);
      // the snapshot path exists (the guard refuses the unsigned request: 401, not 404)
      expect((await request(server).get(`${SNAPSHOT_PATH}?product=${PRODUCT}`)).status).toBe(401);

      // complete inventory: exactly these routes are registered
      expect(routesOf(app)).toEqual([
        `GET ${SNAPSHOT_PATH}`,
        'GET /api/v1/health/live',
        'GET /api/v1/health/providers',
        'GET /api/v1/health/ready',
      ].sort());

      const forbidden: Array<[string, string]> = [
        ['post', SNAPSHOT_PATH],
        ['put', SNAPSHOT_PATH],
        ['post', '/api/v1/control/v1/flags/clinic.direct_site_api_v1/values'],
        ['put', '/api/v1/control/v1/flags/clinic.direct_site_api_v1/values'],
        ['put', '/api/v1/control/v1/flags/clinic.direct_site_api_v1/gate'],
        ['post', '/api/v1/control/v1/flags/clinic.direct_site_api_v1/sweep'],
        ['get', '/api/v1/control/v1/products'],
        ['post', '/api/v1/control/v1/products'],
        ['get', '/api/v1/admin/flags'],
        ['post', '/api/v1/admin/flags'],
        ['put', '/api/v1/admin/flags/x/values'],
        ['get', '/api/v1/flags/effective'],
        ['post', '/api/v1/flags/effective'],
        ['post', '/api/v1/auth/login'],
      ];
      for (const [method, path] of forbidden) {
        const call = (request(server) as unknown as Record<string, (u: string) => request.Test>)[method];
        const r = await call.call(request(server), path).set(signedHeaders());
        expect({ method, path, status: r.status }).toEqual({ method, path, status: 404 });
      }
    });
  });

  describe('snapshot route authz with a synthetic registered product key', () => {
    it('a signed GET returns 200 with ETag, no-cache and a signature that verifies; the only write is the caller registration touch', async () => {
      const { db, calls, updates } = syntheticDb();
      const app = await bootApp(db);
      const r = await request(app.getHttpServer()).get(`${SNAPSHOT_PATH}?product=${PRODUCT}`).set(signedHeaders());
      expect(r.status).toBe(200);
      expect(r.headers.etag).toBe(`"v${VERSION}:${PRODUCT}"`);
      expect(r.headers['cache-control']).toBe('no-cache');
      expect(r.body).toMatchObject({ product: PRODUCT, version: VERSION, generatedAt: '2026-12-31T00:00:00.000Z' });
      expect(typeof r.body.signature).toBe('string');
      expect(r.body.signature.length).toBeGreaterThan(20);
      expect(verifySnapshot(SECRET, r.body)).toBe(true);
      expect(verifySnapshot('synthetic-not-the-secret', r.body)).toBe(false);
      expect(verifySnapshot(SECRET, { ...r.body, version: VERSION + 1 })).toBe(false);
      expect(Array.isArray(r.body.flags)).toBe(true);
      expect(r.body.flags.length).toBeGreaterThan(0);
      expect(r.body.flags.every((f: { key?: unknown }) => typeof f.key === 'string')).toBe(true);
      expect(r.body.flags[0]).toMatchObject({ key: 'clinic.direct_site_api_v1', launchLocked: true, gateSatisfied: false });
      // one serve-time write: lastFetchedVersion/lastFetchedAt on the caller's registration; zero flag-table writes
      expect(updates).toHaveLength(1);
      expect(updates[0].where).toEqual({ product: PRODUCT });
      expect(updates[0].data).toMatchObject({ lastFetchedVersion: VERSION });
      expect(calls.filter((c) => /^flag(Definition|Value|GateEvidence)\.(upsert|create|update|delete)/.test(c))).toEqual([]);
      expect(calls.filter((c) => /^controlState\.(upsert|update)/.test(c))).toEqual([]);
    });

    it('a matching If-None-Match answers 304 without a body', async () => {
      const { db } = syntheticDb();
      const app = await bootApp(db);
      const r = await request(app.getHttpServer()).get(`${SNAPSHOT_PATH}?product=${PRODUCT}`).set({ ...signedHeaders(), 'If-None-Match': `"v${VERSION}:${PRODUCT}"` });
      expect(r.status).toBe(304);
      expect(r.text ?? '').toBe('');
    });

    it('an unsigned request is 401 PRODUCT_KEY_REQUIRED and never reaches the database', async () => {
      const { db, calls } = syntheticDb();
      const app = await bootApp(db);
      const r = await request(app.getHttpServer()).get(`${SNAPSHOT_PATH}?product=${PRODUCT}`);
      expect(r.status).toBe(401);
      expect(JSON.stringify(r.body)).toContain('PRODUCT_KEY_REQUIRED');
      expect(calls).toEqual([]);
    });

    it('an unknown product key is 401 UNKNOWN_PRODUCT_KEY and reads no flag table', async () => {
      const { db, calls } = syntheticDb();
      const app = await bootApp(db);
      const r = await request(app.getHttpServer()).get(`${SNAPSHOT_PATH}?product=${PRODUCT}`).set(signedHeaders({ key: 'pk_synthetic_unknown' }));
      expect(r.status).toBe(401);
      expect(JSON.stringify(r.body)).toContain('UNKNOWN_PRODUCT_KEY');
      expect(calls.filter((c) => c.startsWith('flagDefinition.') || c.startsWith('controlState.') || c.startsWith('flagValue.'))).toEqual([]);
    });

    it('a wrong secret for the registered key is 401 and reads no flag table', async () => {
      const { db, calls } = syntheticDb();
      const app = await bootApp(db);
      const r = await request(app.getHttpServer()).get(`${SNAPSHOT_PATH}?product=${PRODUCT}`).set(signedHeaders({ secret: 'synthetic-wrong-secret' }));
      expect(r.status).toBe(401);
      expect(JSON.stringify(r.body)).toContain('HMAC');
      expect(calls.filter((c) => c.startsWith('flagDefinition.') || c.startsWith('controlState.') || c.startsWith('flagValue.'))).toEqual([]);
    });

    it('a registered key asked for another product is 403 PRODUCT_KEY_MISMATCH', async () => {
      const { db, calls } = syntheticDb();
      const app = await bootApp(db);
      const r = await request(app.getHttpServer()).get(`${SNAPSHOT_PATH}?product=${OTHER_PRODUCT}`).set(signedHeaders());
      expect(r.status).toBe(403);
      expect(JSON.stringify(r.body)).toContain('PRODUCT_KEY_MISMATCH');
      expect(calls.filter((c) => c.startsWith('flagDefinition.') || c.startsWith('controlState.'))).toEqual([]);
    });

    it('a missing product query is 400 PRODUCT_REQUIRED', async () => {
      const { db } = syntheticDb();
      const app = await bootApp(db);
      const r = await request(app.getHttpServer()).get(SNAPSHOT_PATH).set(signedHeaders());
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain('PRODUCT_REQUIRED');
    });
  });

  describe('start-up: read-mostly, zero database calls, zero flag-definition writes, zero migrations', () => {
    it('booting the root with JOBS_ENABLED=false and PRISMA_MIGRATE_ON_BOOT=false makes zero database calls and runs no flag-definition write or migration', async () => {
      const { db, calls, updates } = syntheticDb();
      const app = await bootApp(db);
      expect(calls).toEqual([]);
      expect(updates).toEqual([]);
      expect(calls.filter((c) => /migrat|\$executeRaw|\$queryRaw/.test(c))).toEqual([]);
      expect(calls.filter((c) => c.startsWith('flagDefinition.') || c.startsWith('flagValue.') || c.startsWith('flagGateEvidence.'))).toEqual([]);
    });

    it('the entry assertion fails closed unless the read-mostly settings are in force', () => {
      expect(() => assertControlPlaneEntryEnv({ JOBS_ENABLED: 'false', PRISMA_MIGRATE_ON_BOOT: 'false' })).not.toThrow();
      expect(() => assertControlPlaneEntryEnv({ JOBS_ENABLED: ' FALSE ' })).not.toThrow();
      const refused: Array<Record<string, string | undefined>> = [
        {},
        { JOBS_ENABLED: 'true' },
        { JOBS_ENABLED: '0' },
        { JOBS_ENABLED: 'yes' },
        { PRISMA_MIGRATE_ON_BOOT: 'false' },
        { JOBS_ENABLED: 'false', PRISMA_MIGRATE_ON_BOOT: 'true' },
        { JOBS_ENABLED: 'false', PRISMA_MIGRATE_ON_BOOT: 'TRUE' },
      ];
      for (const env of refused) {
        let threw = false;
        try { assertControlPlaneEntryEnv(env); } catch { threw = true; }
        expect({ env, threw }).toEqual({ env, threw: true });
      }
    });
  });

  describe('main-control-plane.ts bootstrap (design section 3.2)', () => {
    const src = readFileSync(join(__dirname, 'main-control-plane.ts'), 'utf8');
    it('creates the control-plane root with rawBody, installs setupApp and applyHttpHardening, listens on cfg().port and exits 1 on a failed start', () => {
      expect(src).toContain("import 'reflect-metadata'");
      expect(src).toContain('NestFactory.create(ControlPlaneRoot, { rawBody: true })');
      expect(src).toContain('setupApp(app)');
      expect(src).toContain('applyHttpHardening(app)');
      expect(src).toContain('await app.listen(cfg().port)');
      expect(src).toContain('assertControlPlaneEntryEnv(process.env)');
      expect(src).toContain('assertHostConfig()');
      expect(src).toContain('assertProductionSecrets()');
      expect(src).toMatch(/\.catch\(\(e\) => \{ console\.error\(`FATAL: the control-plane service failed to start/);
      expect(src).toContain('process.exit(1)');
    });

    it('starts no job scheduler, channel config, provider startup, process safety net, signed ports, CORS or swagger, and never composes the marketplace app', () => {
      for (const forbidden of ['installJobScheduler', 'bootChannelConfig', 'logProviderStartup', 'installProcessSafetyNet', 'ServicePortsModule', 'OwnerClientsModule', 'SwaggerModule', 'buildOpenApi', 'enableCors', 'createServiceModule', 'composeServiceModule', 'useAppModule', 'AppModule', 'MarketplaceFlagsModule', 'assertProviderPeerConfigured', 'assertRxSecret']) {
        expect({ forbidden, present: src.includes(forbidden) }).toEqual({ forbidden, present: false });
      }
    });
  });
});
