import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FLAG_CATALOGUE } from '@kiorly/platform/control-plane/flag-catalogue';
import { effectiveGateIds, GATE_CATALOGUE, GATE_IDS, gateById } from '@kiorly/platform/control-plane/gate-catalogue';

/** Launch-gate rule (founder, 18 Dec 2026): every launch-locked flag has a defined gate; every gate has an id, name, description and approver. Fails for any future flag that breaks it. */
describe('launch-gate registry', () => {
  const locked = FLAG_CATALOGUE.filter((f) => f.launchLocked && !f.key.includes('<'));
  it('every launch-locked flag names at least one gate id', () => {
    expect(locked.filter((f) => !effectiveGateIds(f.key, f.gateIds).length).map((f) => f.key)).toEqual([]);
  });
  it('every gate id used by a flag is defined in the registry', () => {
    const unknown = locked.flatMap((f) => effectiveGateIds(f.key, f.gateIds).filter((g) => !gateById(g)).map((g) => `${f.key}:${g}`));
    expect(unknown).toEqual([]);
  });
  it('every gate has id, names, descriptions, purpose and approver text in both languages, and unlocks at least one flag', () => {
    const used = new Set(locked.flatMap((f) => effectiveGateIds(f.key, f.gateIds)));
    for (const g of GATE_CATALOGUE) {
      for (const k of ['id', 'nameEn', 'nameAr', 'descriptionEn', 'descriptionAr', 'whyEn', 'whyAr', 'requirementEn', 'requirementAr'] as const) expect((g[k] ?? '').trim().length).toBeGreaterThan(2);
      expect(used.has(g.id)).toBe(true);
    }
    expect(new Set(GATE_IDS).size).toBe(GATE_IDS.length);
  });
  it('the seeding migration contains every gate id of the registry', () => {
    const dir = join(__dirname, '../../prisma/migrations');
    const sql = readdirSync(dir).filter((d) => /launch_gate/.test(d)).map((d) => readFileSync(join(dir, d, 'migration.sql'), 'utf8')).join('\n');
    expect(GATE_IDS.filter((id) => !sql.includes(`'${id}'`))).toEqual([]);
  });
});
