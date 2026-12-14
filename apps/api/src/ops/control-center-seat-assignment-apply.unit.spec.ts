import { describe, expect, it } from '@jest/globals';
import { computeMigrationMappingsDigest, SEC04_MIGRATION_POLICY_VERSION } from './control-center-migration';
import {
  planSeatAssignmentApply,
  seatAssignmentRowFromPlan,
  verifyTrustedMaprApproval,
} from './control-center-seat-assignment-apply';

const APPROVAL_ID = 'MAPR-01JF0000000000000000000000';
const namedSample = {
  passportSub: 'user_founder',
  fromRoles: ['super_admin', 'ops_admin'],
  toRoles: ['platform_owner', 'ops_admin'],
};
const digest = computeMigrationMappingsDigest([namedSample]);

const trustedApproval = {
  approvalId: APPROVAL_ID,
  status: 'approved',
  mappingsDigest: digest,
  env: 'test',
  policyVersion: SEC04_MIGRATION_POLICY_VERSION,
};

describe('FINAL-013 verifyTrustedMaprApproval', () => {
  it('accepts approved / executed MAPR with matching digest', () => {
    expect(verifyTrustedMaprApproval({
      approvalId: APPROVAL_ID,
      mappingsDigest: digest,
      approval: trustedApproval,
    })).toMatchObject({ ok: true });
    expect(verifyTrustedMaprApproval({
      approvalId: APPROVAL_ID,
      mappingsDigest: digest,
      approval: { ...trustedApproval, status: 'executed' },
    }).ok).toBe(true);
  });

  it('refuses missing, pending, mismatched digest, env, and expired approvals', () => {
    expect(verifyTrustedMaprApproval({
      approvalId: APPROVAL_ID, mappingsDigest: digest, approval: null,
    })).toMatchObject({ ok: false, code: 'APPROVAL_UNKNOWN' });
    expect(verifyTrustedMaprApproval({
      approvalId: APPROVAL_ID, mappingsDigest: digest,
      approval: { ...trustedApproval, status: 'pending' },
    })).toMatchObject({ ok: false, code: 'APPROVAL_NOT_EXECUTABLE' });
    expect(verifyTrustedMaprApproval({
      approvalId: APPROVAL_ID, mappingsDigest: digest,
      approval: { ...trustedApproval, mappingsDigest: 'a'.repeat(64) },
    })).toMatchObject({ ok: false, code: 'APPROVAL_DIGEST_MISMATCH' });
    expect(verifyTrustedMaprApproval({
      approvalId: APPROVAL_ID, mappingsDigest: digest, deploymentEnv: 'pilot',
      approval: { ...trustedApproval, env: 'prod' },
    })).toMatchObject({ ok: false, code: 'APPROVAL_ENV_MISMATCH' });
    expect(verifyTrustedMaprApproval({
      approvalId: APPROVAL_ID, mappingsDigest: digest, now: new Date('2026-12-14T12:00:00Z'),
      approval: { ...trustedApproval, expiresAt: '2026-12-01T00:00:00Z' },
    })).toMatchObject({ ok: false, code: 'APPROVAL_EXPIRED' });
  });
});

describe('FINAL-013 planSeatAssignmentApply', () => {
  const body = {
    approvalId: APPROVAL_ID,
    mappingsDigest: digest,
    mappings: [namedSample],
    namedPlatformOwnerSubs: ['user_founder'],
    maprApproval: trustedApproval,
  };

  it('plans durable structured seat rows under a trusted MAPR (does not flip LEGACY_BROAD)', () => {
    const r = planSeatAssignmentApply(body, { env: {}, bindingEnv: 'test' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.approvalId).toBe(APPROVAL_ID);
    expect(r.plan.mappingsDigest).toBe(digest);
    expect(r.plan.policyVersion).toBe(SEC04_MIGRATION_POLICY_VERSION);
    expect(r.plan.assignments.length).toBeGreaterThanOrEqual(2);
    expect(r.plan.assignments.every((a) => a.passportSub === 'user_founder')).toBe(true);
    expect(r.plan.assignments.map((a) => a.binding.role).sort()).toEqual(['ops_admin', 'platform_owner']);
    const row = seatAssignmentRowFromPlan(r.plan.assignments[0]!, {
      id: 'kx_csa_1',
      approvalId: APPROVAL_ID,
      mappingsDigest: digest,
      applyRunId: 'kx_csar_1',
    });
    expect(row).toMatchObject({
      source: 'mapr_apply',
      status: 'ACTIVE',
      approvalId: APPROVAL_ID,
      applyRunId: 'kx_csar_1',
    });
    expect(row.organizations).toEqual(['*']);
    expect(row.tenants).toEqual(['*']);
  });

  it('refuses when elevation kill-switch is off (FEATURE_DISABLED)', () => {
    const r = planSeatAssignmentApply(body, {
      env: { CONTROL_CENTER_ELEVATION_ENABLED: 'false' },
    });
    expect(r).toMatchObject({ ok: false, code: 'FEATURE_DISABLED' });
  });

  it('refuses when maprApproval attestation is absent', () => {
    const { maprApproval: _drop, ...noAttestation } = body;
    expect(planSeatAssignmentApply(noAttestation, { env: {} }))
      .toMatchObject({ ok: false, code: 'APPROVAL_UNKNOWN' });
  });

  it('refuses digest-only / founderApprovalRef without trusted MAPR', () => {
    expect(planSeatAssignmentApply({
      founderApprovalRef: `FOUNDER-${digest.slice(0, 16)}`,
      mappingsDigest: digest,
      mappings: [namedSample],
      namedPlatformOwnerSubs: ['user_founder'],
      maprApproval: trustedApproval,
    }, { env: {} })).toMatchObject({ ok: false, code: 'TRUSTED_APPROVAL_REQUIRED' });
  });
});
