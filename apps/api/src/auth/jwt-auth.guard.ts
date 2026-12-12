import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser, IS_PUBLIC, ROLES_KEY, STEP_UP_ACR, STEP_UP_KEY, STEP_UP_MAX_AGE_S, isFreshStepUp } from '../common/auth';
import {
  canAccessWorkspace,
  hasBroadRole,
  hasForbiddenScopeMix,
  hasKiorlyScopedRole,
  rolesSatisfyNeed,
  scopedAllows,
} from './internal-roles';
import { workspaceForApiRoute } from './control-center-workspaces';
import { ApiError, forbidden } from '../common/errors';
import { AuthSessionService } from './auth-session.service';
import { TOKEN_VERIFIER, TokenVerifier } from './token-verifier';
import { hasKiorlyRole, kiorlyDecision, routeKeyOf } from './kiorly-roles';
import { mfaClaims } from './mfa-claims';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    private readonly sessions: AuthSessionService,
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
    const roles = Array.isArray(payload.kx_roles) ? (payload.kx_roles as string[]) : [];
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
    const routeKey = routeKeyOf(ctx.getClass(), ctx.getHandler());
    const routePath = routeKey?.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/i, '');
    const workspace = workspaceForApiRoute(routePath);
    // Control Center: never mix marketplace-family and Business-family roles without break-glass (extends ADR-062).
    if (hasForbiddenScopeMix(roles)) {
      throw forbidden('FORBIDDEN_MIXED_ROLES', 'A sign-in may hold Marketplace roles or Kiorly for Business roles, never both', { required: need ?? [] });
    }
    // Kiorly-only roles (ADR-062): deny by default. The explicit allow-list REPLACES the @Roles check for them (a route with no @Roles is refused too), and a token that
    // mixes a Kiorly role with any other role is refused everywhere.
    if (hasKiorlyRole(roles)) {
      const d = kiorlyDecision(roles, routeKey);
      if (d.ok) {
        this.assertWorkspace(roles, routeKey, workspace);
        return this.stepUp(ctx, user);
      }
      if (d.reason === 'MIXED') throw forbidden('FORBIDDEN_MIXED_ROLES', 'A sign-in may hold Marketplace roles or Kiorly for Business roles, never both', { required: need ?? [] });
      throw forbidden('FORBIDDEN_ROLE', 'Insufficient role', { required: need ?? [] });
    }
    // Internal department roles (internal-roles.ts): DENY BY DEFAULT. A token holding only scoped roles reaches only their allow-list; one that also holds a broad role
    // (supers, ops_admin, finance, support, growth_admin) passes when either its @Roles check or the allow-list passes.
    if (hasKiorlyScopedRole(roles)) {
      const listed = scopedAllows(roles, routeKey);
      const byRoles = hasBroadRole(roles) && rolesSatisfyNeed(roles, need, workspace);
      if (!listed && !byRoles) throw forbidden('FORBIDDEN_ROLE', 'Insufficient role', { required: need ?? [] });
      this.assertWorkspace(roles, routeKey, workspace);
      return this.stepUp(ctx, user);
    }
    if (need?.length && !rolesSatisfyNeed(roles, need, workspace)) throw forbidden('FORBIDDEN_ROLE', 'Insufficient role', { required: need });
    this.assertWorkspace(roles, routeKey, workspace);
    return this.stepUp(ctx, user);
  }

  /**
   * Workspace isolation: when a route is tagged, the token must include that productScope (or platform_owner).
   * Untagged routes keep legacy @Roles behaviour during migration (inventory expands the catalogue; drift tests push coverage).
   */
  private assertWorkspace(roles: string[], routeKey: string | undefined, workspace: ReturnType<typeof workspaceForApiRoute>): void {
    if (!routeKey) return;
    const path = routeKey.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/i, '');
    const ws = workspace ?? workspaceForApiRoute(path);
    if (!ws) return;
    if (!canAccessWorkspace(roles, ws)) {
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
