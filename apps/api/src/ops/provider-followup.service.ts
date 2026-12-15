/**
 * R10-20 — Automated provider follow-ups (internal tasks + approved notifications only).
 */
import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import { newId } from '../common/ids';
import { DEFAULT_MARKET } from '../market/market-core-public';
import { Prisma } from '../prisma/generated/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  DEFAULT_FOLLOWUP_RULE_SEEDS,
  FOLLOWUP_APPROVE_ROLES,
  FOLLOWUP_READ_ROLES,
  FOLLOWUP_WRITE_ROLES,
  buildIdempotencyKey,
  inCooldown,
  planFollowupRule,
  providerFollowupAutomationDenial,
  triggerMatches,
  type FollowupEvalFacts,
  type FollowupTriggerKind,
} from './provider-followup';

@Injectable()
export class ProviderFollowupService {
  constructor(private readonly prisma: PrismaService) {}

  private assertEnabled() {
    const d = providerFollowupAutomationDenial();
    if (d) throw forbidden(d.code, d.message, { key: d.key, scope: d.scope });
  }

  private caps(u: AuthUser, roles: readonly string[], capability: string) {
    if (!u.roles.some((r) => roles.includes(r))) {
      throw forbidden('FORBIDDEN_ROLE', 'Insufficient role for provider follow-up automation', { capability });
    }
  }

  private audit(u: AuthUser | { sub: string }, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({
      data: {
        actor: u.sub,
        action,
        resource: 'provider-followup',
        resourceId: resourceId ?? undefined,
        metadata: metadata as object,
      },
    });
  }

  private ruleView(row: {
    id: string;
    key: string;
    triggerKind: string;
    title: string;
    enabled: boolean;
    paused: boolean;
    scope: unknown;
    conditions: unknown;
    cooldownHours: number;
    dedupeKeyTemplate: string;
    requiresApproval: boolean;
    actionKind: string;
    allowFinancialMutation: boolean;
    allowExternalMessaging: boolean;
    createdBy: string;
    updatedBy: string;
    revision: number;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      key: row.key,
      triggerKind: row.triggerKind,
      title: row.title,
      enabled: row.enabled,
      paused: row.paused,
      scope: row.scope,
      conditions: row.conditions,
      cooldownHours: row.cooldownHours,
      dedupeKeyTemplate: row.dedupeKeyTemplate,
      requiresApproval: row.requiresApproval,
      actionKind: row.actionKind,
      allowFinancialMutation: false,
      allowExternalMessaging: false,
      createdBy: row.createdBy,
      updatedBy: row.updatedBy,
      revision: row.revision,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      guards: {
        noLiveExternalMessaging: true,
        noAutoDiscountOrSuspend: true,
        noFinancialMutationWithoutAuthorization: true,
      },
    };
  }

  private runView(row: {
    id: string;
    ruleId: string;
    triggerKind: string;
    targetRef: string;
    targetKind: string;
    idempotencyKey: string;
    status: string;
    skipReason: string | null;
    taskId: string | null;
    notificationDraftId: string | null;
    approvedBy: string | null;
    approvedAt: Date | null;
    executedAt: Date | null;
    metadata: unknown;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      ruleId: row.ruleId,
      triggerKind: row.triggerKind,
      targetRef: row.targetRef,
      targetKind: row.targetKind,
      idempotencyKey: row.idempotencyKey,
      status: row.status,
      skipReason: row.skipReason,
      taskId: row.taskId,
      notificationDraftId: row.notificationDraftId,
      approvedBy: row.approvedBy,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      executedAt: row.executedAt?.toISOString() ?? null,
      metadata: row.metadata,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listRules(u: AuthUser) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_READ_ROLES, 'read');
    const rows = await this.prisma.growthProviderFollowUpRule.findMany({ orderBy: { key: 'asc' }, take: 200 });
    return { enabled: true, items: rows.map((r) => this.ruleView(r)) };
  }

