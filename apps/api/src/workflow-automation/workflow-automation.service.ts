import { cfg } from '@kiorly/platform/common/config';
import { Injectable, Logger, NotFoundException, BadRequestException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { automationPolicy, automationStudio, workflowRuntime } from '@kiorly/engines';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AuthUser } from '@kiorly/platform/common/auth';
import { DbExecutionStore, type ExecutionDb } from './execution-store';
import { ACTIONS, STALE_FOLLOWUP_TEMPLATE, STALE_FOLLOWUP_WORKFLOW } from './actions';

export const WORKFLOW_FLAG = 'kiorly.workflow_automation';
const MARKET = 'EG';
const REVIEW_ROLES = ['template-reviewer', 'security', 'clinical', 'finance'] as const;
type ReviewRole = (typeof REVIEW_ROLES)[number];

/** Runs the shared V5.1 workflow runtime inside the marketplace with database persistence. Everything is behind the OFF flag `kiorly.workflow_automation`; reads of the control surface still work so ops can see why it is off. */
@Injectable()
export class WorkflowAutomationService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null; private readonly log = new Logger('workflow-automation');
  private store: DbExecutionStore; private rt!: workflowRuntime.WorkflowRuntime; private catalogue!: automationStudio.TemplateCatalogue;
  private switches = workflowRuntime.newSwitches(); private ready: Promise<void> | null = null; private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService) { this.store = new DbExecutionStore(prisma as unknown as ExecutionDb); }

  /** Timers and recovery: wake due timers and resume interrupted runs every minute. A no-op while the flag is OFF; off when jobs are disabled by configuration. */
  onModuleInit() { if (!cfg().jobsEnabled) return; this.timer = setInterval(() => void this.tick().catch((e) => this.log.warn(`tick failed: ${(e as Error).message}`)), 60_000); this.timer.unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async enabled(): Promise<boolean> { return this.flags.isEnabled(WORKFLOW_FLAG, { market: MARKET }).catch(() => false); }
  private async assertOn() { await this.flags.assertEnabled(WORKFLOW_FLAG, { market: MARKET }); }

  private init(): Promise<void> {
    return (this.ready ??= (async () => {
      const reg = new automationPolicy.DomainActionRegistry(); ACTIONS.forEach((a) => reg.register(a));
      const handlers = new Map<string, workflowRuntime.ActionHandler>([
        ['ops.task.create', {
          execute: async (c) => {
            try { const t = await this.prisma.workflowOpsTask.create({ data: { tenantId: c.tenant, title: String(c.params.title ?? '').slice(0, 200), idempotencyKey: c.idempotencyKey, executionId: c.execId } }); return { effectRef: t.id }; }
            catch { const t = await this.prisma.workflowOpsTask.findUnique({ where: { idempotencyKey: c.idempotencyKey } }); if (t) return { effectRef: t.id }; throw new Error('TASK_CREATE_FAILED'); }
          },
          reconcile: async (c) => ((await this.prisma.workflowOpsTask.findUnique({ where: { idempotencyKey: c.idempotencyKey } })) ? 'APPLIED' : 'NOT_APPLIED'),
          compensate: async (c) => { await this.prisma.workflowOpsTask.updateMany({ where: { id: c.effectRef, tenantId: c.tenant, cancelledAt: null }, data: { cancelledAt: new Date() } }); },
        }],
        ['ops.task.cancel', { execute: async (c) => { await this.prisma.workflowOpsTask.updateMany({ where: { id: String(c.params.taskId), tenantId: c.tenant, cancelledAt: null }, data: { cancelledAt: new Date() } }); return { effectRef: String(c.params.taskId) }; } }],
      ]);
      this.rt = new workflowRuntime.WorkflowRuntime({
        actions: reg, handlers, store: this.store, switches: this.switches,
        authorize: async ({ action }) => (await this.enabled()) && ACTIONS.some((a) => a.id === action.id),
        audit: (e) => this.store.audit(e), now: () => new Date().toISOString(), stepTimeoutMs: 8000,
      });
      this.rt.register({ ...STALE_FOLLOWUP_WORKFLOW, lifecycle: 'DRAFT' } as workflowRuntime.WorkflowDefinition);
      this.catalogue = new automationStudio.TemplateCatalogue(() => 'DRAFT');
      this.catalogue.add(STALE_FOLLOWUP_TEMPLATE);
      const rows = await this.prisma.workflowTemplateRecord.findMany({});
      for (const r of rows) {
        const b = r.body as { lifecycle?: automationStudio.AutomationTemplate['lifecycle']; reviews?: automationStudio.AutomationTemplate['reviews']; publishedBy?: string | null; switches?: { global: boolean; tenants: string[]; products: string[]; workflows: string[] } };
        if (r.key === 'switches' && b.switches) { this.switches.global = b.switches.global; b.switches.tenants.forEach((x) => this.switches.tenants.add(x)); b.switches.products.forEach((x) => this.switches.products.add(x)); b.switches.workflows.forEach((x) => this.switches.workflows.add(x)); continue; }
        const [id, v] = r.key.split('@'); const t = this.catalogue.get(id!, Number(v)); if (t && b.lifecycle) { t.lifecycle = b.lifecycle; t.reviews = b.reviews ?? []; t.publishedBy = b.publishedBy ?? null; }
      }
      this.syncDefinitionLifecycles();
    })());
  }
  private syncDefinitionLifecycles() {
    for (const t of this.catalogue.list()) { try { this.rt.setLifecycle(t.workflowId, 1, t.lifecycle === 'ACTIVE' ? 'ACTIVE' : t.lifecycle === 'PAUSED' ? 'PAUSED' : 'DRAFT'); } catch { /* definition not registered */ } }
  }
  /** One operation at a time per process: refresh from the database, run, persist. A concurrent writer in another process is refused by the row version, not merged. */
  private exclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = async () => { await this.init(); await this.store.refresh(); try { return await fn(); } finally { await this.store.flush(); } };
    const p = this.chain.then(run, run); this.chain = p.catch(() => undefined); return p;
  }
  private async saveSwitches() {
    const body = { switches: { global: this.switches.global, tenants: [...this.switches.tenants], products: [...this.switches.products], workflows: [...this.switches.workflows] } };
    await this.prisma.workflowTemplateRecord.upsert({ where: { key: 'switches' }, create: { key: 'switches', body }, update: { body } });
  }
  private async saveTemplate(t: automationStudio.AutomationTemplate) {
    const body = { lifecycle: t.lifecycle, reviews: t.reviews, publishedBy: t.publishedBy }; const key = `${t.id}@${t.version}`;
    await this.prisma.workflowTemplateRecord.upsert({ where: { key }, create: { key, body }, update: { body } });
  }

  // ---- control surface (read) ----
  async status() {
    const on = await this.enabled();
    return this.exclusive(() => ({ enabled: on, flag: WORKFLOW_FLAG, switches: { global: this.switches.global, tenants: [...this.switches.tenants], products: [...this.switches.products], workflows: [...this.switches.workflows] }, actions: ACTIONS.map((a) => ({ id: a.id, risk: a.risk, maxAuthority: a.maxAuthority, requiresApproval: a.requiresApproval })), taxBoundary: 'PROHIBITED_BY_FOUNDER_POLICY', valueResults: 'NOT_MEASURED' }));
  }
  templates() { return this.exclusive(() => ({ counts: automationStudio.catalogueCounts(this.catalogue.list()), templates: this.catalogue.list().map((t) => ({ id: t.id, version: t.version, name: t.name, product: t.product, riskTier: t.riskTier, lifecycle: t.lifecycle, qualification: t.qualification, requiredReviews: automationStudio.requiredReviews(t), reviews: t.reviews, authorId: t.authorId, workflowId: t.workflowId, executableActions: t.executableActions })) })); }
  executions(tenant: string) { return this.exclusive(() => this.rt.all(tenant).map((e) => ({ id: e.id, workflowId: e.workflowId, workflowVersion: e.workflowVersion, status: e.status, dryRun: e.dryRun, startedBy: e.startedBy, startedAt: e.startedAt, cursor: e.cursor, failure: e.failure, approval: e.approval, wouldHave: e.wouldHave, effects: e.effects }))); }
  orgCenter(tenant: string) { return this.exclusive(() => automationStudio.orgCenter(tenant, this.rt.all(tenant))); }
  platformCenter() { return this.exclusive(() => automationStudio.platformCenter(this.rt.all(), this.switches)); }

  // ---- Studio: template lifecycle (writes need the flag) ----
  async review(u: AuthUser, key: string, role: string) {
    await this.assertOn(); if (!REVIEW_ROLES.includes(role as ReviewRole)) throw new BadRequestException('UNKNOWN_REVIEW_ROLE');
    return this.exclusive(async () => { const [id, v] = key.split('@'); const g = this.catalogue.review(id!, Number(v), role as ReviewRole, u.sub, new Date().toISOString()); if (g.ok) await this.saveTemplate(this.catalogue.get(id!, Number(v))!); return g; });
  }
  async move(u: AuthUser, key: string, to: string) {
    await this.assertOn();
    return this.exclusive(async () => {
      const [id, v] = key.split('@'); const t = this.catalogue.get(id!, Number(v)); if (!t) throw new NotFoundException('UNKNOWN_TEMPLATE');
      const issues = this.rt.validateDefinition(STALE_FOLLOWUP_WORKFLOW as unknown as workflowRuntime.WorkflowDefinition);
      const g = this.catalogue.move(id!, Number(v), to as automationStudio.AutomationTemplate['lifecycle'], u.sub, { validated: issues.length === 0, testedOk: await this.dryRunPasses(t.workflowId) });
      if (g.ok) { await this.saveTemplate(t); this.syncDefinitionLifecycles(); }
      return g;
    });
  }
  /** TESTED needs a dry run with no side effects (the evidence the Studio demands); here the runtime proves it on the spot against a throwaway tenant. */
  private async dryRunPasses(workflowId: string): Promise<boolean> {
    try {
      this.rt.setLifecycle(workflowId, 1, 'ACTIVE');
      const s = this.rt.start(workflowId, { eventId: `dry-${Date.now()}`, tenant: '__dryrun__', actorId: 'studio', input: { title: 'dry run' }, dryRun: true });
      if (!s.ok) return false; const e = await this.rt.advance(s.exec.id, '__dryrun__'); return e.status === 'COMPLETED' && e.effects.length === 0;
    } finally { this.syncDefinitionLifecycles(); }
  }

  // ---- runs ----
  async start(u: AuthUser, tenant: string, workflowId: string, eventId: string, title: string, dryRun: boolean) {
    await this.assertOn();
    return this.exclusive(async () => {
      const triggerKey = `${eventId}`;
      const dup = await this.prisma.workflowExecution.findFirst({ where: { tenantId: tenant, workflowId, triggerKey } });
      if (dup) return { ok: false as const, code: 'DUPLICATE_TRIGGER', detail: eventId };
      const s = this.rt.start(workflowId, { eventId, tenant, actorId: u.sub, input: { title }, dryRun });
      if (!s.ok) return s;
      this.store.setTriggerKey(s.exec.id, triggerKey);
      const e = await this.rt.advance(s.exec.id, tenant);
      return { ok: true as const, id: e.id, status: e.status };
    });
  }
  async approve(u: AuthUser, tenant: string, id: string) {
    await this.assertOn();
    return this.exclusive(async () => {
      const e = this.rt.get(id, tenant); if (!e?.approval) throw new NotFoundException('NOT_WAITING_FOR_APPROVAL');
      const r = this.rt.approve(id, tenant, { id: u.sub, tenant, permissions: ['automation.approve'], active: true }, e.approval.paramsHash);
      if (!r.ok) return r; const after = await this.rt.advance(id, tenant); return { ok: true as const, status: after.status };
    });
  }
  async pauseOrKill(u: AuthUser, scope: 'global' | 'tenant' | 'workflow', ref: string | undefined, on: boolean) {
    return this.exclusive(async () => {
      if (scope === 'global') { if (on) this.rt.killAll(u.sub); this.switches.global = !on; }
      else if (scope === 'tenant' && ref) { on ? this.switches.tenants.add(ref) : this.switches.tenants.delete(ref); }
      else if (scope === 'workflow' && ref) { on ? this.switches.workflows.add(ref) : this.switches.workflows.delete(ref); }
      else throw new BadRequestException('REF_REQUIRED');
      await this.saveSwitches(); return { ok: true };
    });
  }
  /** Called by the timer job: wakes due timers and resumes interrupted runs. No-op while the flag is off. */
  async tick() { if (!(await this.enabled())) return { woken: 0, recovered: 0 }; return this.exclusive(async () => { const w = this.rt.tick(); const r = await this.rt.recover(); return { woken: w.length, recovered: r.length }; }); }
}
