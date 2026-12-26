import { devSeedAllowed } from './seed-dev-guard';

describe('devSeedAllowed (W598 A-02)', () => {
  it('refuses declared production and unknown names, whatever else is set', () => {
    for (const v of ['prod', 'production', 'PROD', 'prd', 'live', 'pilot', 'whatever']) {
      expect(devSeedAllowed({ KIORLY_ENV: v, NODE_ENV: 'development', DATABASE_URL: 'postgresql://u:p@localhost:5432/x' })).toBe(false);
      expect(devSeedAllowed({ ENV_TAG: v })).toBe(false);
    }
    expect(devSeedAllowed({ KIORLY_ENV: 'staging', ENV_TAG: 'prod' })).toBe(false);
  });
  it('refuses an undeclared environment unless NODE_ENV is development or test or the database is loopback', () => {
    expect(devSeedAllowed({})).toBe(false);
    expect(devSeedAllowed({ NODE_ENV: 'staging' })).toBe(false);
    expect(devSeedAllowed({ NODE_ENV: 'production' })).toBe(false);
    expect(devSeedAllowed({ DATABASE_URL: 'postgresql://u:p@db.internal.example:5432/x' })).toBe(false);
    expect(devSeedAllowed({ DATABASE_URL: 'not a url' })).toBe(false);
  });
  it('allows declared non-production, development, test and a loopback database', () => {
    for (const v of ['test', 'staging', 'dev', 'qa', 'sandbox']) expect(devSeedAllowed({ KIORLY_ENV: v, NODE_ENV: 'production' })).toBe(true);
    expect(devSeedAllowed({ NODE_ENV: 'development' })).toBe(true);
    expect(devSeedAllowed({ NODE_ENV: 'test' })).toBe(true);
    expect(devSeedAllowed({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/x' })).toBe(true);
  });
});
