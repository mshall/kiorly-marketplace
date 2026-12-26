import { PortRegistry } from '@kiorly/platform/service-ports/service-ports-public';
import { PatientIdentityMarketHandler } from './patient-identity-market.handler';
import { PATIENT_MARKET_SIGNAL_VAR } from './patient-market-signal';

/** W573: the owner answer of patient-identity.resolveSubject carries the profile market (additive), so the provider can book a first-time patient in the right market. */
const setup = (profile: unknown, shared: (i: { sub: string }) => unknown) => {
  const registry = new PortRegistry();
  registry.register('patient-identity', 'resolveSubject', (async (i: { sub: string }) => shared(i)) as never);
  const prisma = { patientProfile: { findUnique: jest.fn(async () => profile) } };
  const h = new PatientIdentityMarketHandler(registry, prisma as never);
  h.onApplicationBootstrap();
  return { registry, prisma, call: (sub: string) => registry.get('patient-identity', 'resolveSubject')({ sub }, {} as never) };
};
const existing = (i: { sub: string }) => ({ exists: true, sub: i.sub, locale: 'ar', profileComplete: true });

describe('patient-identity.resolveSubject states the owner market (W573)', () => {
  afterEach(() => { delete process.env[PATIENT_MARKET_SIGNAL_VAR]; });

  it('adds market for an existing subject and keeps every other field', async () => {
    const t = setup({ market: 'AE' }, existing);
    expect(await t.call('s1')).toEqual({ exists: true, sub: 's1', locale: 'ar', profileComplete: true, market: 'AE' });
    expect(t.prisma.patientProfile.findUnique).toHaveBeenCalledWith({ where: { sub: 's1' }, select: { market: true } });
  });

  it('never states a market for an unknown subject, and never invents one (unusable value, no profile row)', async () => {
    const none = setup({ market: 'AE' }, () => ({ exists: false }));
    expect(await none.call('s2')).toEqual({ exists: false });
    expect(none.prisma.patientProfile.findUnique).not.toHaveBeenCalled();
    for (const row of [null, { market: null }, { market: 'EGY' }, { market: '' }]) expect(await setup(row, existing).call('s3')).toEqual({ exists: true, sub: 's3', locale: 'ar', profileComplete: true });
  });

  it('KIORLY_BOOKING_SEND_PATIENT_MARKET=false states nothing (the previous answer); a failing lookup never breaks the read', async () => {
    process.env[PATIENT_MARKET_SIGNAL_VAR] = 'false';
    expect(await setup({ market: 'AE' }, existing).call('s4')).toEqual({ exists: true, sub: 's4', locale: 'ar', profileComplete: true });
    delete process.env[PATIENT_MARKET_SIGNAL_VAR];
    const t = setup({ market: 'AE' }, existing);
    t.prisma.patientProfile.findUnique.mockRejectedValueOnce(new Error('db'));
    expect(await t.call('s5')).toEqual({ exists: true, sub: 's5', locale: 'ar', profileComplete: true });
  });

  it('wraps once (a second bootstrap does not stack) and is a no-op when the shared handler is not registered', async () => {
    const t = setup({ market: 'SA' }, existing);
    new PatientIdentityMarketHandler(t.registry, t.prisma as never).onApplicationBootstrap();
    await t.call('s6');
    expect(t.prisma.patientProfile.findUnique).toHaveBeenCalledTimes(1);
    expect(() => new PatientIdentityMarketHandler(new PortRegistry(), t.prisma as never).onApplicationBootstrap()).not.toThrow();
  });
});
