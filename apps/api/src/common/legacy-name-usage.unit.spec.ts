import { legacyNameUsageMiddleware, legacyUseReset, legacyUseSnapshot, noteLegacyHeaders } from './legacy-name-usage';

describe('legacy name use meter', () => {
  beforeEach(() => { legacyUseReset(); delete process.env.KIORLY_LEGACY_USE_LOG; });

  it('is a no-op when the flag is off, and always calls next', () => {
    const next = jest.fn();
    legacyNameUsageMiddleware({ headers: { 'x-kiorex-market': 'EG' } }, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(legacyUseSnapshot()).toEqual({});
  });
  it('counts only legacy header names when on, case-insensitively, and never keeps a value', () => {
    process.env.KIORLY_LEGACY_USE_LOG = '1';
    const next = jest.fn();
    legacyNameUsageMiddleware({ headers: { 'X-Kiorex-Market': 'EG', 'x-kiorex-signature': 'secret-value', 'x-kiorly-market': 'EG', accept: '*/*' } }, {}, next);
    legacyNameUsageMiddleware({ headers: { 'x-kiorex-market': 'EG' } }, {}, next);
    expect(legacyUseSnapshot()).toEqual({ 'x-kiorex-market': 2, 'x-kiorex-signature': 1 });
    expect(JSON.stringify(legacyUseSnapshot())).not.toContain('secret-value');
    expect(next).toHaveBeenCalledTimes(2);
  });
  it('tolerates missing headers', () => {
    expect(noteLegacyHeaders(undefined)).toEqual([]);
  });
});
