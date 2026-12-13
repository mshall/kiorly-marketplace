/**
 * Nest-free façade for P0 §7.1–7.2 assignment-scoped authorization helpers.
 * Unit tests and ops Nest-free modules (tickets / resource-scope) import here —
 * never through auth-public, which re-exports AuthSessionService / AuthModule.
 */
export {
  CONTROL_CENTER_VERTICALS,
  FAIL_CLOSED_CLAIM_STATES,
  SCOPE_WILDCARD,
  allowedMarketsForAssignments,
  assignmentAllows,
  assignmentCoversProduct,
  assignmentDimensionRestricted,
  assignmentFromJitScope,
  assignmentsFromLegacyRoles,
  classifyRoleAssignmentClaim,
  effectiveRolesForClaimState,
  evaluateAssignmentAccess,
  isAssignmentEffective,
  isFailClosedClaimState,
  marketsForProductVertical,
  marketsFromAnyAssignment,
  parseRoleAssignmentClaims,
  resolveRoleAssignments,
  resolveRoleAssignmentsDetailed,
  rolesFromAssignments,
  rolesInContext,
  unauthorizedCartesianMixes,
} from './scoped-role-assignments';
export type {
  AssignmentClaimError,
  AssignmentClaimResolution,
  AssignmentClaimState,
  AssignmentEvalContext,
  AssignmentEvalResult,
  AssignmentSource,
  AssignmentStatus,
  ControlCenterVertical,
  ResolvedRoleAssignments,
  RoleAssignment,
} from './scoped-role-assignments';
