import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FLAG_CATALOGUE } from '@kiorly/platform/control-plane/flag-catalogue';
import { GATE_IDS } from '@kiorly/platform/control-plane/gate-catalogue';

/**
 * Q-440 section 6 gap G2 (ORDER/ANSWER `20261230T2310Z`): the control-plane database must carry the `FlagDefinition` row for the
 * `clinic.direct_site_api_v1` launch-locked flag, so the signed Clinic snapshot includes the key (launch-locked, gate unsatisfied) on
 * environments where the flag-definition sync is off. Belt migration only: definitions, never a FlagValue, gate evidence or audit row.
 *
 * Red-first: without the additive migration these assertions fail (no `FlagDefinition` insert names the key).
 */
const DIR = join(__dirname, '../../prisma/migrations');
const migDir = (name: string): string => join(DIR, name);
const sqlOf = (name: string): string => readFileSync(join(migDir(name), 'migration.sql'), 'utf8');
const migrationNames = (): string[] => readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`;

describe('Q-440 G2: the clinic.direct_site_api_v1 FlagDefinition is seeded by an additive migration', () => {
  const entry = FLAG_CATALOGUE.find((f) => f.key === 'clinic.direct_site_api_v1');
  it('the pinned BC catalogue (0.97.0) carries the key, launch-locked with gate W104-DSITE', () => {
    expect(entry).toBeDefined();
    expect(entry).toMatchObject({ key: 'clinic.direct_site_api_v1', product: 'kiorly-clinic', class: 'LAUNCH_LOCKED', launchLocked: true, gateIds: ['W104-DSITE'] });
    expect(entry!.scopes).toEqual(['GLOBAL', 'MARKET', 'ORG']);
    expect(GATE_IDS).toContain('W104-DSITE');
  });

  it('exactly one additive migration inserts the FlagDefinition row with the catalogue values, idempotently, and writes nothing else', () => {
    if (!entry) throw new Error('catalogue entry clinic.direct_site_api_v1 is missing from the pinned BC package');
    const key = 'clinic.direct_site_api_v1';
    const withInsert = migrationNames().filter((n) => { const s = sqlOf(n); return s.includes('INSERT INTO "FlagDefinition"') && s.includes(`('${key}'`); });
    expect(withInsert).toHaveLength(1);
    const name = withInsert[0]!;
    const sql = sqlOf(name);
    // Exact row derived from the pinned catalogue: key, product, class, scopes, dependsOn, launchLocked, moneyPath, description (= key), whenOff, gateHint, gateIds, edition.
    const e = entry!; const row = `(${[q(key), q(e.product), q(e.class), `ARRAY[${(e.scopes ?? []).map(q).join(', ')}]::text[]`, `ARRAY[${(e.dependsOn ?? []).map(q).join(', ')}]::text[]`, String(e.launchLocked), 'false', q(key), q(e.whenOff ?? ''), q(e.gateHint ?? ''), `ARRAY[${(e.gateIds ?? []).map(q).join(', ')}]::text[]`, 'NULL'].join(',')})`;
    expect(sql).toContain(row);
    expect(sql).toMatch(/ON CONFLICT \("key"\) DO NOTHING;/);
    // Definitions only: no value, gate evidence, audit, control-state write; additive only.
    expect(sql).not.toMatch(/INSERT INTO "(FlagValue|FlagGateEvidence|FlagAudit|ControlState|FlagChangeRequest)"/);
    expect(sql).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/i);
    // It must sort after the migration that seeds the W104-DSITE LaunchGate row.
    expect(name > '20271231500000_launch_gate_w104_dsite').toBe(true);
  });

  it('the W104-DSITE LaunchGate row is seeded by a launch_gate migration (unchanged by G2)', () => {
    const gates = migrationNames().filter((n) => /launch_gate/.test(n)).map(sqlOf).join('\n');
    expect(gates).toContain("('W104-DSITE'");
  });
});
