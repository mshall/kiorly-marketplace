import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_GUARD } from '@nestjs/core';
import { ControlPlaneModule, SnapshotFlagsModule, SnapshotFlagsService, FlagsService, FLAG_CATALOGUE } from '@kiorly/platform/control-plane/control-plane-public';
import { productKeyOwnerPort } from '@kiorly/platform/product-key-owner-port';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { CATALOGUE_CODE_DEFAULTS } from '@kiorly/contracts';
import { AppModule } from './app.module';
import { createMarketplaceAppModule, hybridFlagsService, ownerBackedFlagsService, MARKETPLACE_FLAGS_PRODUCT, MarketplaceFlagsModule, marketplaceServiceRoots, type ProductKeySecretLookup } from './marketplace-flags-root';
import { API_SRC, SRC_ROOTS } from '../test/platform-src';

/**
 * AH-C2 Phase B wave W0 (W688). The MARKETPLACE service reads flags from the signed snapshot (no flag tables); the monolith, the integration harness and the owner
 * process keep AppModule with ControlPlaneModule.
 */
const imports = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const isSnapshot = (m: unknown): boolean => (m as { module?: unknown })?.module === MarketplaceFlagsModule;
const snapshotModule = (m: unknown): { providers?: Array<{ provide?: unknown }>; controllers?: unknown[] } => (m as { imports: Array<{ module?: unknown }> }).imports.find((i) => i.module === SnapshotFlagsModule) as never;

describe('marketplace service roots (flags from the signed snapshot)', () => {
  const app = imports(AppModule);
  const svc = marketplaceServiceRoots(app);

  it('AppModule is untouched: it still has ControlPlaneModule (monolith, harness, owner process)', () => {
    expect(app).toContain(ControlPlaneModule);
    expect(app.some(isSnapshot)).toBe(false);
  });
  it('replaces ControlPlaneModule IN PLACE (same position, same length: the global guard order is unchanged) and never keeps both', () => {
    expect(svc).toHaveLength(app.length);
    const at = app.indexOf(ControlPlaneModule);
    expect(isSnapshot(svc[at])).toBe(true);
    expect(svc).not.toContain(ControlPlaneModule);
    expect(svc.filter(isSnapshot)).toHaveLength(1);
    svc.forEach((r, i) => { if (i !== at) expect(r).toBe(app[i]); });
  });
  it('the derived root module carries exactly those imports, and the module registers the guard, the key source and the effective-flags controller', () => {
    const root = createMarketplaceAppModule(AppModule);
    expect(imports(root)).toHaveLength(app.length);
    const dyn = snapshotModule(svc.find(isSnapshot));
    expect(dyn.providers?.some((p) => p.provide === APP_GUARD)).toBe(true); // @RequiresFlag stays enforced (a missing guard would leave every flagged route open)
    expect(dyn.controllers).toHaveLength(1);
  });
  it('ProductKeyGuard keeps working: only productSecret is answered from ProductRegistration (not the owner-only 405), every other FlagsService call stays on the snapshot service', async () => {
    const findUnique = jest.fn().mockResolvedValue(null);
    const snapshot = { evaluate: jest.fn(() => 'snap'), productSecret: jest.fn(() => { throw new Error('FLAGS_OWNER_ONLY'); }) };
    const h = hybridFlagsService(snapshot as never, { productRegistration: { findUnique } } as never) as unknown as { evaluate: () => string; productSecret: (k: string) => Promise<unknown> };
    expect(h.evaluate()).toBe('snap');
    await expect(h.productSecret('k1')).resolves.toBeNull();
    expect(findUnique).toHaveBeenCalledWith({ where: { keyId: 'k1' } });
    expect(snapshot.productSecret).not.toHaveBeenCalled();
  });
  it('no Marketplace module imports ControlPlaneModule directly any more (a second FlagsService provider)', () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['generated', 'node_modules'].includes(e.name) ? [] : walk(join(d, e.name))) : /\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name) ? [join(d, e.name)] : []));
    const offenders = walk(API_SRC).filter((f) => /import\s*\{[^}]*\bControlPlaneModule\b[^}]*\}/.test(readFileSync(f, 'utf8')) && !f.endsWith('marketplace-flags-root.ts') && !f.endsWith('app.module.ts'));
    expect(offenders).toEqual([]);
  });
});

/**
 * Key coverage: the snapshot is per product. A flag key the Marketplace code reads that is NOT in the product snapshot answers its code default there (ordinary ON,
 * launch-locked closed), so an OFF override recorded at the owner for an ordinary key would be invisible. This list is the audited exception set (W688, 27 Dec 2026);
 * a new key must be in the snapshot or be added here with a decision. Nothing in this test changes a flag value, class or gate.
 */
