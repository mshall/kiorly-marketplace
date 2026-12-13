import { describe, expect, it } from '@jest/globals';
import {
  breakGlassConstraints,
  computeMigrationMappingsDigest,
  enrichMigrationAccount,
  legacyBroadRetirementPlan,
  MAX_MIGRATION_APPLY_MAPPINGS,
  MIGRATION_APPROVAL_ID_PATTERN,
  proposeControlCenterRoles,
  previewWorkspaceAccess,
  validateMigrationApplyRequest,
} from './control-center-migration';

describe('Control Center migration mapping (dry-run)', () => {
  it('maps legacy super_admin to platform_owner without inventing product supers', () => {
    const r = proposeControlCenterRoles(['super_admin', 'ops_admin']);
    expect(r.proposed).toContain('platform_owner');
    expect(r.proposed).toContain('ops_admin');
    expect(r.proposed).not.toContain('super_admin');
    expect(r.proposed).not.toContain('marketplace_super_admin');
    expect(r.removed).toEqual(['super_admin']);
    expect(r.added).toEqual(['platform_owner']);
    expect(r.privilegeExpansion).toBe(false);
    expect(r.notes.some((n) => n.includes('platform_owner'))).toBe(true);
  });

  it('leaves Business department roles alone', () => {
    const r = proposeControlCenterRoles(['kiorly_ops', 'kiorly_finance']);
    expect(r.proposed.sort()).toEqual(['kiorly_finance', 'kiorly_ops']);
    expect(r.notes.some((n) => n.includes('business_super_admin'))).toBe(true);
    expect(r.privilegeExpansion).toBe(false);
  });

  it('documents legacy broad roles and never auto-promotes them to product supers', () => {
    const r = proposeControlCenterRoles(['ops_admin', 'finance']);
    expect(r.proposed.sort()).toEqual(['finance', 'ops_admin']);
    expect(r.notes.some((n) => n.includes('NX-CC-LEGACY-BROAD-WORKSPACE'))).toBe(true);
    expect(r.privilegeExpansion).toBe(false);
  });
});

describe('legacy broad retirement impact (dry-run)', () => {
  it('shows ops_admin loses Business/Global when exception is killed', () => {
    const p = previewWorkspaceAccess(['ops_admin']);
    expect(p.withLegacyBroad.sort()).toEqual(['business', 'global', 'marketplace']);
    expect(p.withoutLegacyBroad).toEqual(['marketplace']);
    expect(p.workspacesLostOnRetirement.sort()).toEqual(['business', 'global']);
  });

  it('keeps marketplace_super_admin scoped without expansion', () => {
    const p = previewWorkspaceAccess(['marketplace_super_admin']);
    expect(p.withLegacyBroad).toEqual(['marketplace']);
    expect(p.withoutLegacyBroad).toEqual(['marketplace']);
    expect(p.workspacesLostOnRetirement).toEqual([]);
  });

  it('exposes retirement plan metadata', () => {
    const plan = legacyBroadRetirementPlan({ CONTROL_CENTER_LEGACY_BROAD_WORKSPACE: 'true' });
    expect(plan.exceptionId).toBe('NX-CC-LEGACY-BROAD-WORKSPACE');
    expect(plan.currentlyEnabled).toBe(true);
    expect(plan.killEnv).toContain('false');
    expect(legacyBroadRetirementPlan({ CONTROL_CENTER_LEGACY_BROAD_WORKSPACE: 'false' }).currentlyEnabled).toBe(false);
  });
});

describe('break-glass constraints', () => {
  it('requires step-up and forbids daily-ops shortcut / residency bypass', () => {
    const c = breakGlassConstraints();
    expect(c.requiresStepUp).toBe(true);
    expect(c.dailyOpsShortcut).toBe(false);
    expect(c.exceptionalAccess.maxDurationHours).toBe(8);
    expect(c.exceptionalAccess.cannotBypass).toContain('data_residency');
    expect(c.exceptionalAccess.cannotBypass).toContain('tenant_isolation');
  });
});

describe('enrichMigrationAccount', () => {
  it('combines mapping + workspace preview without privilege expansion', () => {
    const owner = enrichMigrationAccount(['super_admin', 'ops_admin']);
    expect(owner.mapping.proposed).toContain('platform_owner');
    // break-glass keeps all workspaces even with legacy OFF
    expect(owner.workspaceAccess.workspacesLostOnRetirement).toEqual([]);
    expect(owner.mapping.privilegeExpansion).toBe(false);

    const ops = enrichMigrationAccount(['ops_admin']);
    expect(ops.workspaceAccess.workspacesLostOnRetirement.sort()).toEqual(['business', 'global']);
  });
});

