import 'reflect-metadata';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { AppModule } from './app.module';
import { useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule } from './service-bootstrap';
import { slotActive } from './service-exclusions/service-exclusions-public';

/**
 * H0c: every composition of the marketplace service outside src (test harness, integration specs, the dependency generator, the crash qualification) goes through composeServiceModule, so a filled slot
 * reaches them too (no false green on a service that is not the one served, no generated file that drifts). The slot file below is mocked with a fixture entry behind its flag, as a real slot will be.
 */
jest.mock('./service-exclusions/reference-catalogue', () => {
  const active = (e: Record<string, string | undefined>, flag: string): boolean => e.SERVICE_EXCLUSIONS_DECLARED === 'true' || (e[flag] ?? '').toLowerCase() === 'true'; // same rule as slotActive (not imported: the facade imports this mocked file)
  return { referenceCatalogueExclusions: (env: Record<string, string | undefined>) => (active(env, 'H0C_FIXTURE_FLAG') ? [{ module: 'ReferenceCatalogueModule', reason: 'H0c fixture (not a real exclusion)', servedBy: 'platform' }] : []) };
});

const API = join(__dirname, '..');
const CALLERS = ['test/harness.ts', 'test/service-roles.int.spec.ts', 'test/records-owner-reads-w469.int.spec.ts', 'test/analytics-event-recorder.int.spec.ts', 'test/service-ports.contract.int.spec.ts', 'scripts/gen-service-dependencies.ts', 'test-two-service/qualification/q-crash.int.spec.ts'];
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['node_modules', 'dist', 'openapi'].includes(e.name) ? [] : files(join(dir, e.name))) : [join(dir, e.name)]));
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only

describe('callers outside src compose through composeServiceModule (H0c)', () => {
  it('no file of apps/api (src, test, scripts, test-two-service) calls createServiceModule except service-bootstrap.ts and the unit specs that compare against the pre-hook call', () => {
    const calling = files(API).filter((f) => /\.(ts|mjs|js)$/.test(f) && /\bcreateServiceModule\(/.test(readFileSync(f, 'utf8'))).map((f) => relative(API, f)).filter((f) => !f.endsWith('.unit.spec.ts'));
    expect(calling).toEqual(['src/service-bootstrap.ts']);
  });

  it.each(CALLERS)('%s composes through composeServiceModule', (rel) => {
    const text = readFileSync(join(API, rel), 'utf8');
    expect(text).toMatch(/composeServiceModule\(/);
    expect(text).not.toMatch(/\bcreateServiceModule\(/);
  });

  it('the dependency generator measures the declared view (flags forced ON, as the export does), the served callers use the configured view', () => {
    expect(readFileSync(join(API, 'scripts/gen-service-dependencies.ts'), 'utf8')).toMatch(/declared: true/);
  });

  it('the default composition (what every caller gets) applies a filled slot when its flag is on, and nothing when it is off', () => {
    useAppModule(AppModule);
    expect(slotActive({}, 'H0C_FIXTURE_FLAG')).toBe(false);
    const off = importsOf(composeServiceModule('marketplace', env)).map(nameOf);
    const on = importsOf(composeServiceModule('marketplace', { ...env, H0C_FIXTURE_FLAG: 'true' })).map(nameOf);
    const declared = importsOf(composeServiceModule('marketplace', env, { declared: true })).map(nameOf);
    expect(off).toContain('ReferenceCatalogueModule');
    expect(on).not.toContain('ReferenceCatalogueModule');
    expect(declared).toEqual(on);
  });
});