describe('flag key coverage of the marketplace snapshot (product kiorly)', () => {
  const cat = FLAG_CATALOGUE.filter((d) => !d.key.includes('<'));
  const byKey = new Map(cat.map((d) => [d.key, d]));
  const inSnapshot = new Set<string>();
  const visit = (k: string): void => { if (inSnapshot.has(k) || !byKey.has(k)) return; inSnapshot.add(k); byKey.get(k)!.dependsOn.forEach(visit); };
  cat.filter((d) => d.product === MARKETPLACE_FLAGS_PRODUCT || d.product === 'all').forEach((d) => visit(d.key));

  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['generated', 'node_modules'].includes(e.name) ? [] : files(join(d, e.name))) : /\.ts$/.test(e.name) && !/\.(spec|test)\.ts$/.test(e.name) ? [join(d, e.name)] : []));
  const literals = new Set<string>();
  const definitions = /control-plane[\\/](flag-catalogue|gate-catalogue|flag-governance|safety-controls)\.ts$/; // the catalogue itself names every key
  for (const f of SRC_ROOTS.flatMap((r) => files(r)).filter((x) => !definitions.test(x))) for (const m of readFileSync(f, 'utf8').matchAll(/['"`]([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)['"`]/g)) if (byKey.has(m[1]) || (CATALOGUE_CODE_DEFAULTS as Record<string, unknown>)[m[1]]) literals.add(m[1]);

  const KNOWN_OUTSIDE: Record<string, string> = {
    'clinic.kiorly_listing': 'ordinary flag of product kiorly-clinic, org-scoped OFF hides a provider from public surfaces: an owner OFF is invisible here (read in public-site/site-index.service.ts)',
    'clinic.record_share_patient_app': 'ordinary flag of product kiorly-clinic: an owner OFF would not stop NEW record sharing here (records/records.service.ts)',
    'nurse.care_plans': 'launch-locked flag of product kiorly-nurse: closed here even after the owner records the gate (strict, never permissive)',
    'clinic.direct_site_api_v1': 'launch-locked flag of product kiorly-clinic read by the shipped platform kiorly-link client (0.95.0, W104): closed here even after the owner records the gate (strict, never permissive)',
  };

  it('every key the Marketplace code reads is in the kiorly snapshot, except the audited exceptions (and those still exist in code)', () => {
    const outside = [...literals].filter((k) => !inSnapshot.has(k)).sort();
    expect(outside).toEqual(Object.keys(KNOWN_OUTSIDE).sort());
  });
  it('an exception that is launch-locked closes safely (strict), an ordinary one is the permissive risk: the list is exactly the 2 ordinary and 2 locked keys', () => {
    const locked = Object.keys(KNOWN_OUTSIDE).filter((k) => byKey.get(k)?.launchLocked || byKey.get(k)?.class === 'LAUNCH_LOCKED');
    expect(locked).toEqual(['nurse.care_plans', 'clinic.direct_site_api_v1']);
  });
  it('the service entry point really uses createMarketplaceAppModule(AppModule) (reverting it must turn this red)', () => {
    expect(readFileSync(join(API_SRC, 'service-bootstrap.ts'), 'utf8')).toMatch(/useAppModule\(createMarketplaceAppModule\(AppModule\)\)/);
  });
});

/**
 * AH-C2 V22.5 CP-16b (W768 `productSecret` residual). Synthetic key/secret only. Default (env unset/false) stays today's local Prisma path; REMOTE selects the owner-backed
 * read-only `product-key-owner.productSecret` lookup with no PrismaService on that path. Fail closed: outage -> typed 503, never null; malformed key id -> null (guard 401).
 */
describe('owner-backed productSecret (CP-16b W768 residual)', () => {
  const KEY = 'ff_synthetic_dev';
  const SECRET = 'synthetic-secret-not-a-credential';
  const REMOTE_ENV = { SEPARATION_PORT_PRODUCT_KEY_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://shared.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(32) };
  const provider = (dyn: { providers?: unknown[] }) => (dyn.providers as Array<{ provide?: unknown; useFactory?: (...a: unknown[]) => FlagsService; inject?: unknown[] }>).find((p) => p.provide === FlagsService)!;
  const snapshot = () => ({ evaluate: jest.fn(() => 'snap'), productSecret: jest.fn(async () => { throw new Error('FLAGS_OWNER_ONLY'); }) });
  const lookupOf = (impl: (keyId: string) => Promise<{ product: string; secret: string } | null>): ProductKeySecretLookup & { productSecret: jest.Mock } => ({ productSecret: jest.fn(impl) as never });

  it.each([[{}], [{ SEPARATION_PORT_PRODUCT_KEY_OWNER_REMOTE: 'false' }]])('unset or false keeps the legacy provider: inject SnapshotFlagsService + PrismaService, productSecret answers from ProductRegistration as today (%j)', async (env) => {
    const dyn = MarketplaceFlagsModule.forRoot({ env });
    const p = provider(dyn);
    expect(p.inject).toEqual([SnapshotFlagsService, PrismaService]);
    const findUnique = jest.fn().mockResolvedValue(null);
    const h = p.useFactory!(snapshot(), { productRegistration: { findUnique } });
    await expect(h.productSecret(KEY)).resolves.toBeNull();
    expect(findUnique).toHaveBeenCalledWith({ where: { keyId: KEY } });
  });

  it('REMOTE selects the owner-backed provider with no PrismaService on that path; only productSecret leaves the snapshot service', async () => {
    const snap = snapshot();
    const owner = lookupOf(async (keyId) => (keyId === KEY ? { product: 'kiorly', secret: SECRET } : null));
    const p = provider(MarketplaceFlagsModule.forRoot({ env: REMOTE_ENV, ownerLookup: owner }));
    expect(p.inject).toEqual([SnapshotFlagsService]);
    expect(p.inject).not.toContain(PrismaService);
    const h = p.useFactory!(snap);
    expect((h as unknown as { evaluate: () => unknown }).evaluate()).toBe('snap');
    await expect(h.productSecret(KEY)).resolves.toEqual({ product: 'kiorly', secret: SECRET });
    await expect(h.productSecret('ff_synthetic_unknown')).resolves.toBeNull();
    expect(owner.productSecret).toHaveBeenNthCalledWith(1, KEY);
    expect(owner.productSecret).toHaveBeenNthCalledWith(2, 'ff_synthetic_unknown');
    expect(snap.productSecret).not.toHaveBeenCalled();
  });

  it('REMOTE without an injected lookup builds the real RemoteProductKeyOwnerPort; no PrismaService is injected', () => {
    const p = provider(MarketplaceFlagsModule.forRoot({ env: REMOTE_ENV }));
    expect(p.inject).toEqual([SnapshotFlagsService]);
    expect(p.inject).not.toContain(PrismaService);
  });

  it.each<[string, Record<string, string | undefined>, RegExp]>([
    ['typo value', { SEPARATION_PORT_PRODUCT_KEY_OWNER_REMOTE: 'yes' }, /must be true or false/],
    ['missing shared peer url', { SEPARATION_PORT_PRODUCT_KEY_OWNER_REMOTE: 'true' }, /SEPARATION_PEER_SHARED_URL/],
    ['missing or short pair secret', { SEPARATION_PORT_PRODUCT_KEY_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://shared.invalid', SEPARATION_PORT_SECRET: 'short' }, /SEPARATION_PORT_SECRET/],
  ])('REMOTE config fails closed at module build: %s', (_label, env, error) => {
    expect(() => MarketplaceFlagsModule.forRoot({ env })).toThrow(error);
  });

  it('owner outage/malformed answer is a typed 503 Http failure, never null; a malformed key id answers null like a findUnique miss', async () => {
    for (const [status, code] of [[503, productKeyOwnerPort.PRODUCT_KEY_OWNER_ERROR.UNAVAILABLE], [503, productKeyOwnerPort.PRODUCT_KEY_OWNER_ERROR.BAD_RESPONSE]] as const) {
      const owner = lookupOf(async () => { throw new productKeyOwnerPort.ProductKeyOwnerPortError(status, code, 'owner did not answer', { reason: 'PORT_TIMEOUT' }); });
      const h = provider(MarketplaceFlagsModule.forRoot({ env: REMOTE_ENV, ownerLookup: owner })).useFactory!(snapshot());
      let err: unknown;
      try { await h.productSecret(KEY); } catch (e) { err = e; }
      expect(err).toMatchObject({ status, code });
      expect((err as { getResponse: () => unknown }).getResponse()).toMatchObject({ code, reason: 'PORT_TIMEOUT' });
    }
    const malformedOwner = lookupOf(async () => { throw new productKeyOwnerPort.ProductKeyOwnerPortError(400, productKeyOwnerPort.PRODUCT_KEY_OWNER_ERROR.BAD_INPUT, 'keyId is malformed'); });
    const h = provider(MarketplaceFlagsModule.forRoot({ env: REMOTE_ENV, ownerLookup: malformedOwner })).useFactory!(snapshot());
    await expect(h.productSecret('bad key')).resolves.toBeNull();
    expect(malformedOwner.productSecret).toHaveBeenCalledWith('bad key');
  });

  it('ownerBackedFlagsService exposes the same narrow proxy: every other FlagsService member is the snapshot service own member', async () => {
    const snap = snapshot();
    const h = ownerBackedFlagsService(snap as never, lookupOf(async () => null));
    expect((h as unknown as { evaluate: () => unknown }).evaluate()).toBe('snap');
    expect((h as unknown as { isEnabled?: unknown }).isEnabled).toBe((snap as unknown as { isEnabled?: unknown }).isEnabled);
    expect(snap.productSecret).not.toHaveBeenCalled();
  });
});
