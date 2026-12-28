import { Client } from 'pg';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AuditIntegrityService } from '@kiorly/platform/ops/audit-integrity.service';
import { AuditDeliveryRig, type RelayInstance } from '@kiorly/platform/audit-outbox/audit-delivery.testutil';
import { AUDIT_RECORDED_EVENT, AuditChainOwner, auditDrainProducer, type AuditChainDb } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { writeFileSync } from 'node:fs';
import { adminUrl } from './db-url';

/**
 * CP-13b / P12-20 (Marketplace shape): kill the audit OWNER mid-run, restart it, replay, then check the chain.
 * Evidence class of what runs here: FIXTURE_TESTED. Real PostgreSQL (private databases created and dropped by the rig, port 5433), the REAL generated Prisma client,
 * the REAL `withAuditOutbox` producer extension, the REAL `CrossDbEvents` relay with the lease claim, the REAL `applyAuditEvent` owner apply and the REAL `AuditIntegrityService`
 * (the shared auditChain). Not covered (UNVERIFIED): an OS-level SIGKILL of a separate owner process, a network transport between the services, the real owner application
 * (P12-20 / gate 1 stay blocked on owner-side delivery).
 *
 * "Kill" here = the owner's PostgreSQL backends that hold an open transaction are terminated by pg_terminate_backend while a relay pass is in flight, and that relay instance is abandoned;
 * a NEW instance (restart) takes over after the lease expires (the lease is expired through SQL, as the rig documents). `killedInTx` counts the backends terminated inside a transaction and the run FAILS when it is 0.
 * The in-flight pass of the abandoned instance may still record a failure on its way out (at-least-once); the assertions are on the final state, never on that path.
 *
 * Acceptance per run: N events produced (8 workers, N >= 1000) -> after kill, restart and replay the owner holds exactly N rows (lost 0, extra 0), every outbox row SENT, the local producer AuditLog is empty,
 * a full re-delivery with the owner inbox purged creates 0 new rows, and after the seal the chain verifies with 0 failures. Mutation controls: a skipped replay and a tampered sealed row must both turn the same checker RED.
 * Runner: scripts/cp13b-replay-chain.sh (3 runs, one JSON per run, aggregate line).
 */
const N = Number(process.env.CP13B_N ?? 1000);
const KILL_AT = 0.6;
const later = () => new Date(Date.now() + 120_000);
const CHECKPOINT_DDL = `CREATE TABLE IF NOT EXISTS "AuditChainCheckpoint" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "seq" INTEGER NOT NULL, "upToAt" TIMESTAMP(3) NOT NULL, "upToId" TEXT NOT NULL, "rowCount" INTEGER NOT NULL, "chainHash" TEXT NOT NULL, "prevChainHash" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "AuditChainCheckpoint_pkey" PRIMARY KEY ("id")); CREATE UNIQUE INDEX IF NOT EXISTS "AuditChainCheckpoint_orgId_seq_key" ON "AuditChainCheckpoint"("orgId","seq");`;

interface Rig { rig: AuditDeliveryRig; ids: string[]; produced: number }
type Report = { findings: string[]; ownerRows: number; sent: number; chainFailures: number; sealedRows: number | null; checkpoints: number | null };

async function produce(rig: AuditDeliveryRig, n: number): Promise<Rig> {
  const p = rig.producer(); const ids: string[] = [];
  for (let s = 0; s < n; s += 8) {
    const rows = await Promise.all(Array.from({ length: Math.min(8, n - s) }, (_, k) => p.write(s + k)));
    ids.push(...rows.map((r: { id: string }) => r.id));
  }
  await (p.ext as PrismaService).$disconnect().catch(() => undefined);
  return { rig, ids, produced: n };
}

const ownerCount = async (rig: AuditDeliveryRig): Promise<number> => Number((await rig.q('PLATFORM').query('SELECT COUNT(*)::int n FROM "AuditLog"')).rows[0].n);
const dbName = (rig: AuditDeliveryRig): string => new URL(rig.urls.PLATFORM).pathname.slice(1);
const expireLeases = (rig: AuditDeliveryRig) => rig.q('MARKETPLACE').query(`UPDATE "OutboxEvent" SET "leaseExpiresAt" = now() - interval '1 minute' WHERE "leaseExpiresAt" IS NOT NULL AND status <> 'SENT'`);

