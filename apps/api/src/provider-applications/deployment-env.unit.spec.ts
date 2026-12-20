import { isProductionLikeEnv } from './deployment-env';

describe('deployment env dual-read', () => {
  it('reads KIORLY_ENV', () => { expect(isProductionLikeEnv({ KIORLY_ENV: 'prod' })).toBe(true); expect(isProductionLikeEnv({ KIORLY_ENV: 'PILOT' })).toBe(true); expect(isProductionLikeEnv({ KIORLY_ENV: 'test' })).toBe(false); });
  it('still reads the legacy KIOREX_ENV (N-1 task definitions)', () => { expect(isProductionLikeEnv({ KIOREX_ENV: 'prod' })).toBe(true); expect(isProductionLikeEnv({ KIOREX_ENV: 'test' })).toBe(false); });
  it('is production-like when either names production (fail-safe)', () => expect(isProductionLikeEnv({ KIORLY_ENV: 'test', KIOREX_ENV: 'prod' })).toBe(true));
  it('is not production-like when neither is set', () => expect(isProductionLikeEnv({})).toBe(false));
});
