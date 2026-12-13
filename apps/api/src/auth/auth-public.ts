export { AuthSessionService } from './auth-session.service';
export { TOKEN_VERIFIER, JoseTokenVerifier } from './token-verifier';
export type { TokenVerifier } from './token-verifier';
export { AuthModule } from './auth.module';
export {
  INTERNAL_ROLES, DASHBOARDS, dashboardsOf, canOpenDashboard, internalRole, STEP_UP_ROLES,
  BUSINESS_FLAG_PRODUCTS, flagOwner, flagConsoleOf, ownsFlagProduct, flagConsoleTable,
  scopesOf, canAccessWorkspace, isPlatformOwner, productScopeOf, rolesSatisfyNeed, hasForbiddenScopeMix,
  BRAND_WIRE_ALIASES, normalizeBrandKey, brandProductLabel,
} from './internal-roles';
export { explainEffectiveAccess } from './explain-effective-access';
export type { EffectiveAccessExplanation, WorkspaceGrant } from './explain-effective-access';
export { workspaceForApiRoute, workspaceForOpsPath } from './control-center-workspaces';
export type { Brand, DashboardKey, InternalRole, FlagConsole, ProductScope } from './internal-roles';