describe('validateMigrationApplyRequest (CC-SUP-001 trusted approval parity)', () => {
  const sample = {
    passportSub: 'user_1',
    fromRoles: ['super_admin', 'ops_admin'],
    toRoles: ['platform_owner', 'ops_admin'],
  };
  const approvalId = 'MAPR-01JF0000000000000000000000';
  const digest = computeMigrationMappingsDigest([sample]);

  it('refuses a digest-only FOUNDER-<digest> ref: a digest is not an approval', () => {
    expect(validateMigrationApplyRequest({}).ok).toBe(false);
    expect(validateMigrationApplyRequest({ founderApprovalRef: `FOUNDER-${digest.slice(0, 16)}`, mappings: [sample] }))
      .toMatchObject({ ok: false, code: 'TRUSTED_APPROVAL_REQUIRED' });
    expect(validateMigrationApplyRequest({ founderApprovalRef: 'FOUNDER-TICKET-2026-12-13', mappingsDigest: digest, mappings: [sample] }))
      .toMatchObject({ ok: false, code: 'TRUSTED_APPROVAL_REQUIRED' });
  });

  it('refuses caller-made approval ids and short digests', () => {
    expect(MIGRATION_APPROVAL_ID_PATTERN.test(approvalId)).toBe(true);
    expect(validateMigrationApplyRequest({ approvalId: `FOUNDER-${digest}`, mappingsDigest: digest, mappings: [sample] }))
      .toMatchObject({ ok: false, code: 'APPROVAL_UNKNOWN' });
    expect(validateMigrationApplyRequest({ approvalId, mappingsDigest: digest.slice(0, 16), mappings: [sample] }))
      .toMatchObject({ ok: false, code: 'MAPPINGS_DIGEST_REQUIRED' });
  });

  it('accepts a Passport approval id + full digest matching the canonical mappings', () => {
    const r = validateMigrationApplyRequest({ approvalId, mappingsDigest: digest, mappings: [sample] });
    expect(r).toMatchObject({ ok: true, approvalId, mappingsDigest: digest });
  });

  it('rejects modified mappings (digest binding)', () => {
    expect(validateMigrationApplyRequest({
      approvalId, mappingsDigest: digest,
      mappings: [{ passportSub: 'user_1', fromRoles: ['super_admin'], toRoles: ['platform_owner'] }],
    })).toMatchObject({ ok: false, code: 'APPROVAL_DIGEST_MISMATCH' });
  });

  it('refuses privilege expansion, duplicate / no-op rows and oversized batches (parity with Passport)', () => {
    expect(validateMigrationApplyRequest({
      approvalId, mappingsDigest: digest,
      mappings: [{ passportSub: 'u1', fromRoles: ['ops_admin'], toRoles: ['ops_admin', 'marketplace_super_admin'] }],
    })).toMatchObject({ ok: false, code: 'PRIVILEGE_EXPANSION' });
    expect(validateMigrationApplyRequest({ approvalId, mappingsDigest: digest, mappings: [sample, sample] }))
      .toMatchObject({ ok: false, code: 'MAPPING_DUPLICATE' });
    expect(validateMigrationApplyRequest({ approvalId, mappingsDigest: digest, mappings: [{ passportSub: 'u1', fromRoles: ['ops_admin'], toRoles: ['ops_admin'] }] }))
      .toMatchObject({ ok: false, code: 'MAPPING_NO_CHANGE' });
    const huge = Array.from({ length: MAX_MIGRATION_APPLY_MAPPINGS + 1 }, (_, i) => ({
      passportSub: `u${i}`,
      fromRoles: ['super_admin'],
      toRoles: ['platform_owner'],
    }));
    expect(validateMigrationApplyRequest({ approvalId, mappingsDigest: digest, mappings: huge }))
      .toMatchObject({ ok: false, code: 'MAPPINGS_TOO_LARGE' });
  });

  it('digest parity with Passport canonicalisation (shared vector; role and row order do not matter)', () => {
    expect(digest).toBe('6837955b14e1f11ddd3ce40ef2ab91bad63903309d8c18f793570d6b58fabfa3');
    const a = { passportSub: 'b', fromRoles: ['ops_admin', 'super_admin'], toRoles: ['platform_owner', 'ops_admin'] };
    const b = { passportSub: 'a', fromRoles: ['super_admin'], toRoles: ['platform_owner'] };
    expect(computeMigrationMappingsDigest([a, b])).toBe(computeMigrationMappingsDigest([b, { ...a, fromRoles: ['super_admin', 'ops_admin'] }]));
  });
});
