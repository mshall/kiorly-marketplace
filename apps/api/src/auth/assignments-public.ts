/**
 * Nest-free façade for P0 §7.1–7.2 assignment-scoped authorization helpers.
 * Unit tests and ops Nest-free modules (tickets / resource-scope) import here —
 * never through auth-public, which re-exports AuthSessionService / AuthModule.
 */
export {
  CONTROL_CENTER_VERTICALS,
  SCOPE_WILDCARD,
  allowedMarketsForAssignments,
  assignmentAllows,
  assignmentFromJitScope,
  assignmentsFromLegacyRoles,
  evaluateAssignmentAccess,
  isAssignmentEffective,
  marketsForProductVertical,
  marketsFromAnyAssignment,
  parseRoleAssignmentClaims,
  resolveRoleAssignments,
  rolesFromAssignments,
  rolesInContext,
  unauthorizedCartesianMixes,
} from './scoped-role-assignments';
export type {
  AssignmentEvalContext,
  AssignmentEvalResult,
  AssignmentStatus,
  ControlCenterVertical,
  RoleAssignment,
} from './scoped-role-assignments';
