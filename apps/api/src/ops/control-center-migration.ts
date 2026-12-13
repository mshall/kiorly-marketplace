/**
 * Control Center account migration helpers (dry-run). Pure functions — no Nest/Prisma.
 * Passport role grants remain the system of record; this only proposes mappings for founder review.
 *
 * Apply payload validation (R-17, CC-SUP-001) stays in parity with Passport `planMigrationApply`: a Passport-issued
 * MigrationApproval id + full mappings digest + mappings, MAPPINGS_TOO_LARGE cap. Authorisation itself is the
 * server-side approval record in Passport; a digest alone (the old FOUNDER-<digest> ref) is refused.
 */

import { createHash } from 'node:crypto';
import {
  canAccessWorkspace,
  LEGACY_BROAD_WORKSPACE_EXCEPTION,
  legacyBroadWorkspaceEnabled,
  type ProductScope,
} from '../auth/auth-public';
import { controlCenterCapabilityDenial } from './control-center-enablement';

type ControlWorkspace = ProductScope;

const CONTROL_SUPERS = new Set(['super_admin', 'platform_owner', 'marketplace_super_admin', 'business_super_admin']);

/** Roles that currently receive NX-CC-LEGACY-BROAD-WORKSPACE cross-workspace access. */
export const LEGACY_BROAD_ROLES = ['ops_admin', 'finance', 'support', 'growth_admin'] as const;

export type RoleMigrationDiff = {
  current: string[];
  proposed: string[];
  added: string[];
  removed: string[];
  notes: string[];
  /** True when proposed set would grant a product super that current did not hold. */
  privilegeExpansion: boolean;
};

/** Dry-run only: propose Control Center role mapping without mutating Passport or staff rows. */
export function proposeControlCenterRoles(roles: readonly string[]): RoleMigrationDiff {
  const current = [...roles];
  const notes: string[] = [];
  const proposed = new Set<string>();
  for (const r of current) {
    if (r === 'super_admin') {
      proposed.add('platform_owner');
      notes.push('legacy super_admin → platform_owner (break-glass; confirm holders with founder)');
      continue;
    }
    proposed.add(r);
  }
  if (current.includes('ops_admin') && !current.some((r) => CONTROL_SUPERS.has(r))) {
    notes.push('ops_admin stays marketplace operations; do not auto-promote to marketplace_super_admin');
  }
  if (current.some((r) => r.startsWith('kiorly_')) && !current.includes('business_super_admin')) {
    notes.push('Business department roles stay; business_super_admin is founder-granted only');
  }
  for (const r of LEGACY_BROAD_ROLES) {
    if (current.includes(r)) {
      notes.push(
        `${r}: under ${LEGACY_BROAD_WORKSPACE_EXCEPTION.id} may enter every workspace until CONTROL_CENTER_LEGACY_BROAD_WORKSPACE=false; map to scoped product seats before retirement`,
      );
    }
  }

  const proposedList = [...proposed];
  const added = proposedList.filter((r) => !current.includes(r));
  const removed = current.filter((r) => !proposed.has(r));
  // Auto-mapping must never mint marketplace_super_admin / business_super_admin.
  const privilegeExpansion = added.some((r) => r === 'marketplace_super_admin' || r === 'business_super_admin');
  if (privilegeExpansion) {
    notes.push('BLOCKED: proposed mapping expands product-super privileges — refuse apply');
  }

  return { current, proposed: proposedList, added, removed, notes, privilegeExpansion };
}

export const isControlCenterBreakGlass = (roles: readonly string[]): boolean =>
  roles.some((r) => r === 'super_admin' || r === 'platform_owner');

export type WorkspaceAccessPreview = {
  withLegacyBroad: ControlWorkspace[];
  withoutLegacyBroad: ControlWorkspace[];
  workspacesLostOnRetirement: ControlWorkspace[];
};

/** Preview which workspaces a role set can open before/after retiring NX-CC-LEGACY-BROAD-WORKSPACE. */
export function previewWorkspaceAccess(roles: readonly string[]): WorkspaceAccessPreview {
  const workspaces: ControlWorkspace[] = ['global', 'marketplace', 'business'];
  const envOn = { CONTROL_CENTER_LEGACY_BROAD_WORKSPACE: 'true' };
  const envOff = { CONTROL_CENTER_LEGACY_BROAD_WORKSPACE: 'false' };
  const withLegacyBroad = workspaces.filter((ws) => canAccessWorkspace(roles, ws, envOn));
  const withoutLegacyBroad = workspaces.filter((ws) => canAccessWorkspace(roles, ws, envOff));
  const workspacesLostOnRetirement = withLegacyBroad.filter((ws) => !withoutLegacyBroad.includes(ws));
  return { withLegacyBroad, withoutLegacyBroad, workspacesLostOnRetirement };
}

