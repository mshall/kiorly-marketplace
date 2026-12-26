import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Guard rails of the backfill tool (Docs/DATA_SEPARATION_PLAN.md section 6). Nothing here connects to a database: every case is refused or printed before a connection is opened. */
const API = resolve(__dirname, '..', '..', '..');
const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync('node', ['scripts/data-split-backfill.mjs', ...args], { cwd: API, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env } });

describe('data-split backfill tool', () => {
  it('plan lists the groups with the Pay ledger LAST and every table of the map once', () => {
    const r = run(['plan']);
    expect(r.status).toBe(0);
    const lines = r.stdout.split('\n').filter((l) => /->/.test(l));
    expect(lines.map((l) => l.split(/\s+/)[0])).toEqual(['marketplace', 'provider', 'platform', 'kernel', 'pay-ledger']);
    expect(lines[4]).toMatch(/LAST, TEST only, single writer/);
    const n = (l: string) => Number(l.match(/(\d+) tables/)![1]);
    // Derived from the placement map (not hard-coded) so a new model never needs a spec edit; PLATFORM also carries the 11 raw-SQL EMPI tables.
    const { counts } = JSON.parse(readFileSync(resolve(API, 'boundaries', 'table-database-map.json'), 'utf8')) as { counts: { MARKETPLACE: number; PROVIDER: number; PLATFORM: number } };
    expect(n(lines[0]) + n(lines[1]) + n(lines[2]) + n(lines[4])).toBe(counts.MARKETPLACE + counts.PROVIDER + counts.PLATFORM + 11);
  });

  it('refuses a target that is the source (the default single-database setup)', () => {
    const r = run(['run', '--group', 'provider'], { DATABASE_URL_SOURCE: 'postgresql://u:p@h:5432/one', DATABASE_URL_PROVIDER: 'postgresql://u:p@h:5432/one' });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/is the source database/);
  });

  it('the Pay ledger group needs the explicit TEST-only flag and is refused in production-class environments', () => {
    const base = { DATABASE_URL_SOURCE: 'postgresql://u:p@h:5432/one', DATABASE_URL_PLATFORM: 'postgresql://u:p@h:5432/plat' };
    expect(run(['run', '--group', 'pay-ledger'], base).stderr).toMatch(/--ledger-approved-test-only/);
    expect(run(['run', '--group', 'pay-ledger', '--ledger-approved-test-only'], { ...base, SECRET_ENVIRONMENT: 'prod' }).stderr).toMatch(/production-class/);
    expect(run(['run', '--group', 'all'], base).stderr).toMatch(/--ledger-approved-test-only/);
  });

  it('rollback --apply is refused in a production-class environment for every group (W598 A-01)', () => {
    const base = { DATABASE_URL_SOURCE: 'postgresql://u:p@h:5432/one', DATABASE_URL_PROVIDER: 'postgresql://u:p@h:5432/prov' };
    const envs: Record<string, string>[] = [
      { SECRET_ENVIRONMENT: 'prod' }, { SECRET_ENVIRONMENT: 'pilot' }, { NODE_ENV: 'production' },
      { SECRET_ENVIRONMENT: 'PROD' }, { SECRET_ENVIRONMENT: 'Prod' }, { SECRET_ENVIRONMENT: 'live' }, { SECRET_ENVIRONMENT: 'Live' },
      { SECRET_ENVIRONMENT: ' production ' }, { SECRET_ENVIRONMENT: 'prd' }, { NODE_ENV: 'Production' }, { NODE_ENV: ' PRODUCTION ' }, { NODE_ENV: 'live' },
    ];
    for (const env of envs) {
      const r = run(['rollback', '--group', 'provider', '--apply'], { ...base, ...env });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/rollback --apply is refused in a production-class environment/);
    }
  });

  it('a non-production SECRET_ENVIRONMENT is not stopped by the production guard (positive control)', () => {
    const base = { DATABASE_URL_SOURCE: 'postgresql://u:p@h:5432/one', DATABASE_URL_PROVIDER: 'postgresql://u:p@h:5432/prov' };
    // It may fail later (no database is reachable here), but never with the production refusal.
    const r = run(['rollback', '--group', 'provider'], { ...base, SECRET_ENVIRONMENT: 'test' });
    expect(r.stderr).not.toMatch(/production-class/);
  });

  it('the Pay ledger refusal also covers case and alias variants', () => {
    const base = { DATABASE_URL_SOURCE: 'postgresql://u:p@h:5432/one', DATABASE_URL_PLATFORM: 'postgresql://u:p@h:5432/plat' };
    for (const v of ['PROD', 'Live', 'production', 'prd', 'Pilot']) {
      expect(run(['run', '--group', 'pay-ledger', '--ledger-approved-test-only'], { ...base, SECRET_ENVIRONMENT: v }).stderr).toMatch(/production-class/);
    }
  });

  it('the synthetic seed refuses a non-local host and a production-class environment', () => {
    const seed = (env: Record<string, string>) => spawnSync('node', ['scripts/data-split-rehearsal-seed.mjs'], { cwd: API, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env } });
    expect(seed({ DATABASE_URL_SOURCE: 'postgresql://u:p@db.internal.example:5432/x' }).stderr).toMatch(/refusing to seed/);
    expect(seed({ DATABASE_URL_SOURCE: 'postgresql://u:p@127.0.0.1:5432/x', SECRET_ENVIRONMENT: 'pilot' }).stderr).toMatch(/production-class/);
  });
});