  async seedDefaults(u: AuthUser) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_WRITE_ROLES, 'write');
    const created: string[] = [];
    for (const seed of DEFAULT_FOLLOWUP_RULE_SEEDS) {
      const planned = planFollowupRule(seed);
      if (!planned.ok) continue;
      const existing = await this.prisma.growthProviderFollowUpRule.findUnique({ where: { key: planned.rule.key } });
      if (existing) continue;
      const id = newId('kx_gpf');
      await this.prisma.growthProviderFollowUpRule.create({
        data: this.ruleCreateData(id, planned.rule, u.sub),
      });
      created.push(planned.rule.key);
    }
    await this.audit(u, 'provider_followup.rules_seeded', null, { created });
    return { created, note: 'Rules seeded disabled; enable individually after review' };
  }

  async upsertRule(u: AuthUser, body: Record<string, unknown>) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_WRITE_ROLES, 'write');
    const planned = planFollowupRule({
      key: String(body.key ?? ''),
      triggerKind: String(body.triggerKind ?? '') as FollowupTriggerKind,
      title: String(body.title ?? ''),
      enabled: body.enabled === true,
      paused: body.paused === true,
      scope: typeof body.scope === 'object' && body.scope ? (body.scope as Record<string, unknown>) : {},
      conditions: typeof body.conditions === 'object' && body.conditions ? (body.conditions as Record<string, unknown>) : {},
      cooldownHours: typeof body.cooldownHours === 'number' ? body.cooldownHours : undefined,
      dedupeKeyTemplate: typeof body.dedupeKeyTemplate === 'string' ? body.dedupeKeyTemplate : undefined,
      requiresApproval: body.requiresApproval !== false,
      actionKind: (typeof body.actionKind === 'string' ? body.actionKind : 'INTERNAL_TASK') as 'INTERNAL_TASK' | 'APPROVED_NOTIFICATION',
      allowFinancialMutation: body.allowFinancialMutation === true,
      allowExternalMessaging: body.allowExternalMessaging === true,
    });
    if (!planned.ok) throw badRequest(planned.code, planned.message);

    const existing = await this.prisma.growthProviderFollowUpRule.findUnique({ where: { key: planned.rule.key } });
    if (existing) {
      const row = await this.prisma.growthProviderFollowUpRule.update({
        where: { id: existing.id },
        data: {
          ...this.ruleWriteFields(planned.rule),
          updatedBy: u.sub,
          revision: { increment: 1 },
        },
      });
      await this.audit(u, 'provider_followup.rule_updated', row.id, { key: row.key, enabled: row.enabled });
      return this.ruleView(row);
    }
    const id = newId('kx_gpf');
    const row = await this.prisma.growthProviderFollowUpRule.create({
      data: this.ruleCreateData(id, planned.rule, u.sub),
    });
    await this.audit(u, 'provider_followup.rule_created', id, { key: row.key });
    return this.ruleView(row);
  }

  private ruleWriteFields(rule: {
    key: string;
    triggerKind: string;
    title: string;
    enabled: boolean;
    paused: boolean;
    scope: Record<string, unknown>;
    conditions: Record<string, unknown>;
    cooldownHours: number;
    dedupeKeyTemplate: string;
    requiresApproval: boolean;
    actionKind: string;
    allowFinancialMutation: boolean;
    allowExternalMessaging: boolean;
  }) {
    return {
      key: rule.key,
      triggerKind: rule.triggerKind,
      title: rule.title,
      enabled: rule.enabled,
      paused: rule.paused,
      scope: rule.scope as unknown as Prisma.InputJsonValue,
      conditions: rule.conditions as unknown as Prisma.InputJsonValue,
      cooldownHours: rule.cooldownHours,
      dedupeKeyTemplate: rule.dedupeKeyTemplate,
      requiresApproval: rule.requiresApproval,
      actionKind: rule.actionKind,
      allowFinancialMutation: false,
      allowExternalMessaging: false,
    };
  }

  private ruleCreateData(
    id: string,
    rule: Parameters<ProviderFollowupService['ruleWriteFields']>[0],
    actor: string,
  ) {
    return {
      id,
      ...this.ruleWriteFields(rule),
      createdBy: actor,
      updatedBy: actor,
    };
  }

  async setEnabled(u: AuthUser, id: string, enabled: boolean) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_WRITE_ROLES, 'write');
    try {
      const row = await this.prisma.growthProviderFollowUpRule.update({
        where: { id },
        data: { enabled, updatedBy: u.sub, revision: { increment: 1 } },
      });
      await this.audit(u, enabled ? 'provider_followup.rule_enabled' : 'provider_followup.rule_disabled', id, {
        key: row.key,
      });
      return this.ruleView(row);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2025') throw notFound('RULE_NOT_FOUND', 'Follow-up rule not found');
      throw e;
    }
  }

  async setPaused(u: AuthUser, id: string, paused: boolean) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_WRITE_ROLES, 'write');
    try {
      const row = await this.prisma.growthProviderFollowUpRule.update({
        where: { id },
        data: { paused, updatedBy: u.sub, revision: { increment: 1 } },
      });
      await this.audit(u, paused ? 'provider_followup.rule_paused' : 'provider_followup.rule_resumed', id, {
        key: row.key,
      });
      return this.ruleView(row);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2025') throw notFound('RULE_NOT_FOUND', 'Follow-up rule not found');
      throw e;
    }
  }

  async listRuns(u: AuthUser, q: Record<string, string> = {}) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_READ_ROLES, 'read');
    const where: Record<string, unknown> = {};
    if (q.status) where.status = q.status.toUpperCase();
    if (q.triggerKind) where.triggerKind = q.triggerKind.toUpperCase();
    if (q.targetRef) where.targetRef = q.targetRef;
    const rows = await this.prisma.growthProviderFollowUpRun.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(q.take ?? 100) || 100, 1), 200),
    });
    return { enabled: true, items: rows.map((r) => this.runView(r)) };
  }

  /**
   * Evaluate one target against enabled rules. Creates PENDING_APPROVAL / EXECUTED runs with idempotency.
   * Never sends live external messages; never mutates financial state.
   */
  async evaluateTarget(
    u: AuthUser,
    input: {
      targetRef: string;
      targetKind?: 'ORG' | 'PROSPECT';
      market?: string;
      facts: FollowupEvalFacts;
    },
    now = new Date(),
  ) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_WRITE_ROLES, 'write');
    const targetRef = input.targetRef?.trim();
    if (!targetRef || targetRef.length > 80) throw badRequest('TARGET_INVALID', 'targetRef is required');
    const targetKind = input.targetKind ?? 'ORG';
    const market = (input.market ?? DEFAULT_MARKET).toUpperCase();
    const rules = await this.prisma.growthProviderFollowUpRule.findMany({
      where: { enabled: true, paused: false },
    });
    const day = now.toISOString().slice(0, 10);
    const results: Array<Record<string, unknown>> = [];

    for (const rule of rules) {
      const match = triggerMatches(
        rule.triggerKind as FollowupTriggerKind,
        input.facts,
        now,
        (rule.conditions ?? {}) as Record<string, unknown>,
      );
      if (!match.match) {
        results.push({ ruleKey: rule.key, status: 'SKIPPED', skipReason: match.reason });
        continue;
      }
      const idempotencyKey = buildIdempotencyKey(rule.dedupeKeyTemplate, rule.triggerKind, targetRef, day);
      const existing = await this.prisma.growthProviderFollowUpRun.findUnique({ where: { idempotencyKey } });
      if (existing) {
        results.push({ ruleKey: rule.key, status: 'DEDUPED', runId: existing.id, existingStatus: existing.status });
        continue;
      }
      const last = await this.prisma.growthProviderFollowUpRun.findFirst({
        where: { ruleId: rule.id, targetRef, status: { in: ['EXECUTED', 'APPROVED', 'PENDING_APPROVAL'] } },
        orderBy: { createdAt: 'desc' },
      });
      if (inCooldown(last?.createdAt, rule.cooldownHours, now)) {
        results.push({ ruleKey: rule.key, status: 'SKIPPED', skipReason: 'COOLDOWN' });
        continue;
      }

      const runId = newId('kx_gfr');
      const status = rule.requiresApproval ? 'PENDING_APPROVAL' : 'APPROVED';
      const run = await this.prisma.growthProviderFollowUpRun.create({
        data: {
          id: runId,
          ruleId: rule.id,
          triggerKind: rule.triggerKind,
          targetRef,
          targetKind,
          idempotencyKey,
          status,
          metadata: { market, matchReason: match.reason, actionKind: rule.actionKind } as unknown as Prisma.InputJsonValue,
          approvedBy: status === 'APPROVED' ? u.sub : null,
          approvedAt: status === 'APPROVED' ? now : null,
        },
      });
      await this.audit(u, 'provider_followup.run_created', runId, {
        ruleKey: rule.key,
        triggerKind: rule.triggerKind,
        targetRef,
        status,
      });

      if (status === 'APPROVED') {
        const executed = await this.executeRunInternal(u, run.id, rule, market, now);
        results.push({ ruleKey: rule.key, status: executed.status, runId: executed.id, taskId: executed.taskId });
      } else {
        results.push({ ruleKey: rule.key, status: run.status, runId: run.id });
      }
    }

    return {
      targetRef,
      targetKind,
      results,
      guards: {
        noLiveExternalMessaging: true,
        noAutoDiscountOrSuspend: true,
        noFinancialMutationWithoutAuthorization: true,
      },
    };
  }

  async approve(u: AuthUser, runId: string, now = new Date()) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_APPROVE_ROLES, 'approve');
    const run = await this.prisma.growthProviderFollowUpRun.findUnique({ where: { id: runId } });
    if (!run) throw notFound('RUN_NOT_FOUND', 'Follow-up run not found');
    if (run.status !== 'PENDING_APPROVAL') throw conflict('RUN_NOT_PENDING', `Run is ${run.status}`);
    const rule = await this.prisma.growthProviderFollowUpRule.findUnique({ where: { id: run.ruleId } });
    if (!rule) throw notFound('RULE_NOT_FOUND', 'Follow-up rule not found');
    if (rule.paused || !rule.enabled) throw conflict('RULE_INACTIVE', 'Rule is paused or disabled');

    await this.prisma.growthProviderFollowUpRun.update({
      where: { id: runId },
      data: { status: 'APPROVED', approvedBy: u.sub, approvedAt: now },
    });
    await this.audit(u, 'provider_followup.run_approved', runId, { triggerKind: run.triggerKind });
    const market = String((run.metadata as { market?: string } | null)?.market ?? DEFAULT_MARKET);
    return this.executeRunInternal(u, runId, rule, market, now);
  }

  async cancel(u: AuthUser, runId: string) {
    this.assertEnabled();
    this.caps(u, FOLLOWUP_WRITE_ROLES, 'write');
    const run = await this.prisma.growthProviderFollowUpRun.findUnique({ where: { id: runId } });
    if (!run) throw notFound('RUN_NOT_FOUND', 'Follow-up run not found');
    if (!['PENDING_APPROVAL', 'APPROVED'].includes(run.status)) {
      throw conflict('RUN_NOT_CANCELLABLE', `Run is ${run.status}`);
    }
    const out = await this.prisma.growthProviderFollowUpRun.update({
      where: { id: runId },
      data: { status: 'CANCELLED' },
    });
    await this.audit(u, 'provider_followup.run_cancelled', runId, {});
    return this.runView(out);
  }

  private async executeRunInternal(
    u: AuthUser | { sub: string },
    runId: string,
    rule: {
      id: string;
      title: string;
      actionKind: string;
      triggerKind: string;
      allowExternalMessaging: boolean;
      allowFinancialMutation: boolean;
    },
    market: string,
    now: Date,
  ) {
    if (rule.allowFinancialMutation || rule.allowExternalMessaging) {
      const failed = await this.prisma.growthProviderFollowUpRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          skipReason: 'FORBIDDEN_ACTION_GUARD',
        },
      });
      return this.runView(failed);
    }

    const run = await this.prisma.growthProviderFollowUpRun.findUniqueOrThrow({ where: { id: runId } });
    let taskId: string | null = run.taskId;
    let notificationDraftId: string | null = run.notificationDraftId;

    if (rule.actionKind === 'INTERNAL_TASK') {
      const task = await this.prisma.customerSuccessTask.create({
        data: {
          id: newId('kx_cst'),
          orgRef: run.targetKind === 'ORG' ? run.targetRef : `prospect:${run.targetRef}`,
          market,
          kind: 'TASK',
          category: 'ACTIVATION',
          title: rule.title.slice(0, 160),
          priority: 'NORMAL',
          escalationLevel: 0,
          createdBy: u.sub,
          updatedBy: u.sub,
          dueAt: new Date(now.getTime() + 72 * 3_600_000),
        },
      });
      taskId = task.id;
    } else if (rule.actionKind === 'APPROVED_NOTIFICATION') {
      // Draft only — no live messaging adapter call.
      notificationDraftId = newId('kx_nfd');
    }

    const out = await this.prisma.growthProviderFollowUpRun.update({
      where: { id: runId },
      data: {
        status: 'EXECUTED',
        taskId,
        notificationDraftId,
        executedAt: now,
        metadata: {
          ...((run.metadata as object) ?? {}),
          executedAction: rule.actionKind,
          liveExternalMessaging: false,
          financialMutation: false,
        } as unknown as Prisma.InputJsonValue,
      },
    });
    await this.audit(u, 'provider_followup.run_executed', runId, {
      actionKind: rule.actionKind,
      taskId,
      notificationDraftId,
    });
    return this.runView(out);
  }
}
