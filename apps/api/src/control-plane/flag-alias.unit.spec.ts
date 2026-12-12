import { FLAG_ALIASES, FLAG_CATALOGUE, canonicalFlagKey } from './flag-catalogue';

describe('Kiorly flag aliases (name map N10)', () => {
  it('every alias points at a catalogue key and never shadows one', () => {
    const keys = new Set(FLAG_CATALOGUE.map((f) => f.key));
    for (const [alias, stored] of Object.entries(FLAG_ALIASES)) {
      expect(keys.has(stored)).toBe(true);
      expect(keys.has(alias)).toBe(false);
      expect(alias.startsWith('kiorly.')).toBe(true);
    }
  });
  it('resolves an alias to the stored key and leaves any other key alone', () => {
    expect(canonicalFlagKey('kiorly.continuity')).toBe('kiorex.continuity');
    expect(canonicalFlagKey('kiorly.workflow_automation')).toBe('kiorex.workflow_automation');
    expect(canonicalFlagKey('kiorex.continuity')).toBe('kiorex.continuity');
    expect(canonicalFlagKey('kiorex.marketplace')).toBe('kiorex.marketplace');
  });
});
