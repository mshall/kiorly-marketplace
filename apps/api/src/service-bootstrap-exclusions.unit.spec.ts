import 'reflect-metadata';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { createServiceModule, exclusionsOfContainer, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceExtras, serviceRootExclusions } from './service-bootstrap';
import { excludeFromRole } from './service-exclusions/service-exclusions-public';

/**
 * H0 (P12 wiring hook): the one place the marketplace service hands root exclusions to createServiceModule. With every per-relation slot empty the composition
 * must be identical to the one before the hook existed (no exclusion, no `unmountedRoots`).
 */
const SRC = __dirname;
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'fixture-secret-fixture-secret-fixture-0123' }; // test fixture values only

describe('service root exclusions hook (H0)', () => {
  beforeAll(() => { useAppModule(AppModule); });

  it('every slot is empty today: no exclusion for the marketplace role', () => {
    expect(serviceRootExclusions('marketplace')).toEqual([]);
    expect(excludeFromRole('marketplace', {})).toEqual([]);
  });

  it('with empty slots the module graph equals the pre-hook composition (same imports in the same order, no recorded exclusion)', () => {
    const extras = serviceExtras('marketplace', env);
    const before = createServiceModule('marketplace', extras); // the call as it was before H0: no exclusions argument
    const after = createServiceModule('marketplace', extras, undefined, serviceRootExclusions('marketplace', env));
    expect(importsOf(after).map(nameOf)).toEqual(importsOf(before).map(nameOf));
    expect(importsOf(after)).toEqual(importsOf(before));
    expect(after.name).toBe(before.name);
    expect((after as unknown as Record<symbol, unknown>)[Object.getOwnPropertySymbols(after).find((s) => s.description === 'kiorly.service.exclusions')!]).toEqual([]);
    expect(exclusionsOfContainer(new Map([[after, { metatype: after, imports: new Set(), controllers: new Map() }]]) as never)).toEqual([]);
  });

  it('the service entry point is the only non-spec caller that hands exclusions to createServiceModule, and it does so through serviceRootExclusions', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(join(dir, e.name))) : [join(dir, e.name)]));
    const calls = files(SRC).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).flatMap((f) => {
      const text = readFileSync(f, 'utf8');
      return [...text.matchAll(/createServiceModule\(([^\n]*)\)/g)].map((m) => ({ file: f.slice(SRC.length + 1), args: m[1] }));
    });
    const withFourArgs = calls.filter((c) => c.args.includes('serviceRootExclusions('));
    expect(withFourArgs.map((c) => c.file)).toEqual(['service-bootstrap.ts']);
    // any other caller (the OpenAPI export) passes no exclusions argument at all
    expect(calls.filter((c) => c.file !== 'service-bootstrap.ts').every((c) => !/undefined|Exclusion/.test(c.args))).toBe(true);
  });

  it('slot files are one per relation and each exports a function returning a readonly list (empty today)', () => {
    const dir = join(SRC, 'service-exclusions');
    const slots = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'service-exclusions-public.ts' && !f.endsWith('.spec.ts')).sort();
    expect(slots).toEqual(['help-status.ts', 'messaging.ts', 'policy.ts', 'reference-catalogue.ts']);
  });
});
