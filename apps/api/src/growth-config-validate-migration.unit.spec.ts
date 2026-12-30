import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * C6: the validate migration for GrowthConfigVersion_approver_required_check must stay fail-closed and additive.
 * Static contract only (no database): the behavioural proof on Postgres 16 is recorded in the PR body and the claude mailbox note (synthetic rows, scratch container).
 */
const dir = path.resolve(__dirname, '../prisma/migrations/20271231430000_growth_config_version_validate_approver_check');
const sql = readFileSync(path.join(dir, 'migration.sql'), 'utf8');
const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

describe('GrowthConfigVersion approver check VALIDATE migration', () => {
  it('counts violators first and aborts with an error before validating', () => {
    const count = code.indexOf('count(*)');
    const raise = code.indexOf('RAISE EXCEPTION');
    const validate = code.indexOf('VALIDATE CONSTRAINT "GrowthConfigVersion_approver_required_check"');
    expect(count).toBeGreaterThan(-1);
    expect(raise).toBeGreaterThan(count);
    expect(validate).toBeGreaterThan(raise);
    expect(code).toContain('IF violators > 0 THEN');
  });
  it('only runs while the constraint is still NOT VALID (idempotent)', () => {
    expect(code).toMatch(/NOT convalidated/);
  });
  it('uses the exact check expression of the constraint when counting', () => {
    expect(code).toContain(`NOT ("status" NOT IN ('APPROVED','ACTIVE','SUPERSEDED','ROLLED_BACK') OR "approvedBy" IS NOT NULL OR "ticket" = 'PROPOSED_DEFAULT')`);
  });
  it('modifies no data and no other object', () => {
    expect(code).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|CREATE|GRANT)\b/i);
    expect(code.match(/ALTER TABLE/g)).toHaveLength(1);
  });
  it('has a unique prefix, sorts after the creating migration and its predecessor, and is the only one validating this constraint', () => {
    const names = readdirSync(path.resolve(dir, '..')).filter((n) => /^\d{14}_/.test(n)).sort();
    const own = path.basename(dir);
    // Later migrations may sort after this one; only the order against the creator and the predecessor at authoring time is fixed.
    const creator = '20261129120000_growth_admin_config';
    const predecessor = '20271231420000_p12_25_audit_state_rows';
    expect(names.filter((n) => n.slice(0, 14) === own.slice(0, 14))).toEqual([own]);
    expect(names).toEqual(expect.arrayContaining([creator, predecessor]));
    expect(names.indexOf(own)).toBeGreaterThan(names.indexOf(creator));
    expect(names.indexOf(own)).toBeGreaterThan(names.indexOf(predecessor));
    const validators = names.filter((n) => /VALIDATE CONSTRAINT "GrowthConfigVersion_approver_required_check"/.test(readFileSync(path.resolve(dir, '..', n, 'migration.sql'), 'utf8')));
    expect(validators).toEqual([path.basename(dir)]);
  });
});
