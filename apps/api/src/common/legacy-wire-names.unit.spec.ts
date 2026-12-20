import { dualRef, readEnvWithLegacy, LEGACY_ENV_NAMES, enumAliases, isEnum, kiorlyEnum, legacyEnum, partnerWireMode, readRef, wireEnum } from './legacy-wire-names';

describe('legacy wire names bridge', () => {
  it('maps legacy to Kiorly and back, and leaves other values alone', () => {
    for (const k of ['KIORLY', 'KIORLY_APP', 'KIORLY_BOOKING', 'KIORLY_ORDER', 'KIORLY_OPS', 'KIORLY_PROVIDER', 'KIORLY_TELEMEDICINE', 'KIORLY_VAULT', 'KIORLY_WHATSAPP', 'KIORLY_MARKETPLACE']) {
      const l = legacyEnum(k);
      expect(l).not.toBe(k);
      expect(kiorlyEnum(l)).toBe(k);
      expect(kiorlyEnum(k)).toBe(k);
      expect(enumAliases(l)).toEqual([k, l]);
      expect(enumAliases(k)).toEqual([k, l]);
    }
    expect(kiorlyEnum('CLINIC')).toBe('CLINIC');
    expect(enumAliases('CLINIC')).toEqual(['CLINIC']);
  });
  it('isEnum accepts either spelling and rejects other values', () => {
    expect(isEnum('KIORLY_OPS', 'KIORLY_OPS')).toBe(true);
    expect(isEnum(legacyEnum('KIORLY_OPS'), 'KIORLY_OPS')).toBe(true);
    expect(isEnum('PATIENT', 'KIORLY_OPS')).toBe(false);
    expect(isEnum(undefined, 'KIORLY_OPS')).toBe(false);
  });
  it('outbound spelling follows the partner switch (legacy by default) and refs are sent under both names', () => {
    expect(partnerWireMode(undefined)).toBe('legacy');
    expect(partnerWireMode('kiorly')).toBe('kiorly');
    expect(wireEnum('KIORLY_APP', 'legacy')).toBe(legacyEnum('KIORLY_APP'));
    expect(wireEnum('KIORLY_APP', 'kiorly')).toBe('KIORLY_APP');
    expect(wireEnum('KIORLY_APP', 'kiorly')).toBe(wireEnum(legacyEnum('KIORLY_APP'), 'kiorly'));
    const d = dualRef('PatientRef', 'r1');
    expect(Object.keys(d).sort()).toEqual(['kiorexPatientRef', 'kiorlyPatientRef']);
    expect(readRef(d, 'PatientRef')).toBe('r1');
    expect(readRef({ kiorexPatientRef: 'old' }, 'PatientRef')).toBe('old');
    expect(readRef({ kiorlyPatientRef: 'new', kiorexPatientRef: 'old' }, 'PatientRef')).toBe('new');
    expect(readRef(undefined, 'Ref')).toBeUndefined();
  });
  it('lowercase attribution sources map too', () => {
    expect(kiorlyEnum(legacyEnum('kiorly'))).toBe('kiorly');
    expect(legacyEnum('kiorly_whatsapp')).not.toBe('kiorly_whatsapp');
  });
  it('env vars: Kiorly name first, legacy name still read', () => {
    const [neu, old] = Object.entries(LEGACY_ENV_NAMES)[0]!;
    expect(readEnvWithLegacy({ [old]: 'o' }, neu)).toBe('o');
    expect(readEnvWithLegacy({ [old]: 'o', [neu]: 'n' }, neu)).toBe('n');
    expect(readEnvWithLegacy({}, neu)).toBeUndefined();
  });
});
