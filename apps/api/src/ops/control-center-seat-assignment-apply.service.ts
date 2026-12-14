import { Injectable, Optional } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { badRequest, forbidden } from '../common/errors';
import { newId } from '../common/ids';
import { PrismaService } from '../prisma/prisma.service';
import { AuthSessionService } from '../auth/auth-public';
import { ControlCenterJitService } from './control-center-jit.service';
import { invokeMigrationSessionRevocation } from './control-center-migration';
import {
  planSeatAssignmentApply,
  seatAssignmentRowFromPlan,
  type TrustedMaprApproval,
} from './control-center-seat-assignment-apply';

/**
 * FINAL-013: persist structured CC seat assignments under a trusted Passport MAPR approval.
 * Does not write Passport accounts.roles (Passport #59 remains flat-role SoR).
 * Does not touch IdP tables. Does not flip LEGACY_BROAD.
 */
@Injectable()
export class ControlCenterSeatAssignmentApplyService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly sessions?: AuthSessionService,
    @Optional() private readonly jit?: ControlCenterJitService,
  ) {}

  private audit(u: AuthUser, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({
      data: {
        actor: u.sub,
        action,
        resource: 'InternalBackOffice',
        resourceId: resourceId ?? undefined,
        metadata: { roles: u.roles, ...metadata } as object,
      },
    });
  }

  async apply(u: AuthUser, body: Record<string, unknown>) {
    const planned = planSeatAssignmentApply(body ?? {}, {
      approval: body?.maprApproval && typeof body.maprApproval === 'object'
        ? (body.maprApproval as TrustedMaprApproval)
        : null,
      deploymentEnv: typeof body?.deploymentEnv === 'string' ? body.deploymentEnv : undefined,
    });
    if (!planned.ok) {
      await this.audit(u, 'internal.control_center_seat_assignment_apply_denied', planned.code === 'FEATURE_DISABLED' ? null : String(body?.approvalId ?? ''), {
        code: planned.code,
        details: planned.details ?? null,
      });
      if (planned.code === 'FEATURE_DISABLED') {
        throw forbidden(planned.code, planned.message, planned.details);
      }
      throw badRequest(planned.code, planned.message, planned.details);
    }

    const { plan } = planned;
    const existing = await this.prisma.controlCenterSeatAssignmentApplyRun.findUnique({
      where: { approvalId: plan.approvalId },
      include: { assignments: { where: { status: 'ACTIVE' } } },
    });
    if (existing) {
      await this.audit(u, 'internal.control_center_seat_assignment_apply_replay', plan.approvalId, {
        applyRunId: existing.id,
        assignments: existing.assignments.length,
      });
      return {
        status: 'ALREADY_APPLIED' as const,
        approvalId: plan.approvalId,
        mappingsDigest: plan.mappingsDigest,
        policyVersion: plan.policyVersion,
        applyRunId: existing.id,
        assignments: existing.assignments,
        sessionRevocations: [],
        legacyBroadUnchanged: true,
      };
    }

    const applyRunId = newId('kx_csar');
    const rows = plan.assignments.map((a) =>
      seatAssignmentRowFromPlan(a, {
        id: newId('kx_csa'),
        approvalId: plan.approvalId,
        mappingsDigest: plan.mappingsDigest,
        applyRunId,
      }),
    );

    const results = plan.mappings.map((m) => ({
      passportSub: m.passportSub,
      status: 'applied' as const,
      fromRoles: m.fromRoles,
      toRoles: m.toRoles,
      seatCount: plan.assignments.filter((a) => a.passportSub === m.passportSub).length,
    }));

    try {
      await this.prisma.$transaction(async (tx) => {
        // Supersede prior ACTIVE seats for affected subs so apply is a replace-set per person.
        const subs = [...new Set(plan.mappings.map((m) => m.passportSub))];
        if (subs.length) {
          await tx.controlCenterSeatAssignment.updateMany({
            where: { passportSub: { in: subs }, status: 'ACTIVE' },
            data: { status: 'SUPERSEDED' },
          });
        }
        await tx.controlCenterSeatAssignmentApplyRun.create({
          data: {
            id: applyRunId,
            approvalId: plan.approvalId,
            mappingsDigest: plan.mappingsDigest,
            policyVersion: plan.policyVersion,
            actorSub: u.sub,
            status: 'APPLIED',
            results: results as object,
          },
        });
        if (rows.length) {
          await tx.controlCenterSeatAssignment.createMany({ data: rows });
        }
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') {
        const again = await this.prisma.controlCenterSeatAssignmentApplyRun.findUniqueOrThrow({
          where: { approvalId: plan.approvalId },
          include: { assignments: { where: { status: 'ACTIVE' } } },
        });
        return {
          status: 'ALREADY_APPLIED' as const,
          approvalId: plan.approvalId,
          mappingsDigest: plan.mappingsDigest,
          policyVersion: plan.policyVersion,
          applyRunId: again.id,
          assignments: again.assignments,
          sessionRevocations: [],
          legacyBroadUnchanged: true,
        };
      }
      throw e;
    }

    const sessionRevocations = await invokeMigrationSessionRevocation(
      plan.mappings.map((m) => m.passportSub),
      {
        revokeSessions: async (sub) => (this.sessions ? this.sessions.revokeAllForSub(sub) : { count: 0 }),
        revokeJit: async (sub) => {
          if (!this.jit) return { revoked: 0 };
          const revoked = await this.jit.revokeAllForGrantee(u.sub, sub, `mapr seat apply ${plan.approvalId}`);
          return { revoked };
        },
      },
    );

    const saved = await this.prisma.controlCenterSeatAssignment.findMany({
      where: { applyRunId, status: 'ACTIVE' },
      orderBy: [{ passportSub: 'asc' }, { role: 'asc' }],
    });

    await this.audit(u, 'internal.control_center_seat_assignment_applied', plan.approvalId, {
      applyRunId,
      mappingsDigest: plan.mappingsDigest,
      policyVersion: plan.policyVersion,
      assignmentCount: saved.length,
      passportSubs: plan.mappings.map((m) => m.passportSub),
      legacyBroadUnchanged: true,
    });

    return {
      status: 'APPLIED' as const,
      approvalId: plan.approvalId,
      mappingsDigest: plan.mappingsDigest,
      policyVersion: plan.policyVersion,
      applyRunId,
      assignments: saved,
      sessionRevocations,
      legacyBroadUnchanged: true,
      evidence: 'BUILT / FIXTURE_TESTED (FINAL-013): marketplace durable seat rows under trusted MAPR; Passport flat roles remain Passport SoR; IdP tables untouched; LEGACY_BROAD unchanged',
    };
  }

  async listForSub(u: AuthUser, passportSub: string) {
    const sub = String(passportSub ?? '').trim();
    if (!sub) throw badRequest('PASSPORT_SUB_REQUIRED', 'passportSub is required');
    const rows = await this.prisma.controlCenterSeatAssignment.findMany({
      where: { passportSub: sub, status: 'ACTIVE' },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });
    await this.audit(u, 'internal.control_center_seat_assignment_listed', sub, { count: rows.length });
    return { passportSub: sub, assignments: rows };
  }
}
