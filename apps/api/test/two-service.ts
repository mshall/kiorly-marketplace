/**
 * Two-service mode of the integration harness (CI job `two-service`, jest project `two-service`).
 *
 * The marketplace runs in this jest process as the real marketplace service on a FIXED port (the provider calls it back), against the REAL provider service started by the job
 * (its own process, its own database on the shared Postgres, ports signed with the pair secret). No FakeProvider. Provider-owned tables are read and written through
 * `ctx.prisma` as before: the proxy below sends models that only the provider's schema owns to the provider database, everything else to the marketplace database.
 * Requests go through a gateway-style `http()`: paths in apps/api/boundaries/service-route-map.json providerRules reach the provider service, the rest the in-process marketplace.
 */
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { Client } from 'pg';
import { createPrismaClient } from '@kiorly/platform/prisma/client-factory';
import type { INestApplication } from '@nestjs/common';

export const twoServiceMode = (): boolean => process.env.TWO_SERVICE === '1';
export const MARKETPLACE_PORT = Number(process.env.TWO_SERVICE_MARKETPLACE_PORT ?? 4390);
export const providerUrl = (): string => process.env.TWO_SERVICE_PROVIDER_URL ?? 'http://127.0.0.1:4021';
export const providerDbUrl = (): string => process.env.TWO_SERVICE_PROVIDER_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5433/provider_two_service?schema=public';
export const PORT_SECRET = (): string => process.env.SEPARATION_PORT_SECRET ?? '';

/** The signing key the job's identity stub wrote (private JWK); the provider verifies against the stub's /jwks. */
export function loadKeyFile(): { jwk: Record<string, unknown> } {
  const f = process.env.TWO_SERVICE_KEY_FILE;
  if (!f) throw new Error('two-service: TWO_SERVICE_KEY_FILE is not set (the job starts apps/api/scripts/two-service-idp.mjs first)');
  return { jwk: JSON.parse(fs.readFileSync(f, 'utf8')) };
}

const modelsOf = (schema: string): string[] => [...fs.readFileSync(path.resolve(__dirname, `../prisma/split/${schema}/schema.prisma`), 'utf8').matchAll(/^model (\w+) /gm)].map((m) => m[1]);
/** Models that only the provider database owns (not in the marketplace or platform schema). */
export const providerExclusiveModels = (): Set<string> => {
  const others = new Set([...modelsOf('marketplace'), ...modelsOf('platform')]);
  return new Set(modelsOf('provider').filter((m) => !others.has(m)));
};
const lower = (m: string) => m.charAt(0).toLowerCase() + m.slice(1);

let providerClient: ReturnType<typeof createPrismaClient> | undefined;
export const providerPrisma = () => (providerClient ??= createPrismaClient(providerDbUrl()));

/** `ctx.prisma` in two-service mode: provider-owned models go to the provider database. */
export function splitPrisma<T extends object>(marketplace: T): T {
  const routed = new Set([...providerExclusiveModels()].map(lower));
  return new Proxy(marketplace, {
    get: (target, prop) => {
      if (typeof prop === 'string' && routed.has(prop)) return (providerPrisma() as unknown as Record<string, unknown>)[prop];
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

const providerRules = (): RegExp[] => (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../boundaries/service-route-map.json'), 'utf8')) as { providerRules: Array<{ regex: string }> }).providerRules.map((r) => new RegExp(r.regex));
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;

/** Gateway: provider-served paths go to the provider service, everything else to the in-process marketplace. */
export function gatewayHttp(app: INestApplication): () => ReturnType<typeof request> {
  const rules = providerRules();
  const toProvider = (p: string) => rules.some((re) => re.test(p.split('?')[0]));
  const mk = () => {
    const local = request(app.getHttpServer());
    const remote = request(providerUrl());
    return new Proxy(local, {
      get: (t, prop) => (typeof prop === 'string' && (METHODS as readonly string[]).includes(prop)
        ? (p: string, ...rest: unknown[]) => ((toProvider(p) ? remote : local) as unknown as Record<string, (...a: unknown[]) => unknown>)[prop](p, ...rest)
        : Reflect.get(t, prop)),
    });
  };
  return mk as never;
}

/** Empties the provider database between tests (everything but the migration table). The provider re-seeds nothing at runtime: fixtures come from the suites. */
export async function resetProviderDb(): Promise<void> {
  const cl = new Client({ connectionString: providerDbUrl().replace(/\?schema=.*$/, '') });
  await cl.connect();
  try {
    const tables = (await cl.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`)).rows.map((r) => `"${r.tablename}"`);
    if (tables.length) await cl.query(`TRUNCATE ${tables.join(',')} RESTART IDENTITY CASCADE`);
    // same as the provider's scripts/two-service-reset.mjs: the control-plane version counter must exist after a truncate
    await cl.query('INSERT INTO "ControlState" ("id", "version") VALUES (1, 1) ON CONFLICT ("id") DO NOTHING');
  } finally { await cl.end(); }
}

/** Env the marketplace needs to reach the real provider (signed ports, remote by construction). */
export const twoServiceEnv = (): Record<string, string> => ({
  SEPARATION_PEER_PROVIDER_URL: providerUrl(), SEPARATION_PORT_CALLER: 'marketplace', KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PORT_SECRET: PORT_SECRET(),
});

/** Fixed ports of the fakes the provider process calls (its environment is fixed when it is spawned): Clinic 4391, pharmacy partner 4392, lab partner 4393. 0 = random (single-service mode). */
export const fakePort = (name: 'kiorly' | 'pharmacy' | 'lab'): number => (twoServiceMode() ? { kiorly: 4391, pharmacy: 4392, lab: 4393 }[name] : 0);
