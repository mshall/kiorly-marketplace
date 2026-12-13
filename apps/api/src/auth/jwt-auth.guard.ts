import { CanActivate, ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser, IS_PUBLIC, ROLES_KEY, STEP_UP_ACR, STEP_UP_KEY, STEP_UP_MAX_AGE_S, isFreshStepUp } from '../common/auth';
import {
  canAccessWorkspace,
  hasBroadRole,
  hasForbiddenScopeMix,
  hasKiorlyScopedRole,
  internalRole,
  rolesSatisfyNeed,
  scopedAllows,
} from './internal-roles';
import { workspaceForApiRoute } from './control-center-workspaces';
import { classifyAdminRoute, isAdministrativeSurface, missingRouteKeyDenialPath } from './admin-route-classification';
import { auditAuthDenial } from './auth-denial-audit';
import { ApiError, forbidden } from '../common/errors';
import { AuthSessionService } from './auth-session.service';
import { TOKEN_VERIFIER, TokenVerifier } from './token-verifier';
import { hasKiorlyRole, kiorlyDecision, routeKeyOf } from './kiorly-roles';
import { mfaClaims } from './mfa-claims';
import { PrismaService } from '../prisma/prisma.service';
import {
  allowedMarketsForRoles, assertMarketAllowed, conflictingMarketHeaders, controlCenterEnabled,
  isControlCenterKillSwitchPath, jitActiveGrantQuery, resolveActiveJitRoles, shouldEnforceCountryScope,
} from '../ops/ops-public';

