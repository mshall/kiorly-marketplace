import { describe, expect, it } from '@jest/globals';
import {
  breakGlassConstraints,
  computeMigrationMappingsDigest,
  enrichMigrationAccount,
  founderApprovalRefFromDigest,
  legacyBroadRetirementPlan,
  MAX_MIGRATION_APPLY_MAPPINGS,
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

describe('validateMigrationApplyRequest (founder-gated)', () => {
  const sample = {
    passportSub: 'user_1',
    fromRoles: ['super_admin', 'ops_admin'],
    toRoles: ['platform_owner', 'ops_admin'],
  };

  it('refuses without founderApprovalRef or mappings', () => {
    expect(validateMigrationApplyRequest({}).ok).toBe(false);
    expect(validateMigrationApplyRequest({ founderApprovalRef: 'FOUNDER-DEADBEEFDEADBEEF', mappings: [] }).ok).toBe(false);
  });

  it('accepts digest-bound FOUNDER-<first16> matching canonical mappings', () => {
    const digest = computeMigrationMappingsDigest([sample]);
    const r = validateMigrationApplyRequest({
      founderApprovalRef: founderApprovalRefFromDigest(digest),
      mappings: [sample],
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.mappingsDigest).toBe(digest);
  });

  it('accepts opaque founderApprovalRef when mappingsDigest matches', () => {
    const digest = computeMigrationMappingsDigest([sample]);
    const r = validateMigrationApplyRequest({
      founderApprovalRef: 'FOUNDER-TICKET-2026-12-13',
      mappingsDigest: digest,
      mappings: [sample],
    });
    expect(r.ok).toBe(true);
  });

  it('rejects mismatched / modified mappings (digest binding)', () => {
    const digest = computeMigrationMappingsDigest([sample]);
    expect(validateMigrationApplyRequest({
      founderApprovalRef: 'FOUNDER-DEADBEEFDEADBEEF',
      mappings: [sample],
    })).toMatchObject({ ok: false, code: 'APPROVAL_DIGEST_MISMATCH' });
    expect(validateMigrationApplyRequest({
      founderApprovalRef: founderApprovalRefFromDigest(digest),
      mappings: [{ passportSub: 'user_1', fromRoles: ['super_admin'], toRoles: ['platform_owner'] }],
    })).toMatchObject({ ok: false, code: 'APPROVAL_DIGEST_MISMATCH' });
  });

  it('refuses privilege expansion and oversized batches (cap parity with Passport)', () => {
    expect(validateMigrationApplyRequest({
      founderApprovalRef: 'FOUNDER-DEADBEEFDEADBEEF',
      mappings: [{ passportSub: 'u1', fromRoles: ['ops_admin'], toRoles: ['ops_admin', 'marketplace_super_admin'] }],
    })).toMatchObject({ ok: false, code: 'PRIVILEGE_EXPANSION' });
    const huge = Array.from({ length: MAX_MIGRATION_APPLY_MAPPINGS + 1 }, (_, i) => ({
      passportSub: `u${i}`,
      fromRoles: ['super_admin'],
      toRoles: ['platform_owner'],
    }));
    expect(validateMigrationApplyRequest({
      founderApprovalRef: 'FOUNDER-DEADBEEFDEADBEEF',
      mappings: huge,
    })).toMatchObject({ ok: false, code: 'MAPPINGS_TOO_LARGE' });
  });
});
