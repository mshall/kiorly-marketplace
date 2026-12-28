import 'reflect-metadata';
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

const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only

/** The structural half of H0c (no direct createServiceModule outside service-bootstrap.ts, per-caller options) is on the syntax tree: service-compose-guard.unit.spec.ts. */
describe('the default composition every caller gets (H0c)', () => {
  it('the default composition (what every caller gets) applies a filled slot when its flag is on, and nothing when it is off', () => {
    useAppModule(AppModule);
    expect(slotActive({}, 'H0C_FIXTURE_FLAG')).toBe(false);
    const off = importsOf(composeServiceModule('marketplace', env)).map(nameOf);
    const on = importsOf(composeServiceModule('marketplace', { ...env, H0C_FIXTURE_FLAG: 'true', SERVICE_EXCLUSIONS_QUALIFICATION_OWNER: 'true', SERVICE_EXCLUSIONS_HELP_STATUS_OWNER: 'true', SERVICE_EXCLUSIONS_POLICY_OWNER: 'true', SERVICE_EXCLUSIONS_PROVIDERS_ADMIN_OWNER: 'true', SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER: 'true', SERVICE_EXCLUSIONS_EMPI_OWNER: 'true' })).map(nameOf); // declared view forces every non-empty real slot on too: qualification, help-status, policy, reference-catalogue via fixture, providers, webhooks and empi, so `on` sets those flags
    const declared = importsOf(composeServiceModule('marketplace', env, { declared: true })).map(nameOf);
    expect(off).toContain('ReferenceCatalogueModule');
    expect(on).not.toContain('ReferenceCatalogueModule');
    expect(declared).toEqual(on);
  });
});
