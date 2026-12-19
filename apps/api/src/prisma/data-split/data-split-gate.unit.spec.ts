import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Three-database split gate (Docs/DATA_SEPARATION_PLAN.md). The tooling is a plain node script (no database, no build);
 * this spec runs it inside the unit suite: every model has exactly one database, no relation crosses a database,
 * generated files are fresh, and the gate itself catches a cross-database relation (fixture).
 */
const API = resolve(__dirname, '..', '..', '..');
const run = (...args: string[]) => execFileSync('node', ['scripts/data-split.mjs', ...args], { cwd: API, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const json = (rel: string) => JSON.parse(readFileSync(resolve(API, rel), 'utf8'));

describe('data split (MARKETPLACE / PROVIDER / PLATFORM databases)', () => {
  it('check passes: every model placed, no cross-database relation, map fresh', () => {
    expect(run('check')).toMatch(/data-split: OK/);
  });

  it('table-database-map places every schema model exactly once and the counts add up', () => {
    const map = json('boundaries/table-database-map.json');
    const schema = readFileSync(resolve(API, 'prisma/schema.prisma'), 'utf8');
    const names = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);
    expect(Object.keys(map.models).sort()).toEqual([...names].sort());
    for (const n of names) expect(['MARKETPLACE', 'PROVIDER', 'PLATFORM', 'ALL']).toContain(map.models[n].db);
    const c = map.counts;
    expect(c.MARKETPLACE + c.PROVIDER + c.PLATFORM + c.REPLICATED).toBe(names.length);
  });

  it('Pay ledger tables are all owned by PLATFORM (single writer)', () => {
    const map = json('boundaries/table-database-map.json');
    for (const n of map.payLedger.models) expect(map.models[n].db).toBe('PLATFORM');
  });

  it('the gate rejects a cross-database foreign key and accepts a same-database one', () => {
    const r = JSON.parse(run('selftest'));
    expect(r.sameDbHasKernel).toBe(true);
    expect(r.sameDbRelations).toBe(0);
    expect(r.threw).toMatch(/cross-database relation: A\.b -> B/);
    expect(r.crossRelations).toBe(2);
    expect(r.fkRelations).toBe(1);
  });
});
