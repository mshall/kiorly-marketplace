import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Agency authorization is MEMBERSHIP of the agency named in the path, never a token role: every agency route declares which agency roles may use it,
 * the guard refuses undeclared handlers, and every query behind it filters by that agency id. A stranger gets 404 (existence is not revealed).
 */
export const AGENCY_ROLES = ['OWNER', 'ADMIN', 'SALES', 'COORDINATOR', 'OPERATIONS', 'TRAVEL', 'DISPATCH', 'FINANCE', 'SUPPORT', 'DRIVER'] as const;
export type AgencyRole = (typeof AGENCY_ROLES)[number];

export const MANAGE: readonly AgencyRole[] = ['OWNER', 'ADMIN'];
export const SALES: readonly AgencyRole[] = ['OWNER', 'ADMIN', 'SALES', 'COORDINATOR', 'SUPPORT'];
export const OPERATE: readonly AgencyRole[] = ['OWNER', 'ADMIN', 'COORDINATOR', 'OPERATIONS', 'TRAVEL'];
export const DISPATCHERS: readonly AgencyRole[] = [...OPERATE, 'DISPATCH'];
export const MONEY: readonly AgencyRole[] = ['OWNER', 'ADMIN', 'FINANCE', 'OPERATIONS'];
export const OFFICE: readonly AgencyRole[] = ['OWNER', 'ADMIN', 'SALES', 'COORDINATOR', 'OPERATIONS', 'TRAVEL', 'DISPATCH', 'FINANCE', 'SUPPORT'];
export const DRIVERS: readonly AgencyRole[] = ['DRIVER'];

export const AGENCY_ROLES_KEY = 'kx:agency-roles';
export const AgencyRolesAllowed = (roles: readonly AgencyRole[]) => SetMetadata(AGENCY_ROLES_KEY, roles);

@Injectable()
export class AgencyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const allowed = this.reflector.get<readonly AgencyRole[] | undefined>(AGENCY_ROLES_KEY, ctx.getHandler());
    if (!allowed) throw forbidden('AGENCY_OPERATION_UNDECLARED', 'operation has no policy');
    const req = ctx.switchToHttp().getRequest();
    const user = req.user as AuthUser | undefined;
    const agencyId = String(req.params?.agencyId ?? '');
    const member = user && agencyId ? await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId, sub: user.sub } } }) : null;
    if (!member?.active) throw notFound('AGENCY_NOT_FOUND', 'Agency not found');
    if (!allowed.includes(member.role as AgencyRole)) throw forbidden('AGENCY_ROLE_DENIED', 'your agency role does not allow this');
    const agency = await this.prisma.travelAgency.findUnique({ where: { id: agencyId }, select: { entitlementRevokedAt: true } });
    if (agency?.entitlementRevokedAt) throw forbidden('AGENCY_ENTITLEMENT_REVOKED', 'this company no longer has access to the software');
    req.agencyRole = member.role;
    return true;
  }
}