/** One owner relay pass, with a poller that terminates the owner's backends that hold an open transaction. Returns how many were killed. */
async function passWithKill(rig: AuditDeliveryRig, inst: RelayInstance, killer: Client, ownPids: number[], limit: number): Promise<number> {
  let killed = 0; let done = false;
  const pass = inst.processAll(limit).catch(() => undefined).finally(() => { done = true; });
  while (!done) {
    const r = await killer.query(`SELECT pg_terminate_backend(pid) AS t FROM pg_stat_activity WHERE datname = $1 AND pid <> ALL($2::int[]) AND xact_start IS NOT NULL AND state IN ('active','idle in transaction')`, [dbName(rig), ownPids]);
    killed += r.rows.filter((x) => x.t === true).length;
    if (killed > 0) break;
  }
  await Promise.race([pass, new Promise((res) => setTimeout(res, 3000))]);
  return killed;
}

/** Kill the owner at about KILL_AT of the way, restart it (new instance) and replay until drained. `replay: false` is the mutation control "no replay". */
async function killRestartReplay(rig: AuditDeliveryRig, total: number, o: { replay: boolean }): Promise<{ killedInTx: number; passesAfterRestart: number }> {
  const killer = new Client({ connectionString: adminUrl() }); await killer.connect();
  const ownPids = [(await killer.query('SELECT pg_backend_pid() p')).rows[0].p, (await rig.q('PLATFORM').query('SELECT pg_backend_pid() p')).rows[0].p];
  try {
    const a = await rig.instance('ownerA', { subscribed: true });
    while ((await ownerCount(rig)) < Math.floor(total * KILL_AT)) await a.processAll(25);
    let killedInTx = 0;
    for (let attempt = 0; attempt < 12 && killedInTx === 0; attempt++) killedInTx = await passWithKill(rig, a, killer, ownPids, 25);
    if (!o.replay) return { killedInTx, passesAfterRestart: 0 };
    // restart: a NEW instance, the leases of the dead one expire, everything undelivered is due again
    const b = await rig.instance('ownerB', { subscribed: true });
    let passes = 0;
    while (passes < 80) {
      await expireLeases(rig); await rig.makeDue(); await b.processAll(100); passes++;
      if ((await ownerCount(rig)) >= total && (await rig.outboxRows(AUDIT_RECORDED_EVENT)).every((r) => r.status === 'SENT')) break;
    }
    return { killedInTx, passesAfterRestart: passes };
  } finally { await killer.end().catch(() => undefined); }
}

/** The one checker. Real runs expect findings = []; the mutation controls expect it to be non-empty. */
async function check(rig: AuditDeliveryRig, ids: string[], seal: boolean, mutateSealed: boolean): Promise<Report> {
  const findings: string[] = [];
  const owner = (await rig.ownerAuditRows()).filter((r) => r.action !== 'audit.seal');
  const have = new Map<string, number>(); for (const r of owner) have.set(r.id, (have.get(r.id) ?? 0) + 1);
  const lost = ids.filter((id) => !have.has(id)); const extra = [...have.keys()].filter((id) => !ids.includes(id)); const dup = [...have.values()].filter((c) => c > 1).length;
  if (lost.length) findings.push(`lost ${lost.length}`); if (extra.length) findings.push(`extra ${extra.length}`); if (dup) findings.push(`duplicates ${dup}`);
  const rows = await rig.outboxRows(AUDIT_RECORDED_EVENT); const sent = rows.filter((r) => r.status === 'SENT').length;
  if (rows.length !== ids.length) findings.push(`outbox rows ${rows.length} != ${ids.length}`); if (sent !== rows.length) findings.push(`outbox not SENT ${rows.length - sent}`);
  if ((await rig.localAuditCount()) !== 0) findings.push('local producer AuditLog not empty');
  const biz = Number((await rig.q('MARKETPLACE').query('SELECT COUNT(*)::int n FROM w_biz')).rows[0].n); if (biz !== ids.length) findings.push(`business rows ${biz} != ${ids.length}`);
  let chainFailures = 0; let sealedRows: number | null = null; let checkpoints: number | null = null;
  if (seal) {
    const saved = process.env.DATABASE_URL; process.env.DATABASE_URL = rig.urls.PLATFORM; const prisma = new PrismaService(); if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved;
    try {
      await prisma.$connect();
      // P12-30: after the audit-chain split the chain is sealed ONLY by the owner chain (AuditChainOwner over the OWNER database), gated by the drain state of every producer;
      // a bare `new AuditIntegrityService(prisma)` has an empty producer registry and fails closed (DRAIN_UNAVAILABLE, 0 rows sealed). So the checker binds the real owner chain
      // with the real Marketplace producer drain (the MARKETPLACE outbox, unbounded non-SENT state) exactly as the owner composition does. No gate is relaxed: pending > 0 would refuse.
      const mp = rig.q('MARKETPLACE');
      const producer = auditDrainProducer('marketplace', { $queryRawUnsafe: async <T = unknown>(sql: string, ...v: unknown[]) => (await mp.query(sql, v)).rows as T });
      const svc = new AuditIntegrityService(prisma, new AuditChainOwner(prisma as unknown as AuditChainDb, [producer]));
      const s = await svc.seal('cp13b', 60_000, later); sealedRows = s.sealed ? s.rows : 0;
      if (!s.sealed || s.rows !== ids.length) findings.push(`sealed rows ${sealedRows} != ${ids.length}`);
      if (mutateSealed) await rig.q('PLATFORM').query(`UPDATE "AuditLog" SET metadata = '{"tampered":true}'::jsonb WHERE id = $1`, [ids[Math.floor(ids.length / 2)]]);
      const v = await svc.verify(later); chainFailures = v.failures.length; checkpoints = v.checkpoints;
      if (!v.ok || chainFailures) findings.push(`chain failures ${chainFailures}`);
    } finally { await prisma.$disconnect().catch(() => undefined); }
  }
  return { findings, ownerRows: owner.length, sent, chainFailures, sealedRows, checkpoints };
}

