import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser, IS_PUBLIC } from '../common/auth';
import { ApiError, forbidden } from '../common/errors';
import { financeDecision } from './finance-scopes';
import { routeKeyOf } from './kiorly-roles';

/**
 * Financial permission scopes (finance-scopes.ts). Runs after JwtAuthGuard (registered after it in AuthModule) and only refuses: a finance route whose scope the token
 * does not hold answers `403 FORBIDDEN_FINANCE_SCOPE`. Non-finance and public routes pass untouched.
 */
@Injectable()
export class FinanceScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const routeKey = routeKeyOf(ctx.getClass(), ctx.getHandler());
    const user = ctx.switchToHttp().getRequest().user as AuthUser | undefined;
    const d = financeDecision(user?.roles ?? [], routeKey);
    if (d.ok) return true;
    if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Bearer token required');
    throw forbidden('FORBIDDEN_FINANCE_SCOPE', 'Insufficient financial permission scope', { financeScope: d.scope, access: d.access, path: d.path });
  }
}
