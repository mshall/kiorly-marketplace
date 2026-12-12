import { automationPolicy, workflowRuntime } from '@kiorly/engines';
import { DbExecutionStore, StaleExecutionError, type ExecutionDb, type ExecutionRow } from './execution-store';
import { ACTIONS, STALE_FOLLOWUP_WORKFLOW } from './actions';

/** A tiny in-memory stand-in for the two tables, with the same optimistic-version semantics as the SQL. */
function fakeDb() {
  const rows = new Map<string, ExecutionRow & Record<string, unknown>>(); const audit: unknown[] = [];
  const db: ExecutionDb = {
    workflowExecution: {
      findMany: async ({ where }) => {
        const st = (where?.status ?? {}) as { notIn?: string[]; in?: string[] };
        return [...rows.values()].filter((r) => (st.notIn ? !st.notIn.includes(r.status as string) : st.in ? st.in.includes(r.status as string) : true)).map((r) => ({ ...r, body: JSON.parse(JSON.stringify(r.body)) }));
      },
      create: async ({ data }) => { rows.set(data.id as string, { ...(data as object), id: data.id as string, tenantId: data.tenantId as string, triggerKey: data.triggerKey as string, version: 1, body: JSON.parse(JSON.stringify(data.body)) }); },
      updateMany: async ({ where, data }) => { const r = rows.get(where.id as string); if (!r || r.version !== where.version) return { count: 0 }; rows.set(r.id, { ...r, ...(data as object), body: JSON.parse(JSON.stringify(data.body)) } as ExecutionRow & Record<string, unknown>); return { count: 1 }; },
    },
    workflowAuditEvent: { createMany: async ({ data }) => { audit.push(...data); } },
  };
  return { db, rows, audit };
}

function runtime(store: DbExecutionStore, tasks: Map<string, string>) {
  const reg = new automationPolicy.DomainActionRegistry(); ACTIONS.forEach((a) => reg.register(a));
  const handlers = new Map<string, workflowRuntime.ActionHandler>([['ops.task.create', { execute: async (c) => { const id = tasks.get(c.idempotencyKey) ?? `task-${tasks.size + 1}`; tasks.set(c.idempotencyKey, id); return { effectRef: id }; }, reconcile: async (c) => (tasks.has(c.idempotencyKey) ? 'APPLIED' : 'NOT_APPLIED') }]]);
  const rt = new workflowRuntime.WorkflowRuntime({ actions: reg, handlers, store, authorize: () => true, audit: (e) => store.audit(e), now: () => '2026-12-12T08:00:00.000Z', stepTimeoutMs: 500 });
  rt.register(STALE_FOLLOWUP_WORKFLOW as unknown as workflowRuntime.WorkflowDefinition);
  return rt;
}

describe('DbExecutionStore (durable workflow execution)', () => {
  it('a run waiting for approval survives a restart and completes exactly once afterwards', async () => {
    const { db, rows, audit } = fakeDb(); const tasks = new Map<string, string>();
    const s1 = new DbExecutionStore(db); await s1.refresh(); const rt1 = runtime(s1, tasks);
    const st = rt1.start('ops.stale_followup', { eventId: 'ev-1', tenant: 't1', actorId: 'maker', input: { title: 'call back' } });
    if (!st.ok) throw new Error(st.code);
    const waiting = await rt1.advance(st.exec.id, 't1'); await s1.flush();
    expect(waiting.status).toBe('WAITING_APPROVAL'); expect(rows.get(st.exec.id)!.status).toBe('WAITING_APPROVAL'); expect(tasks.size).toBe(0);

    // "restart": a brand new store and runtime over the same database
    const s2 = new DbExecutionStore(db); await s2.refresh(); const rt2 = runtime(s2, tasks);
    const e = rt2.get(st.exec.id, 't1')!; expect(e.status).toBe('WAITING_APPROVAL');
    expect(rt2.approve(e.id, 't1', { id: 'boss', tenant: 't1', permissions: ['automation.approve'], active: true }, e.approval!.paramsHash)).toEqual({ ok: true });
    const done = await rt2.advance(e.id, 't1'); await s2.flush();
    expect(done.status).toBe('COMPLETED'); expect(tasks.size).toBe(1);
    expect(rows.get(e.id)!.status).toBe('COMPLETED'); expect(rows.get(e.id)!.version).toBeGreaterThan(1);
    expect(audit.length).toBeGreaterThan(3);
    // advancing a finished run again does not repeat the effect
    await rt2.advance(e.id, 't1'); expect(tasks.size).toBe(1);
  });

  it('a stale writer is refused, never merged', async () => {
    const { db } = fakeDb(); const tasks = new Map<string, string>();
    const a = new DbExecutionStore(db); const rtA = runtime(a, tasks);
    const st = rtA.start('ops.stale_followup', { eventId: 'ev-2', tenant: 't1', actorId: 'maker', input: { title: 'x' } }); if (!st.ok) throw new Error('start');
    await rtA.advance(st.exec.id, 't1'); await a.flush();
    const b = new DbExecutionStore(db); await b.refresh(); const rtB = runtime(b, tasks);
    await a.refresh(); rtA.pause(st.exec.id, 't1', 'ops1'); await a.flush(); // A moves the row on
    rtB.pause(st.exec.id, 't1', 'ops2'); // B still holds the old version
    await expect(b.flush()).rejects.toBeInstanceOf(StaleExecutionError);
    await b.refresh(); expect(rtB.get(st.exec.id, 't1')!.status).toBe('PAUSED');
  });

  it('tenant isolation holds through the store', async () => {
    const { db } = fakeDb(); const tasks = new Map<string, string>(); const s = new DbExecutionStore(db); const rt = runtime(s, tasks);
    const st = rt.start('ops.stale_followup', { eventId: 'ev-3', tenant: 't1', actorId: 'maker', input: { title: 'x' } }); if (!st.ok) throw new Error('start');
    await s.flush(); await s.refresh();
    expect(rt.get(st.exec.id, 't2')).toBeUndefined(); expect(rt.all('t2')).toHaveLength(0);
  });
});