export type BreakGlassConstraints = {
  role: 'platform_owner';
  requiresStepUp: true;
  dailyOpsShortcut: false;
  /** Emergency elevation must stay time-bound and audited; permanent owner ≠ unrestricted every request. */
  exceptionalAccess: {
    justificationRequired: true;
    maxDurationHours: number;
    cannotBypass: readonly string[];
  };
  retirementOfLegacySuperAdmin: string;
};

/** Documented break-glass constraints (engineering policy; Passport MFA still authoritative). */
export function breakGlassConstraints(): BreakGlassConstraints {
  return {
    role: 'platform_owner',
    requiresStepUp: true,
    dailyOpsShortcut: false,
    exceptionalAccess: {
      justificationRequired: true,
      maxDurationHours: 8,
      cannotBypass: ['data_residency', 'tenant_isolation', 'clinical_purpose', 'contractual_boundaries'],
    },
    retirementOfLegacySuperAdmin:
      'After Passport seat migration, stop granting super_admin; treat remaining aliases as platform_owner break-glass only',
  };
}

export type LegacyBroadRetirementPlan = {
  exceptionId: string;
  owner: string;
  killEnv: string;
  currentlyEnabled: boolean;
  affectedRoles: readonly string[];
  removalCondition: string;
  rollback: string;
};

export function legacyBroadRetirementPlan(env: NodeJS.ProcessEnv = process.env): LegacyBroadRetirementPlan {
  return {
    exceptionId: LEGACY_BROAD_WORKSPACE_EXCEPTION.id,
    owner: LEGACY_BROAD_WORKSPACE_EXCEPTION.owner,
    killEnv: 'CONTROL_CENTER_LEGACY_BROAD_WORKSPACE=false',
    currentlyEnabled: legacyBroadWorkspaceEnabled(env),
    affectedRoles: LEGACY_BROAD_ROLES,
    removalCondition:
      'All production ops_admin/finance/support/growth_admin seats remapped to product-scoped roles; A–O scenario D green with exception OFF; founder approval recorded',
    rollback: 'Set CONTROL_CENTER_LEGACY_BROAD_WORKSPACE=true (or unset) to restore temporary multi-workspace access',
  };
}

/** Enrich a dry-run account row with diffs + workspace impact (no Passport writes). */
export function enrichMigrationAccount(roles: readonly string[]) {
  const mapping = proposeControlCenterRoles(roles);
  return {
    mapping,
    workspaceAccess: previewWorkspaceAccess(roles),
    workspaceAccessAfterProposed: previewWorkspaceAccess(mapping.proposed),
  };
}

export type MigrationApplyMapping = { passportSub: string; fromRoles: string[]; toRoles: string[] };

/** Aligned with Passport `planMigrationApply` / `MAX_MIGRATION_APPLY_MAPPINGS`. */
export const MAX_MIGRATION_APPLY_MAPPINGS = 200;

/** Stable canonical rows for digest: sorted by passportSub; roles sorted within each row. */
export function canonicalizeMigrationMappings(mappings: readonly MigrationApplyMapping[]): MigrationApplyMapping[] {
  return [...mappings]
    .map((m) => ({
      passportSub: m.passportSub,
      fromRoles: [...m.fromRoles].map(String).sort(),
      toRoles: [...m.toRoles].map(String).sort(),
    }))
    .sort((a, b) => (a.passportSub < b.passportSub ? -1 : a.passportSub > b.passportSub ? 1 : 0));
}

