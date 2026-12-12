import { describe, expect, it } from '@jest/globals';
import { proposeControlCenterRoles } from './control-center-migration';

describe('Control Center migration mapping (dry-run)', () => {
  it('maps legacy super_admin to platform_owner without inventing product supers', () => {
    const r = proposeControlCenterRoles(['super_admin', 'ops_admin']);
    expect(r.proposed).toContain('platform_owner');
    expect(r.proposed).toContain('ops_admin');
    expect(r.proposed).not.toContain('super_admin');
    expect(r.proposed).not.toContain('marketplace_super_admin');
    expect(r.notes.some((n) => n.includes('platform_owner'))).toBe(true);
  });

  it('leaves Business department roles alone', () => {
    const r = proposeControlCenterRoles(['kiorly_ops', 'kiorly_finance']);
    expect(r.proposed.sort()).toEqual(['kiorly_finance', 'kiorly_ops']);
    expect(r.notes.some((n) => n.includes('business_super_admin'))).toBe(true);
  });
});
