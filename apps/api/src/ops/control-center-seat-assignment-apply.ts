/**
 * FINAL-013: marketplace durable structured seat assignment apply under trusted MAPR approvals.
 *
 * Passport MigrationApproval (Account #59 / MAPR-) remains the trusted approval SoR.
 * This module never touches IdP persistence tables (`idp_*`). It never flips
 * CONTROL_CENTER_LEGACY_BROAD_WORKSPACE. Elevation kill-switch is enforced by
 * `validateMigrationApplyRequest`.
 */
import {
  MIGRATION_APPROVAL_ID_PATTERN,
  SEC04_MIGRATION_POLICY_VERSION,
  proposeStructuredBindingsForRoles,
  validateMigrationApplyRequest,
  type MigrationApplyMapping,
  type StructuredAssignmentBinding,
} from './control-center-migration';

/** Passport MigrationApproval statuses that authorise marketplace seat materialisation. */
export const TRUSTED_MAPR_STATUSES = ['approved', 'executed'] as const;
export type TrustedMaprStatus = (typeof TRUSTED_MAPR_STATUSES)[number];

/**
 * Trusted approval snapshot (from Passport GET …/approvals/:id, or an inline
 * test/harness attestation when Passport is not wired).
 */
export type TrustedMaprApproval = {
  approvalId: string;
  status: string;
  mappingsDigest: string;
  /** Deployment env the approval was bound to (local|test|staging|pilot|prod). */
  env?: string | null;
  policyVersion?: string | null;
  expiresAt?: string | Date | null;
};

export type PlannedSeatAssignment = {
  passportSub: string;
  binding: StructuredAssignmentBinding;
  fromRoles: readonly string[];
  toRoles: readonly string[];
};

export type SeatAssignmentApplyPlan = {
  approvalId: string;
  mappingsDigest: string;
  policyVersion: string;
  mappings: MigrationApplyMapping[];
  namedPlatformOwnerSubs: string[];
  assignments: PlannedSeatAssignment[];
};

/** Verify a Passport-shaped MAPR record against the apply payload (digest + status + expiry). */
export function verifyTrustedMaprApproval(input: {
  approvalId: string;
  mappingsDigest: string;
  approval: TrustedMaprApproval | null | undefined;
  now?: Date;
  deploymentEnv?: string;
}): { ok: true; approval: TrustedMaprApproval } | { ok: false; code: string; message: string; details?: Record<string, unknown> } {
  const approval = input.approval;
  if (!approval) {
    return { ok: false, code: 'APPROVAL_UNKNOWN', message: 'No Passport MigrationApproval found for approvalId' };
  }
  if (!MIGRATION_APPROVAL_ID_PATTERN.test(input.approvalId) || approval.approvalId !== input.approvalId) {
    return { ok: false, code: 'APPROVAL_UNKNOWN', message: 'approvalId does not match a trusted MigrationApproval record' };
  }
  const status = String(approval.status ?? '').trim().toLowerCase();
  if (!(TRUSTED_MAPR_STATUSES as readonly string[]).includes(status)) {
    return {
      ok: false,
      code: 'APPROVAL_NOT_EXECUTABLE',
      message: `MigrationApproval status must be approved or executed (got ${approval.status ?? 'missing'})`,
      details: { status: approval.status ?? null },
    };
  }
  const digest = String(approval.mappingsDigest ?? '').trim().toLowerCase();
  if (digest !== input.mappingsDigest.toLowerCase()) {
    return {
      ok: false,
      code: 'APPROVAL_DIGEST_MISMATCH',
      message: 'MigrationApproval mappingsDigest does not match the submitted mappings digest',
    };
  }
  if (input.deploymentEnv && approval.env != null && String(approval.env).trim() !== '' && String(approval.env).trim() !== input.deploymentEnv) {
    return {
      ok: false,
      code: 'APPROVAL_ENV_MISMATCH',
      message: 'MigrationApproval env does not match this deployment',
      details: { approvalEnv: approval.env, deploymentEnv: input.deploymentEnv },
    };
  }
  if (approval.expiresAt != null && approval.expiresAt !== '') {
    const until = approval.expiresAt instanceof Date ? approval.expiresAt : new Date(approval.expiresAt);
    if (Number.isNaN(until.getTime())) {
      return { ok: false, code: 'APPROVAL_EXPIRED', message: 'MigrationApproval expiresAt is unparseable (fail closed)' };
    }
    const now = input.now ?? new Date();
    if (now > until) {
      return { ok: false, code: 'APPROVAL_EXPIRED', message: 'MigrationApproval has expired' };
    }
  }
  return { ok: true, approval };
}

