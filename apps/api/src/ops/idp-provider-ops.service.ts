import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { forbidden, badRequest } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertGovernedLifecycleTransition,
  IdpLifecycleTransitionError,
  parseLifecycleState,
  type IdpProviderLifecycleState,
  type ProviderLifecycleRecord,
} from './idp-provider-lifecycle';
import {
  hasIdentityProviderPermission,
  IDENTITY_PROVIDER_PERMISSIONS,
  type IdentityProviderPermission,
} from './idp-provider-permissions';
import {
  buildDefaultLifecycleProjection,
  buildIdpProviderOpsHub,
  identityProviderMutationDenial,
  identityProviderOpsDenial,
  permissionForLifecycleTarget,
} from './idp-provider-ops';
import { CAPABILITY_HIGHLIGHTS, buildMultiProviderConfigSummary } from './idp-provider-contract';

/**
 * Process-local lifecycle projection (scaffolding). Not Passport SoR — IDP-08 will persist
 * and probe. Survives only for this API process; sufficient for unit/fixture demos.
 */
const lifecycleStore = new Map<string, ProviderLifecycleRecord>();
const auditStore: Array<Record<string, unknown>> = [];

function ensureSeed(now = new Date()): void {
  if (lifecycleStore.size > 0) return;
  for (const row of buildDefaultLifecycleProjection(now.toISOString())) {
    lifecycleStore.set(row.id, { ...row });
  }
}

@Injectable()
export class IdpProviderOpsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Test helper: reset in-memory projection. */
  static resetProjectionForTests(): void {
    lifecycleStore.clear();
    auditStore.length = 0;
  }

  private assertEnabled(): void {
    const d = identityProviderOpsDenial();
    if (d) throw forbidden(d.code, d.message, { key: d.key, scope: d.scope });
  }

  private assertPerm(u: AuthUser, permission: IdentityProviderPermission): void {
    if (!hasIdentityProviderPermission({ roles: u.roles ?? [] }, permission)) {
      throw forbidden('FORBIDDEN_IDP_PERMISSION', `Missing ${permission}`, {
        permission,
        hint: 'Marketplace/Business super admins do not auto-receive identity.provider.*',
      });
    }
  }

  private async audit(u: AuthUser, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    auditStore.push({ at: new Date().toISOString(), actor: u.sub, action, resourceId, metadata });
    try {
      await this.prisma.auditLog.create({
        data: {
          actor: u.sub,
          action,
          resource: 'identity-providers',
          resourceId: resourceId ?? undefined,
          metadata: metadata as object,
        },
      });
    } catch {
      // Best-effort: local projection still records in-memory for the hub audit stub.
    }
  }

  hub(u: AuthUser) {
    this.assertEnabled();
    this.assertPerm(u, IDENTITY_PROVIDER_PERMISSIONS.READ);
    ensureSeed();
    return buildIdpProviderOpsHub(
      { roles: u.roles ?? [] },
      [...lifecycleStore.values()].sort((a, b) => a.id.localeCompare(b.id)),
    );
  }

  summary(u: AuthUser) {
    this.assertEnabled();
    this.assertPerm(u, IDENTITY_PROVIDER_PERMISSIONS.READ);
    return buildMultiProviderConfigSummary();
  }

  capabilities(u: AuthUser) {
    this.assertEnabled();
    this.assertPerm(u, IDENTITY_PROVIDER_PERMISSIONS.READ);
    return CAPABILITY_HIGHLIGHTS;
  }

  lifecycle(u: AuthUser) {
    this.assertEnabled();
    this.assertPerm(u, IDENTITY_PROVIDER_PERMISSIONS.READ);
    ensureSeed();
    return [...lifecycleStore.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  auditLog(u: AuthUser) {
    this.assertEnabled();
    this.assertPerm(u, IDENTITY_PROVIDER_PERMISSIONS.AUDIT_READ);
    return auditStore.slice(-100);
  }

  /**
   * Propose / apply a governed lifecycle transition (scaffolding).
   * Requires fresh MFA step-up on the route; mutations honour admin-writes kill switch.
   */
  async transition(
    u: AuthUser,
    body: { id?: string; to?: string; note?: string },
  ): Promise<ProviderLifecycleRecord> {
    this.assertEnabled();
    const writeDeny = identityProviderMutationDenial();
    if (writeDeny) {
      throw forbidden(writeDeny.code, writeDeny.message, {
        key: writeDeny.key,
        scope: writeDeny.scope,
        capability: writeDeny.capability,
      });
    }

    ensureSeed();
    const id = String(body.id ?? '').trim();
    if (!id) throw badRequest('IDP_LIFECYCLE_ID_REQUIRED', 'id is required');
    let to: IdpProviderLifecycleState;
    try {
      to = parseLifecycleState(String(body.to ?? ''));
    } catch {
      throw badRequest('IDP_LIFECYCLE_STATE_INVALID', 'to must be a known lifecycle state');
    }

    const row = lifecycleStore.get(id);
    if (!row) throw badRequest('IDP_LIFECYCLE_NOT_FOUND', `Unknown lifecycle id ${id}`);

    this.assertPerm(u, permissionForLifecycleTarget(to));

    try {
      assertGovernedLifecycleTransition({
        from: row.state,
        to,
        actorSub: u.sub,
        makerSub: row.makerSub,
        checkerSub: row.checkerSub,
      });
    } catch (e) {
      if (e instanceof IdpLifecycleTransitionError) {
        throw forbidden(e.code, e.message, { from: e.from, to: e.to });
      }
      throw e;
    }

    const next: ProviderLifecycleRecord = {
      ...row,
      state: to,
      updatedAt: new Date().toISOString(),
      updatedBy: u.sub,
      note: body.note != null ? String(body.note).slice(0, 500) : row.note,
      makerSub: row.makerSub,
      checkerSub: row.checkerSub,
    };

    if (to === 'PENDING_APPROVAL' || to === 'PENDING_VALIDATION' || to === 'ROLLBACK_PENDING') {
      next.makerSub = u.sub;
      if (to === 'PENDING_APPROVAL' || to === 'ROLLBACK_PENDING') next.checkerSub = null;
    }
    if (to === 'APPROVED' || to === 'REJECTED' || to === 'ROLLBACK_IN_PROGRESS') {
      next.checkerSub = u.sub;
    }
    if (to === 'DRAFT' && (row.state === 'REJECTED' || row.state === 'ROLLED_BACK' || row.state === 'VALIDATED')) {
      next.makerSub = null;
      next.checkerSub = null;
    }

    lifecycleStore.set(id, next);
    await this.audit(u, 'identity_providers.lifecycle.transition', id, {
      from: row.state,
      to,
      provider: row.provider,
      revision: row.revision,
      // no secrets / PHI
    });
    return next;
  }
}
