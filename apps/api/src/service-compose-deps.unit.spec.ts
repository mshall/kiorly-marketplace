import 'reflect-metadata';
import { AppModule } from './app.module';
import * as platform from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule, registerReviewedSlotSet } from './service-bootstrap';
import type { ExclusionSlot } from './service-exclusions/service-exclusions-public';

/** composeServiceModule hands `deps` to createServiceModule as the third argument and the exclusion list as the fourth (what the generator relies on); with no `deps` the third stays undefined (the role's default dependency roots). */
jest.mock('@kiorly/platform/service-profile/service-profile-public', () => {
  const actual = jest.requireActual('@kiorly/platform/service-profile/service-profile-public');
  return { ...actual, createServiceModule: jest.fn(actual.createServiceModule) };
});

const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const create = platform.createServiceModule as unknown as jest.Mock;
const FIXTURE = { module: 'ReferenceCatalogueModule', reason: 'deps spec fixture (not a real exclusion)', servedBy: 'platform' as const };

describe('composeServiceModule argument pass-through', () => {
  beforeAll(() => { platform.useAppModule(AppModule); });
  beforeEach(() => create.mockClear());

  it('no deps option: third argument undefined, fourth the (empty) exclusion list', () => {
    composeServiceModule('marketplace', env);
    const [role, , deps, exclusions] = create.mock.calls[0];
    expect([role, deps, exclusions]).toEqual(['marketplace', undefined, []]);
  });

  it('deps option: passed unchanged as the third argument', () => {
    composeServiceModule('marketplace', env, { deps: ['SomeDependencyRoot', 'Other'] });
    expect(create.mock.calls[0][2]).toEqual(['SomeDependencyRoot', 'Other']);
  });

  it('the exclusion list is the fourth argument, never the third, and the declared view feeds it', () => {
    const slots = [{ name: 'f', slot: ((e) => (e.SERVICE_EXCLUSIONS_DECLARED === 'true' ? [FIXTURE] : [])) as ExclusionSlot }];
    registerReviewedSlotSet('deps-fixture', slots); // F-RT: a fixture set is composed only through a registered id
    composeServiceModule('marketplace', env, { slotSet: 'deps-fixture', deps: ['D'] });
    expect(create.mock.calls[0][2]).toEqual(['D']);
    expect(create.mock.calls[0][3]).toEqual([]);
    create.mockClear();
    composeServiceModule('marketplace', env, { slotSet: 'deps-fixture', declared: true });
    expect(create.mock.calls[0][2]).toBeUndefined();
    expect(create.mock.calls[0][3]).toEqual([FIXTURE]);
  });
});