/**
 * Plan marketplace durable seat rows from a validated MAPR apply body + trusted approval.
 * Does not write; callers persist + revoke sessions.
 */
export function planSeatAssignmentApply(
  body: Record<string, unknown>,
  opts: {
    env?: NodeJS.ProcessEnv;
    approval?: TrustedMaprApproval | null;
    now?: Date;
    deploymentEnv?: string;
    bindingEnv?: string;
  } = {},
):
  | { ok: true; plan: SeatAssignmentApplyPlan }
  | { ok: false; code: string; message: string; details?: Record<string, unknown> } {
  const processEnv = opts.env ?? process.env;
  const preflight = validateMigrationApplyRequest(body, processEnv);
  if (!preflight.ok) return preflight;

  const approvalField =
    opts.approval !== undefined
      ? opts.approval
      : body.maprApproval && typeof body.maprApproval === 'object'
        ? (body.maprApproval as TrustedMaprApproval)
        : null;

  const trusted = verifyTrustedMaprApproval({
    approvalId: preflight.approvalId,
    mappingsDigest: preflight.mappingsDigest,
    approval: approvalField,
    now: opts.now,
    deploymentEnv: opts.deploymentEnv,
  });
  if (!trusted.ok) return trusted;

  const bindingEnv = opts.bindingEnv ?? processEnv.KX_ENV ?? processEnv.NODE_ENV ?? 'test';
  const assignments: PlannedSeatAssignment[] = [];
  for (const m of preflight.mappings) {
    const named = preflight.namedPlatformOwnerSubs.includes(m.passportSub);
    const bindings = proposeStructuredBindingsForRoles(m.toRoles, {
      founderNamedPlatformOwner: named,
      env: bindingEnv,
    });
    for (const binding of bindings) {
      assignments.push({
        passportSub: m.passportSub,
        binding,
        fromRoles: m.fromRoles,
        toRoles: m.toRoles,
      });
    }
  }

  return {
    ok: true,
    plan: {
      approvalId: preflight.approvalId,
      mappingsDigest: preflight.mappingsDigest,
      policyVersion: SEC04_MIGRATION_POLICY_VERSION,
      mappings: preflight.mappings,
      namedPlatformOwnerSubs: preflight.namedPlatformOwnerSubs,
      assignments,
    },
  };
}

/** Row shape persisted for one structured seat (no Nest). */
export function seatAssignmentRowFromPlan(
  planned: PlannedSeatAssignment,
  meta: { approvalId: string; mappingsDigest: string; applyRunId: string; id: string },
): {
  id: string;
  passportSub: string;
  role: string;
  productScope: string;
  countries: string[];
  verticals: string[];
  organizations: string[];
  tenants: string[];
  resources: string[];
  permissions: string[];
  status: 'ACTIVE';
  effectiveFrom: null;
  effectiveUntil: null;
  env: string;
  policyVersion: string;
  approvalId: string;
  mappingsDigest: string;
  applyRunId: string;
  source: 'mapr_apply';
} {
  const b = planned.binding;
  return {
    id: meta.id,
    passportSub: planned.passportSub,
    role: b.role,
    productScope: String(b.productScope),
    countries: [...b.countries],
    verticals: [...b.verticals],
    organizations: [...b.organizations],
    tenants: [...b.tenants],
    resources: [...b.resources],
    permissions: [...b.permissions],
    status: 'ACTIVE',
    effectiveFrom: null,
    effectiveUntil: null,
    env: b.env,
    policyVersion: b.version,
    approvalId: meta.approvalId,
    mappingsDigest: meta.mappingsDigest,
    applyRunId: meta.applyRunId,
    source: 'mapr_apply',
  };
}