const isInternalRoleName = (role: string): boolean => !!internalRole(role);

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    private readonly sessions: AuthSessionService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const h = String(req.headers.authorization ?? '');
    if (!h.toLowerCase().startsWith('bearer ')) throw new ApiError(401, 'UNAUTHENTICATED', 'Bearer token required');
    let payload;
    try {
      payload = await this.verifier.verifyAccess(h.slice(7).trim());
    } catch {
      throw new ApiError(401, 'INVALID_TOKEN', 'Invalid or expired token');
    }
    let roles = Array.isArray(payload.kx_roles) ? (payload.kx_roles as string[]) : [];
    const routeKey = routeKeyOf(ctx.getClass(), ctx.getHandler());
    const routePath = routeKey?.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/i, '');
    const rawRequestPath = String(req.route?.path ?? req.path ?? req.url ?? '');
    const workspace = workspaceForApiRoute(routePath);
    const kiorexMarket = req.headers['x-kiorex-market'];
    const kiorlyMarket = req.headers['x-kiorly-market'];
    const marketHdr = typeof kiorexMarket === 'string' && kiorexMarket.trim()
      ? kiorexMarket
      : (typeof kiorlyMarket === 'string' ? kiorlyMarket : undefined);
    // Control Center JIT (governed PAM): only a token that already holds an internal role triggers the lookup, so patient / clinician
    // traffic never queries the JIT table. ACTIVE grants only, scoped to this route's workspace and market; a lookup failure adds nothing.
    const prisma = this.prisma;
    if (prisma && payload.sub) {
      const jit = await resolveActiveJitRoles(
        String(payload.sub), roles, isInternalRoleName,
        (sub) => prisma.controlCenterJitGrant.findMany(jitActiveGrantQuery(sub)),
        { workspace: workspace ?? null, market: typeof marketHdr === 'string' ? marketHdr : null },
      );
      if (jit.length) roles = [...new Set([...roles, ...jit])];
    }
    const user: AuthUser = {
      sub: String(payload.sub),
      roles,
      phone: payload.phone_number as string | undefined,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      emailVerified: payload.email_verified === true, // GRW-P4-C: only an explicit true claim; Passport issues it only after the person verified the address with a code (gap closure; the web and app request the email scope)
      name: payload.name as string | undefined,
      locale: payload.locale as string | undefined,
      sid: (payload.sid as string | undefined) ?? undefined,
      clientId: (payload.azp as string | undefined) ?? (payload.client_id as string | undefined),
      ...mfaClaims(payload),
      authTime: typeof payload.auth_time === 'number' ? payload.auth_time : undefined,
    };
    if (user.sid) {
      if (await this.sessions.isRevoked(user.sid)) throw new ApiError(401, 'SESSION_REVOKED', 'Session has been signed out');
      await this.sessions.touch(user.sub, user.sid, { clientId: user.clientId, device: String(req.headers['user-agent'] ?? '').slice(0, 200), ip: req.ip });
    }
    req.user = user;
    const need = this.reflector.getAllAndOverride<string[] | undefined>(ROLES_KEY, targets);
    // Country ABAC: deployment-supported markets ≠ seat authorization (allowedMarketsForRoles).
    // Conflicting legacy/new headers fail closed. Client headers never expand authority.
    // Administrative surfaces always evaluate country (missing header ⇒ EG); patient traffic only when a header is sent.
    if (conflictingMarketHeaders(kiorexMarket, kiorlyMarket)) {
      await auditAuthDenial(this.prisma, {
        actor: user.sub, code: 'FORBIDDEN_COUNTRY', roles,
        detail: { kiorexMarket: String(kiorexMarket), kiorlyMarket: String(kiorlyMarket) },
      });
      throw forbidden('FORBIDDEN_COUNTRY', 'Conflicting Control Center market headers', { kiorexMarket, kiorlyMarket });
    }
    const adminPath = isAdministrativeSurface(routePath) || isAdministrativeSurface(rawRequestPath.replace(/^\/api\/v1\/?/, '').split('?')[0] ?? '');
    if (shouldEnforceCountryScope({ marketHeader: typeof marketHdr === 'string' ? marketHdr : undefined, administrative: adminPath })) {
      const check = assertMarketAllowed(allowedMarketsForRoles(roles), typeof marketHdr === 'string' ? marketHdr : undefined);
      if (!check.ok) {
        await auditAuthDenial(this.prisma, {
          actor: user.sub, code: 'FORBIDDEN_COUNTRY', roles,
          detail: { market: check.market, allowed: check.allowed },
        });
        throw forbidden('FORBIDDEN_COUNTRY', 'Control Center market scope does not allow this country', {
          market: check.market,
          allowed: check.allowed,
        });
      }
      (req as { authorizedMarket?: string }).authorizedMarket = check.market;
    }
    // Emergency kill switch: CONTROL_CENTER_ENABLED=false disables CC programme APIs (me stays up so the shell can show disabled).
    if (isControlCenterKillSwitchPath(routePath) && !controlCenterEnabled()) {
      throw forbidden('FEATURE_DISABLED', 'Control Center is disabled by CONTROL_CENTER_ENABLED=false', { key: 'CONTROL_CENTER_ENABLED', scope: 'env' });
    }
    // Control Center: never mix marketplace-family and Business-family roles without break-glass (extends ADR-062).
    if (hasForbiddenScopeMix(roles)) {
      await auditAuthDenial(this.prisma, { actor: user.sub, code: 'FORBIDDEN_MIXED_ROLES', path: routePath, roles });
      throw forbidden('FORBIDDEN_MIXED_ROLES', 'A sign-in may hold Marketplace roles or Kiorly for Business roles, never both', { required: need ?? [] });
    }
    // Kiorly-only roles (ADR-062): deny by default. The explicit allow-list REPLACES the @Roles check for them (a route with no @Roles is refused too), and a token that
    // mixes a Kiorly role with any other role is refused everywhere.
    if (hasKiorlyRole(roles)) {
      const d = kiorlyDecision(roles, routeKey);
      if (d.ok) {
        await this.assertWorkspace(user.sub, roles, routeKey, workspace, rawRequestPath);
        return this.stepUp(ctx, user);
      }
      if (d.reason === 'MIXED') {
        await auditAuthDenial(this.prisma, { actor: user.sub, code: 'FORBIDDEN_MIXED_ROLES', path: routePath, roles });
        throw forbidden('FORBIDDEN_MIXED_ROLES', 'A sign-in may hold Marketplace roles or Kiorly for Business roles, never both', { required: need ?? [] });
      }
      await auditAuthDenial(this.prisma, { actor: user.sub, code: 'FORBIDDEN_ROLE', path: routePath, roles });
      throw forbidden('FORBIDDEN_ROLE', 'Insufficient role', { required: need ?? [] });
    }
    // Internal department roles (internal-roles.ts): DENY BY DEFAULT. A token holding only scoped roles reaches only their allow-list; one that also holds a broad role
    // (supers, ops_admin, finance, support, growth_admin) passes when either its @Roles check or the allow-list passes.
    if (hasKiorlyScopedRole(roles)) {
      const listed = scopedAllows(roles, routeKey);
      const byRoles = hasBroadRole(roles) && rolesSatisfyNeed(roles, need, workspace);
      if (!listed && !byRoles) {
        await auditAuthDenial(this.prisma, { actor: user.sub, code: 'FORBIDDEN_ROLE', path: routePath, roles });
        throw forbidden('FORBIDDEN_ROLE', 'Insufficient role', { required: need ?? [] });
      }
      await this.assertWorkspace(user.sub, roles, routeKey, workspace, rawRequestPath);
      return this.stepUp(ctx, user);
    }
    if (need?.length && !rolesSatisfyNeed(roles, need, workspace)) {
      await auditAuthDenial(this.prisma, { actor: user.sub, code: 'FORBIDDEN_ROLE', path: routePath, roles });
      throw forbidden('FORBIDDEN_ROLE', 'Insufficient role', { required: need });
    }
    await this.assertWorkspace(user.sub, roles, routeKey, workspace, rawRequestPath);
    return this.stepUp(ctx, user);
  }

  /**
   * Fail-closed admin classification + workspace isolation.
   * PUBLIC / SHARED skip workspace deny; unclassified administrative surfaces → 403.
   * Legacy broad roles remain gated by LEGACY_BROAD_WORKSPACE_EXCEPTION (env-killable).
   * Denials are audited (best-effort; never converts deny → allow).
   */
  private async assertWorkspace(
    actor: string,
    roles: string[],
    routeKey: string | undefined,
    workspace: ReturnType<typeof workspaceForApiRoute>,
    rawRequestPath?: string,
  ): Promise<void> {
    // Missing Nest route key: fail closed for administrative HTTP paths (R-02 residual).
    // Non-admin traffic (no admin/identity steward surface) may proceed — fitness CI still requires routeKeyOf on admin handlers.
    if (!routeKey) {
      const denied = missingRouteKeyDenialPath(rawRequestPath);
      if (denied) {
        await auditAuthDenial(this.prisma, { actor, code: 'FORBIDDEN_WORKSPACE', path: denied, roles });
        throw forbidden('FORBIDDEN_WORKSPACE', 'Administrative route lacks route key (fail closed)', { path: denied });
      }
      return;
    }
    const path = routeKey.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/i, '');
    const classified = classifyAdminRoute(path);
    if (!classified) {
      await auditAuthDenial(this.prisma, { actor, code: 'FORBIDDEN_WORKSPACE', path, roles });
      throw forbidden('FORBIDDEN_WORKSPACE', 'Administrative route is not classified (fail closed)', { path });
    }
    if (classified.class === 'PUBLIC' || classified.class === 'SHARED') return;
    const ws = classified.workspace ?? workspace ?? workspaceForApiRoute(path);
    if (!ws) {
      await auditAuthDenial(this.prisma, { actor, code: 'FORBIDDEN_WORKSPACE', path, roles, detail: { class: classified.class } });
      throw forbidden('FORBIDDEN_WORKSPACE', 'Administrative route lacks workspace binding', { path, class: classified.class });
    }
    if (!canAccessWorkspace(roles, ws)) {
      await auditAuthDenial(this.prisma, { actor, code: 'FORBIDDEN_WORKSPACE', path, roles, detail: { workspace: ws } });
      throw forbidden('FORBIDDEN_WORKSPACE', 'Insufficient Control Center workspace scope', { workspace: ws, path });
    }
  }

  /** KA-10: money and legal actions need a fresh MFA step-up token from Passport (POST /api/step-up). */
  private stepUp(ctx: ExecutionContext, user: AuthUser): boolean {
    if (!this.reflector.getAllAndOverride<boolean>(STEP_UP_KEY, [ctx.getHandler(), ctx.getClass()])) return true;
    if (!isFreshStepUp(user)) throw new ApiError(401, 'STEP_UP_REQUIRED', 'This action needs a fresh MFA step-up', { acr: STEP_UP_ACR, maxAgeSeconds: STEP_UP_MAX_AGE_S });
    return true;
  }
}
