import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { STEP_UP_ACR, STEP_UP_MAX_AGE_S, isFreshStepUp, type AuthUser } from '@kiorly/platform/common/auth';
import { ApiError, forbidden } from '@kiorly/platform/common/errors';

/**
 * Operation policy registry (deny by default). A role is necessary, never sufficient: partner operations are further scoped by the service to the
 * organisations ops granted to the principal. `stepUp` operations need a fresh MFA step-up. Nothing here is ever granted to AI.
 */
export const STAFF_ROLES = ['finance', 'ops_admin', 'super_admin'];
export const PARTNER_ROLES = ['hospital_partner', 'agency_partner', 'travel_partner'];
const STAFF = STAFF_ROLES;
const PARTNER = PARTNER_ROLES;
const CLINICIAN = ['clinician', 'surgeon', 'doctor'];

export interface RaPolicy { roles: readonly string[]; stepUp?: boolean }
const p = (roles: readonly string[], stepUp = false): RaPolicy => ({ roles, stepUp });

export const RA_POLICIES = {
  'ra.read': p(STAFF),
  'ra.record': p(STAFF),
  'ra.approve': p(STAFF, true),
  'ra.access.grant': p(['ops_admin', 'super_admin'], true),
  'partner.read': p(PARTNER),
  'partner.write': p(PARTNER),
  'partner.approve': p(PARTNER, true),
  'evidence.clinician': p(CLINICIAN),
  'patient.own': p(['patient']),
} satisfies Record<string, RaPolicy>;
export type RaOpName = keyof typeof RA_POLICIES;

const KEY = 'kx:ra-op';
export const RaOp = (op: RaOpName) => SetMetadata(KEY, op);

@Injectable()
export class RaPolicyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(ctx: ExecutionContext): boolean {
    const op = this.reflector.get<RaOpName | undefined>(KEY, ctx.getHandler());
    const policy: RaPolicy | undefined = op ? RA_POLICIES[op] : undefined;
    if (!policy) throw forbidden('RA_OPERATION_UNDECLARED', 'operation has no policy');
    const user = ctx.switchToHttp().getRequest().user as AuthUser | undefined;
    if (!user || !user.roles.some((r) => policy.roles.includes(r))) throw forbidden('RA_ROLE_DENIED', 'role not permitted for this operation');
    if (policy.stepUp && !isFreshStepUp(user)) throw new ApiError(401, 'STEP_UP_REQUIRED', 'This action needs a fresh MFA step-up', { acr: STEP_UP_ACR, maxAgeSeconds: STEP_UP_MAX_AGE_S });
    return true;
  }
}