describe('CP-13b P12-20 audit outbox: kill the owner, restart, replay, chain (Marketplace actor shape, real Postgres)', () => {
  let rig: AuditDeliveryRig;
  beforeEach(async () => {
    rig = await AuditDeliveryRig.create({ adminUrl: adminUrl(), topology: 'SPLIT', profile: 'actor', claimMode: 'lease' });
    await rig.q('PLATFORM').query(CHECKPOINT_DDL);
  });
  afterEach(async () => { await rig.close(); });

  it(`kill the owner at ~60%, restart, replay: ${N} produced, ${N} replayed once (lost 0, duplicates 0), full re-delivery with the inbox purged adds 0, chain 0 failures`, async () => {
    const { ids } = await produce(rig, N);
    expect(ids).toHaveLength(N); expect(new Set(ids).size).toBe(N);
    const k = await killRestartReplay(rig, N, { replay: true });
    expect(k.killedInTx).toBeGreaterThan(0); // the kill landed inside an owner transaction, else the run proves nothing

    // full re-delivery: every event sent again, the owner inbox purged (the purged-inbox case): ON CONFLICT (id) must keep the count at N
    await rig.q('PLATFORM').query('TRUNCATE "InboxEvent"');
    await rig.q('MARKETPLACE').query(`UPDATE "OutboxEvent" SET status='PENDING', "sentAt"=NULL, "claimedBy"=NULL, "claimToken"=NULL, "leaseExpiresAt"=NULL, attempts=0 WHERE type = $1`, [AUDIT_RECORDED_EVENT]);
    const c = await rig.instance('ownerC', { subscribed: true });
    for (let i = 0; i < 80 && (await rig.outboxRows(AUDIT_RECORDED_EVENT)).some((r) => r.status !== 'SENT'); i++) { await rig.makeDue(); await c.processAll(100); }
    expect(await ownerCount(rig)).toBe(N);

    const rep = await check(rig, ids, true, false);
    expect(rep.findings).toEqual([]);
    expect(rep.ownerRows).toBe(N); expect(rep.chainFailures).toBe(0); expect(rep.checkpoints).toBe(1);
    if (process.env.CP13B_OUT) writeFileSync(process.env.CP13B_OUT, JSON.stringify({ n: N, replayed: rep.ownerRows, killedInTx: k.killedInTx, passesAfterRestart: k.passesAfterRestart, chainFailures: rep.chainFailures, sealedRows: rep.sealedRows, findings: rep.findings }));
  });

  it('mutation control A: kill without the restart/replay leaves events undelivered and the checker reports them (RED)', async () => {
    const n = 120; const { ids } = await produce(rig, n);
    const k = await killRestartReplay(rig, n, { replay: false });
    expect(k.killedInTx).toBeGreaterThan(0);
    const rep = await check(rig, ids, false, false);
    expect(rep.findings.length).toBeGreaterThan(0);
    expect(rep.findings.join(' ')).toMatch(/lost|outbox not SENT/);
  });

  it('mutation control B: a sealed owner row edited after the replay makes the chain check fail (RED)', async () => {
    const n = 120; const { ids } = await produce(rig, n);
    await killRestartReplay(rig, n, { replay: true });
    const rep = await check(rig, ids, true, true);
    expect(rep.chainFailures).toBeGreaterThan(0);
    expect(rep.findings.join(' ')).toMatch(/chain failures/);
  });
});
