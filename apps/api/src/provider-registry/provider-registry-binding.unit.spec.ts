import { providerRegistryBinding } from './provider-registry.module';

describe('PROVIDER_REGISTRY binding (flags default OFF)', () => {
  const local = { tag: 'local' } as never;
  const remote = { call: jest.fn(async () => true) } as never;
  const on = { SEPARATION_PORT_SERVICE_HANDLE_PROVIDER_REMOTE: 'true' };
  it('stays the local service by default, with or without an OwnerPortRemote', () => {
    expect(providerRegistryBinding(local, undefined, {})).toBe(local);
    expect(providerRegistryBinding(local, remote, {})).toBe(local);
  });
  it('flag on but no remote client available: local (fail safe, never a half binding)', () => {
    expect(providerRegistryBinding(local, undefined, on)).toBe(local);
  });
  it('marketplace service with the provider handle port remote: the signed wrapper', () => {
    const b = providerRegistryBinding(local, remote, { ...on, KIORLY_SERVICE_ROLE: 'marketplace' });
    expect(b).not.toBe(local);
    expect(typeof b.assertEligible).toBe('function'); expect(typeof b.linkAccount).toBe('function');
  });
  it('the provider process keeps the local service even if the flag leaks into its env', () => {
    expect(providerRegistryBinding(local, remote, { ...on, KIORLY_SERVICE_ROLE: 'provider' })).toBe(local);
  });
});
