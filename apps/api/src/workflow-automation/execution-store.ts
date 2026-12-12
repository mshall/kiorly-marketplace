import type { workflowRuntime } from '@kiorly/engines';
type AuditEvent = workflowRuntime.AuditEvent; type Execution = workflowRuntime.Execution; type ExecutionStore = workflowRuntime.ExecutionStore;

/** The slice of Prisma this store needs; a fake implements it in unit tests, PrismaService in production. */
export interface ExecutionRow { id: string; tenantId: string; triggerKey: string; version: number; body: unknown }
export interface ExecutionDb {
  workflowExecution: {
    findMany(a: { where?: Record<string, unknown>; take?: number; orderBy?: Record<string, string> }): Promise<ExecutionRow[]>;
    create(a: { data: Record<string, unknown> }): Promise<unknown>;
    updateMany(a: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
  };
  workflowAuditEvent: { createMany(a: { data: Array<Record<string, unknown>> }): Promise<unknown> };
}
const TERMINAL = ['COMPLETED', 'FAILED', 'CANCELLED', 'COMPENSATED', 'KILLED'];

export class StaleExecutionError extends Error { constructor(readonly id: string) { super(`STALE_EXECUTION ${id}: another writer changed it`); } }

/**
 * Synchronous engine port over a database. Reads come from a cache filled by `refresh()`; writes mark the row dirty and `flush()` persists them with an
 * optimistic version check (a stale writer is refused, never merged). The service calls refresh before and flush after every runtime operation, serialised.
 */
export class DbExecutionStore implements ExecutionStore {
  private cache = new Map<string, Execution>(); private versions = new Map<string, number>(); private dirty = new Set<string>();
  private keys = new Map<string, string>(); private auditBuf: AuditEvent[] = [];
  constructor(private readonly db: ExecutionDb) {}

  get(id: string) { const e = this.cache.get(id); return e ? (JSON.parse(JSON.stringify(e)) as Execution) : undefined; }
  put(e: Execution) { this.cache.set(e.id, JSON.parse(JSON.stringify(e))); this.dirty.add(e.id); }
  list() { return [...this.cache.values()].map((e) => JSON.parse(JSON.stringify(e)) as Execution); }
  audit(e: AuditEvent) { this.auditBuf.push(e); }
  /** The service records which trigger started an execution so a restart cannot start it twice (unique per tenant, workflow, trigger). */
  setTriggerKey(execId: string, key: string) { this.keys.set(execId, key); }

  async refresh(): Promise<void> {
    const live = await this.db.workflowExecution.findMany({ where: { status: { notIn: TERMINAL } }, take: 5000 });
    const recent = await this.db.workflowExecution.findMany({ where: { status: { in: TERMINAL } }, orderBy: { updatedAt: 'desc' }, take: 500 });
    for (const r of [...live, ...recent]) {
      if (this.dirty.has(r.id)) continue;
      if ((this.versions.get(r.id) ?? 0) >= r.version && this.cache.has(r.id)) continue;
      this.cache.set(r.id, r.body as Execution); this.versions.set(r.id, r.version);
    }
  }

  async flush(): Promise<void> {
    const failures: string[] = [];
    for (const id of [...this.dirty]) {
      const e = this.cache.get(id)!; const v = this.versions.get(id);
      const cols = { tenantId: e.tenant, product: e.product, workflowId: e.workflowId, status: e.status, wakeAt: e.wakeAt ? new Date(e.wakeAt) : null, body: e };
      if (v === undefined) {
        await this.db.workflowExecution.create({ data: { id, ...cols, triggerKey: this.keys.get(id) ?? id, version: 1 } });
        this.versions.set(id, 1);
      } else {
        const r = await this.db.workflowExecution.updateMany({ where: { id, version: v }, data: { ...cols, version: v + 1 } });
        if (r.count !== 1) { this.cache.delete(id); this.versions.delete(id); failures.push(id); } else this.versions.set(id, v + 1);
      }
      this.dirty.delete(id);
    }
    if (this.auditBuf.length) {
      const rows = this.auditBuf.splice(0).map((a) => ({ execId: a.execId, tenantId: a.tenant, type: a.type, at: new Date(a.at), body: a }));
      await this.db.workflowAuditEvent.createMany({ data: rows });
    }
    if (failures.length) throw new StaleExecutionError(failures.join(','));
  }
}
