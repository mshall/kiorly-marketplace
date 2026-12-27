import { devSeedAllowed } from '../prisma/seed-dev-guard';

// Lives under test/ (not src/) so the generated ownership registry, which counts every file under src, is unchanged. Pure: needs no database.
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
  it('refuses a mix of one known non-production name and one unknown name, in either order (kills every->some)', () => {
    expect(devSeedAllowed({ KIORLY_ENV: 'test', ENV_TAG: 'unknown' })).toBe(false);
    expect(devSeedAllowed({ KIORLY_ENV: 'unknown', ENV_TAG: 'test' })).toBe(false);
    expect(devSeedAllowed({ KIORLY_ENV: 'test', ENV_TAG: 'staging' })).toBe(true);
  });
  it('refuses case, whitespace and alias variants of production in either variable', () => {
    for (const v of [' Production ', 'PRD', 'Live', 'PROD']) {
      expect(devSeedAllowed({ KIORLY_ENV: v, NODE_ENV: 'development' })).toBe(false);
      expect(devSeedAllowed({ ENV_TAG: v, NODE_ENV: 'development' })).toBe(false);
    }
  });
  it('allows declared non-production, development, test and a loopback database', () => {
    for (const v of ['test', 'staging', 'dev', 'qa', 'sandbox']) expect(devSeedAllowed({ KIORLY_ENV: v, NODE_ENV: 'production' })).toBe(true);
    expect(devSeedAllowed({ NODE_ENV: 'development' })).toBe(true);
    expect(devSeedAllowed({ NODE_ENV: 'test' })).toBe(true);
    expect(devSeedAllowed({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/x' })).toBe(true);
  });
  it('allows an IPv6 loopback database host (bracketed ::1) and still refuses a non-loopback IPv6 host (kills ::1 removal and bracket-strip mutants)', () => {
    expect(devSeedAllowed({ DATABASE_URL: 'postgresql://u:p@[::1]:5432/x' })).toBe(true);
    expect(devSeedAllowed({ DATABASE_URL: 'postgresql://u:p@[2001:db8::1]:5432/x' })).toBe(false);
  });
  it('trims and lower-cases NODE_ENV, and treats a blank declared variable as undeclared (kills trim removal on NODE_ENV)', () => {
    expect(devSeedAllowed({ NODE_ENV: ' development ' })).toBe(true);
    expect(devSeedAllowed({ NODE_ENV: '\ttest\n' })).toBe(true);
    expect(devSeedAllowed({ NODE_ENV: ' Test ' })).toBe(true);
    expect(devSeedAllowed({ NODE_ENV: ' production ' })).toBe(false);
    expect(devSeedAllowed({ KIORLY_ENV: '   ', NODE_ENV: ' development ' })).toBe(true);
    expect(devSeedAllowed({ KIORLY_ENV: '   ' })).toBe(false);
  });
});
