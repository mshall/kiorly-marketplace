import { PortRegistry, PATIENT_MARKET_SIGNAL_VAR } from '@kiorly/platform/service-ports/service-ports-public';
import { SharedPortHandlers } from '@kiorly/platform/service-ports/shared-port-handlers';

/** W577: the Marketplace states the owner patient market through the SHARED handler of @kiorly/platform (the W573 wrapper is gone). Guards the pin: an older platform answers without `market`. */
const answer = async (profile: unknown) => {
  const registry = new PortRegistry();
  new SharedPortHandlers(registry, { profileBySub: async () => profile } as never, {} as never, {} as never, {} as never).onModuleInit();
  return registry.get('patient-identity', 'resolveSubject')({ sub: 's1' }, {} as never);
};
// `preferredLocale` is the real PatientProfile column read by SharedPortHandlers since platform 0.47.0 (both pin branches fixed the old non-existent `locale` fixture field); union on 0.50.0.
const row = (market: unknown) => ({ sub: 's1', preferredLocale: 'ar', phone: '+20100', nameEn: 'A B', market });

describe('patient-identity.resolveSubject market from the shared handler (W577)', () => {
  afterEach(() => { delete process.env[PATIENT_MARKET_SIGNAL_VAR]; });
  it('new patient and existing patient: the owner profile market is stated', async () => {
    expect(await answer(row('AE'))).toEqual({ exists: true, sub: 's1', locale: 'ar', profileComplete: true, market: 'AE' });
  });
  it('unknown subject and unusable market fail closed (no market); the rollback switch states nothing', async () => {
    expect(await answer(null)).toEqual({ exists: false });
    expect(await answer(row('EGY'))).toEqual({ exists: true, sub: 's1', locale: 'ar', profileComplete: true });
    process.env[PATIENT_MARKET_SIGNAL_VAR] = 'false';
    expect(await answer(row('AE'))).toEqual({ exists: true, sub: 's1', locale: 'ar', profileComplete: true });
  });
});
