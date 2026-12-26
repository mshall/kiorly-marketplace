import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_GUARD } from '@nestjs/core';
import { ControlPlaneModule, SnapshotFlagsModule, FLAG_CATALOGUE } from '@kiorly/platform/control-plane/control-plane-public';
import { CATALOGUE_CODE_DEFAULTS } from '@kiorly/contracts';
import { AppModule } from './app.module';
import { createMarketplaceAppModule, hybridFlagsService, MARKETPLACE_FLAGS_PRODUCT, MarketplaceFlagsModule, marketplaceServiceRoots } from './marketplace-flags-root';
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
  };

  it('every key the Marketplace code reads is in the kiorly snapshot, except the audited exceptions (and those still exist in code)', () => {
    const outside = [...literals].filter((k) => !inSnapshot.has(k)).sort();
    expect(outside).toEqual(Object.keys(KNOWN_OUTSIDE).sort());
  });
  it('an exception that is launch-locked closes safely (strict), an ordinary one is the permissive risk: the list is exactly the 2 ordinary and 1 locked key', () => {
    const locked = Object.keys(KNOWN_OUTSIDE).filter((k) => byKey.get(k)?.launchLocked || byKey.get(k)?.class === 'LAUNCH_LOCKED');
    expect(locked).toEqual(['nurse.care_plans']);
  });
  it('the service entry point really uses createMarketplaceAppModule(AppModule) (reverting it must turn this red)', () => {
    expect(readFileSync(join(API_SRC, 'service-bootstrap.ts'), 'utf8')).toMatch(/useAppModule\(createMarketplaceAppModule\(AppModule\)\)/);
  });
});