/** SHA-256 hex of canonical JSON for the mappings body (parity with Passport apply). */
export function computeMigrationMappingsDigest(mappings: readonly MigrationApplyMapping[]): string {
  const canonical = canonicalizeMigrationMappings(mappings);
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

/** Passport MigrationApproval ids (`MAPR-<ulid>`); parity with Passport `MIGRATION_APPROVAL_ID_PATTERN`. */
export const MIGRATION_APPROVAL_ID_PATTERN = /^MAPR-[0-9A-HJKMNP-TV-Z]{26}$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const PRODUCT_SUPERS = new Set(['marketplace_super_admin', 'business_super_admin']);

/**
 * Pre-flight shape check for a Passport apply payload, so Ops UI / a future coordinator can refuse before calling Passport.
 * Requires `approvalId` (Passport-issued), the full 64-hex `mappingsDigest` and the `mappings` it covers. This is NOT authorisation:
 * Passport loads its trusted MigrationApproval record and refuses anything that does not match it (CC-SUP-001).
 * Role migration is a privilege change: refused with FEATURE_DISABLED while CONTROL_CENTER_ELEVATION_ENABLED=false (CC-SUP-007).
 */
export function validateMigrationApplyRequest(body: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env):
  | { ok: true; approvalId: string; mappingsDigest: string; mappings: MigrationApplyMapping[] }
  | { ok: false; code: string; message: string; details?: Record<string, unknown> } {
  const frozen = controlCenterCapabilityDenial('elevation', env);
  if (frozen) {
    return { ok: false, code: frozen.code, message: frozen.message, details: { key: frozen.key, capability: frozen.capability, category: 'migration_apply' } };
  }
  const approvalId = typeof body?.approvalId === 'string' ? body.approvalId.trim() : '';
  if (!approvalId) {
    return {
      ok: false,
      code: 'TRUSTED_APPROVAL_REQUIRED',
      message: 'approvalId of a Passport MigrationApproval is required; a mappings digest or founderApprovalRef alone does not authorise execution',
    };
  }
  if (!MIGRATION_APPROVAL_ID_PATTERN.test(approvalId)) {
    return { ok: false, code: 'APPROVAL_UNKNOWN', message: 'approvalId is not a Passport-issued MigrationApproval id' };
  }
  const digestField = typeof body?.mappingsDigest === 'string' ? body.mappingsDigest.trim() : '';
  if (!DIGEST_PATTERN.test(digestField)) {
    return { ok: false, code: 'MAPPINGS_DIGEST_REQUIRED', message: 'mappingsDigest must be the full 64-hex SHA-256 of the canonical mappings' };
  }
  if (!Array.isArray(body?.mappings) || body.mappings.length === 0) {
    return { ok: false, code: 'MAPPINGS_REQUIRED', message: 'mappings[] of explicit passportSub/fromRoles/toRoles is required' };
  }
  if (body.mappings.length > MAX_MIGRATION_APPLY_MAPPINGS) {
    return { ok: false, code: 'MAPPINGS_TOO_LARGE', message: `at most ${MAX_MIGRATION_APPLY_MAPPINGS} mappings per apply` };
  }
  const mappings: MigrationApplyMapping[] = [];
  const seen = new Set<string>();
  for (const raw of body.mappings) {
    if (!raw || typeof raw !== 'object') return { ok: false, code: 'MAPPING_INVALID', message: 'each mapping must be an object' };
    const row = raw as Record<string, unknown>;
    const passportSub = typeof row.passportSub === 'string' ? row.passportSub.trim() : '';
    const fromRoles = Array.isArray(row.fromRoles) ? [...new Set(row.fromRoles.map(String))] : null;
    const toRoles = Array.isArray(row.toRoles) ? [...new Set(row.toRoles.map(String))] : null;
    if (!passportSub || passportSub.length > 128 || !fromRoles || !toRoles) {
      return { ok: false, code: 'MAPPING_INVALID', message: 'passportSub, fromRoles and toRoles are required' };
    }
    if (seen.has(passportSub)) return { ok: false, code: 'MAPPING_DUPLICATE', message: 'each passportSub may appear once', details: { passportSub } };
    seen.add(passportSub);
    if (toRoles.some((r) => PRODUCT_SUPERS.has(r) && !fromRoles.includes(r))) {
      return { ok: false, code: 'PRIVILEGE_EXPANSION', message: 'migration apply must not mint product supers', details: { passportSub, toRoles } };
    }
    const proposed = proposeControlCenterRoles(fromRoles);
    if (proposed.privilegeExpansion) {
      return { ok: false, code: 'PRIVILEGE_EXPANSION', message: 'proposed mapping expands product-super privileges', details: { passportSub } };
    }
    const expected = new Set(proposed.proposed);
    if (toRoles.length !== expected.size || toRoles.some((r) => !expected.has(r))) {
      return { ok: false, code: 'MAPPING_MISMATCH', message: 'toRoles must match dry-run proposal', details: { passportSub, expected: proposed.proposed, toRoles } };
    }
    if (fromRoles.length === toRoles.length && fromRoles.every((r) => toRoles.includes(r))) {
      return { ok: false, code: 'MAPPING_NO_CHANGE', message: 'a mapping must change roles; leave unchanged accounts out', details: { passportSub } };
    }
    mappings.push({ passportSub, fromRoles, toRoles });
  }

  const mappingsDigest = computeMigrationMappingsDigest(mappings);
  if (mappingsDigest !== digestField) {
    return { ok: false, code: 'APPROVAL_DIGEST_MISMATCH', message: 'mappingsDigest does not match the canonical SHA-256 of the submitted mappings' };
  }
  return { ok: true, approvalId, mappingsDigest, mappings: canonicalizeMigrationMappings(mappings) };
}
