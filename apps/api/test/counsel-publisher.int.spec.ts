import { CommissionPolicyService } from '@kiorly/platform/commissions/commission-policy.service';
import { COUNSEL_KIND, DISCLOSURE_KIND, COUNSEL_REPLICA_MODEL, ReplicaCounselRecordSource, type CounselRecordKind } from '@kiorly/platform/commissions/commission-policy-public';
import { ReplicaService } from '@kiorly/platform/outbox/outbox-public';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { GrowthConfigService } from '../src/growth/growth-public';
import { CounselHeartbeatJob } from '../src/growth/config/counsel-heartbeat.job';
import { CounselPublishError, CounselPublisher } from '../src/growth/config/counsel-publisher';
import { createCtx, TestCtx } from './harness';
import { SUPER_A, SUPER_B } from './growth-helpers';

/**
 * AH-C2 P12-22 PR-3: the Marketplace PUBLISHER of the counsel and disclosure records (library 0.44.0 `buildCounselSnapshot` + `ReplicaService.publishChange`, same transaction as the write).
 * Every counsel value below is a TEST placeholder entered through the maker-checker service, never a shipped value (class F stays INACTIVE; the shipped default is NOT_REVIEWED).
 *
 * Covers: the write sites (exactly which transitions publish), atomicity (a failing publish rolls the approval back), the allow-list on the wire, the 20-row cap under 30 successive versions (W881 R4),
 * idempotent republish with a fixed asOf (R5), the heartbeat tick, and the DATABASE-BACKED PARITY test (W857 condition C2): real rows, the real `activateDue`, the owner source fed ONLY from the published
 * snapshots, compared with the legacy read of `GrowthConfigVersion` before and after each activation, 0 differences.
 */
const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 1, 9, 0, 0);
const counselPayload = (n: number, status = 'APPROVED') => status === 'REJECTED'
  ? { status, reviewerName: `Test Reviewer ${n}`, documentId: `DOC-TEST-${n}`, reviewedOn: '2026-12-01', conditions: '', collectionModes: [], payoutRoutes: [] }
  : { status, reviewerName: `Test Reviewer ${n}`, documentId: `DOC-TEST-${n}`, reviewedOn: '2026-12-01', conditions: status === 'APPROVED_WITH_CONDITIONS' ? `test condition ${n}` : '', collectionModes: n % 2 ? ['INVOICE_AND_COLLECT'] : ['NET_FROM_PAYOUT', 'INVOICE_AND_COLLECT'], payoutRoutes: n % 3 ? ['PAYMOB'] : [] };
const disclosurePayload = (n: number) => ({ rateDisclosure: { en: `TEST text ${n}`, ar: n % 2 ? `نص تجريبي ${n}` : '' }, termsSummary: { en: n % 3 ? `TEST terms ${n}` : '', ar: '' }, showOverrideReason: n % 2 === 0 });
const payloadOf = (kind: string, n: number, status?: string) => (kind === COUNSEL_KIND ? counselPayload(n, status) : disclosurePayload(n));

describe('counsel publisher (P12-22 PR-3)', () => {
  let c: TestCtx; let svc: GrowthConfigService; let publisher: CounselPublisher; let replica: ReplicaService;
  const prevBudget = process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET;
  beforeAll(async () => { process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '1000'; c = await createCtx(); svc = c.get(GrowthConfigService); publisher = c.get(CounselPublisher); replica = c.get(ReplicaService); });
  afterAll(async () => { jest.restoreAllMocks(); if (prevBudget === undefined) delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; else process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = prevBudget; await c.close(); });
  beforeEach(async () => { jest.restoreAllMocks(); await c.reset(); svc.invalidate(); });

  const draft = async (kind: string, market: string, payload: Record<string, unknown>, effectiveFrom: Date | null = null) =>
    svc.createDraft(SUPER_A, { kind, scope: 'MARKET', scopeId: market, payload, effectiveFrom, reason: 'test change' });
  /** maker proposes and submits, a different checker approves; returns the version row after the approval (and the activation that `approve` runs). */
  const apply = async (kind: string, market: string, payload: Record<string, unknown>, now: Date, effectiveFrom: Date | null = null) => {
    const d = await draft(kind, market, payload, effectiveFrom);
    await svc.submit(SUPER_A, d.id, now);
    return svc.approve(SUPER_B, d.id, now);
  };
  const events = async () => (await c.prisma.outboxEvent.findMany({ where: { type: 'xdb.replica.changed' } }))
    .map((e) => ({ id: e.id, status: e.status, env: e.payload as { sourceDb: string; targets: string[]; data: { model: string; recordId: string; version: number; data: any; deleted: boolean } } }))
    .sort((a, b) => a.env.data.version - b.env.data.version);
  /** Delivery to the owner's database, done by hand so the test does not depend on the relay timing; `apply` ignores a version that is not newer, so a relay that also ran is harmless. */
  const deliver = async () => { for (const e of await events()) await replica.apply(c.prisma, { eventId: e.id, type: 'xdb.replica.changed', sourceDb: 'MARKETPLACE', data: e.env.data } as never); };
  const snapshotOf = (e: Awaited<ReturnType<typeof events>>[number]) => e.env.data.data as { market: string; asOf: string; rows: { version: number; status: string; effectiveFrom: string | null; effectiveTo: string | null; record: unknown }[] };

  it('publishes on approve, activation and withdraw only, one event per write, nothing for drafts, rejects, GLOBAL rows or other kinds', async () => {
    const now = new Date(T0);
    const d1 = await draft(COUNSEL_KIND, 'EG', counselPayload(1), new Date(T0 + 2 * DAY));
    await svc.updateDraft(SUPER_A, d1.id, { reason: 'edited test change' });
    expect(await events()).toHaveLength(0); // create and edit a draft: 0
    await svc.submit(SUPER_A, d1.id, now);
    expect(await events()).toHaveLength(0); // submit: 0
    const approved = await svc.approve(SUPER_B, d1.id, now);
    expect(approved.status).toBe('APPROVED'); // scheduled for +2 days: approve publishes the APPROVED row, activation has nothing due
    expect(await events()).toHaveLength(1);
    expect(snapshotOf((await events())[0]).rows.map((r) => [r.version, r.status])).toEqual([[1, 'APPROVED']]);

    await svc.withdraw(SUPER_B, d1.id, 'withdrawn in the test', now);
    const afterWithdraw = await events();
    expect(afterWithdraw).toHaveLength(2); // withdraw: 1
    expect(snapshotOf(afterWithdraw[1]).rows).toEqual([]); // the row left the snapshot; an empty snapshot is "nothing in force" on the owner

    const rej = await draft(COUNSEL_KIND, 'EG', counselPayload(2));
    await svc.submit(SUPER_A, rej.id, now); await svc.reject(SUPER_B, rej.id, 'not good enough', );
    expect(await events()).toHaveLength(2); // reject: 0

    // activation of a due row: approve (1) + activateDue (1) = 2 events for one immediate approval
    await apply(COUNSEL_KIND, 'AE', counselPayload(3), now);
    expect(await events()).toHaveLength(4);
    expect(await svc.activateDue(now)).toBe(0);
    expect(await events()).toHaveLength(4); // same intent twice: nothing more

    // other kinds and GLOBAL scope are never published
    const before = (await events()).length;
    const other = await svc.createDraft(SUPER_A, { kind: 'LTV_POLICY', scope: 'GLOBAL', scopeId: '', payload: (await svc.resolve('LTV_POLICY')).payload as Record<string, unknown>, reason: 'other kind' }).catch(() => null);
    if (other) { await svc.submit(SUPER_A, other.id, now).catch(() => null); }
    expect((await events()).length).toBe(before);
    expect((await events()).every((e) => e.env.sourceDb === 'MARKETPLACE' && e.env.targets.join() === 'PLATFORM')).toBe(true);
    expect(new Set((await events()).map((e) => e.env.data.model))).toEqual(new Set([COUNSEL_REPLICA_MODEL[COUNSEL_KIND]]));
  });

  it('is atomic: a failing publish rolls the approval back (still pending, no audit row, no event), and a typed failure never reaches the approver as a half state', async () => {
    const now = new Date(T0);
    const d = await draft(COUNSEL_KIND, 'EG', counselPayload(1));
    await svc.submit(SUPER_A, d.id, now);
    jest.spyOn(publisher, 'publish').mockRejectedValueOnce(new CounselPublishError('SNAPSHOT_TOO_LARGE', 'forced'));
    await expect(svc.approve(SUPER_B, d.id, now)).rejects.toThrow(/SNAPSHOT_TOO_LARGE/);
    expect((await c.prisma.growthConfigVersion.findUnique({ where: { id: d.id } }))!.status).toBe('PENDING_APPROVAL');
    expect(await c.prisma.auditLog.count({ where: { action: 'growth.config.approve', resourceId: d.id } })).toBe(0);
    expect(await events()).toHaveLength(0);
    const ok = await svc.approve(SUPER_B, d.id, now); // retry once the failure is gone
    expect(ok.status).toBe('ACTIVE');
    expect(await c.prisma.auditLog.count({ where: { action: 'growth.config.approve', resourceId: d.id } })).toBe(1);
  });

  it('a counsel row whose snapshot cannot be built stays APPROVED and does not make unrelated config reads throw (activateDue is on every read path)', async () => {
    const now = new Date(T0);
    const d = await draft(COUNSEL_KIND, 'EG', counselPayload(1), new Date(T0 + DAY));
    await svc.submit(SUPER_A, d.id, now); await svc.approve(SUPER_B, d.id, now);
    const spy = jest.spyOn(publisher, 'publish').mockRejectedValue(new CounselPublishError('RECORD_TOO_LARGE', 'forced'));
    await expect(svc.resolve('LTV_POLICY', { at: new Date(T0 + 2 * DAY) })).resolves.toBeDefined(); // the read path survives
    expect((await c.prisma.growthConfigVersion.findUnique({ where: { id: d.id } }))!.status).toBe('APPROVED'); // not activated on one side only
    spy.mockRestore();
    expect(await svc.activateDue(new Date(T0 + 2 * DAY))).toBe(1); // recovered: activates and publishes
    expect((await c.prisma.growthConfigVersion.findUnique({ where: { id: d.id } }))!.status).toBe('ACTIVE');
  });

  it('allow-list on the wire: exactly { market, asOf, rows[version,status,effectiveFrom,effectiveTo,record] }; no actor, reason, ticket, checksum or audit data; ISO-8601 dates', async () => {
    const now = new Date(T0);
    const row = await apply(DISCLOSURE_KIND, 'EG', disclosurePayload(1), now);
    const [last] = (await events()).slice(-1);
    const snap = snapshotOf(last);
    expect(Object.keys(snap).sort()).toEqual(['asOf', 'market', 'rows']);
    expect(snap.market).toBe('EG');
    expect(snap.asOf).toBe(now.toISOString());
    expect(Object.keys(snap.rows[0]).sort()).toEqual(['effectiveFrom', 'effectiveTo', 'record', 'status', 'version']);
    const text = JSON.stringify(last.env);
    for (const leak of [SUPER_A.sub, SUPER_B.sub, 'test change', row.checksum, 'createdBy', 'approvedBy', 'ticket']) expect(text).not.toContain(leak);
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
    for (const r of snap.rows) for (const d of [r.effectiveFrom, r.effectiveTo]) if (d !== null) expect(d).toMatch(ISO);
    expect(snap.rows[0].record).toEqual(disclosurePayload(1)); // value-blind: whatever was approved, unchanged
  });

  it('R4: 30 successive versions never stall the publish (a superseded row leaves the snapshot once it ended), and the snapshot stays within the 20-row cap', async () => {
    for (let i = 1; i <= 30; i++) await apply(COUNSEL_KIND, 'EG', counselPayload(i), new Date(T0 + i * 1000));
    const evs = (await events()).filter((e) => e.env.data.model === COUNSEL_REPLICA_MODEL[COUNSEL_KIND]);
    expect(evs.length).toBe(60); // approve + activation per version
    const last = snapshotOf(evs[evs.length - 1]);
    expect(last.rows.length).toBeLessThanOrEqual(20);
    expect(last.rows[0]).toMatchObject({ version: 30, status: 'ACTIVE', effectiveTo: null });
    const superseded = await c.prisma.growthConfigVersion.findMany({ where: { kind: COUNSEL_KIND, scopeId: 'EG', status: 'SUPERSEDED' } });
    expect(superseded).toHaveLength(29);
    expect(superseded.every((r) => r.effectiveTo !== null)).toBe(true); // every superseded row carries effectiveTo
  });

  it('R5: republishAll with a fixed asOf is byte-identical for the same state; the heartbeat tick activates a due row and republishes with the tick time', async () => {
    const t = new Date(T0);
    await apply(COUNSEL_KIND, 'EG', counselPayload(1), t);
    await apply(DISCLOSURE_KIND, 'AE', disclosurePayload(1), t);
    const fixed = new Date(T0 + 5 * 60_000);
    const first = await publisher.republishAll(c.prisma, fixed);
    const second = await publisher.republishAll(c.prisma, fixed);
    expect(first).toEqual({ published: 2, failed: [] }); expect(second).toEqual(first);
    const evs = await events();
    const byModel = (m: string) => evs.filter((e) => e.env.data.model === m).map((e) => JSON.stringify(snapshotOf(e)));
    const counsel = byModel(COUNSEL_REPLICA_MODEL[COUNSEL_KIND]);
    expect(counsel.slice(-1)[0]).toBe(counsel.slice(-2)[0]); // same state, same asOf: same bytes
    expect(new Set(evs.map((e) => e.env.data.version)).size).toBe(evs.length); // versions strictly distinct (no dedupe loss)
    const versions = evs.map((e) => e.env.data.version); expect([...versions].sort((a, b) => a - b)).toEqual(versions);

    const due = await draft(COUNSEL_KIND, 'EG', counselPayload(2), new Date(T0 + DAY));
    await svc.submit(SUPER_A, due.id, t); await svc.approve(SUPER_B, due.id, t); // APPROVED, scheduled
    const tick = new Date(T0 + 2 * DAY);
    const r = await c.get(CounselHeartbeatJob).runOnce(tick);
    expect(r.activated).toBe(1); expect(r.failed).toEqual([]); expect(r.published).toBe(2);
    const latest = snapshotOf((await events()).filter((e) => e.env.data.model === COUNSEL_REPLICA_MODEL[COUNSEL_KIND]).slice(-1)[0]);
    expect(latest.asOf).toBe(tick.toISOString());
    expect(latest.rows[0]).toMatchObject({ version: 2, status: 'ACTIVE' });
  });

  /**
   * C2 (W857): parity of the owner read with the real thing. Real GrowthConfigVersion rows made by the real maker-checker service and the real `activateDue`; the OWNER side sees nothing but the
   * snapshots this publisher put on the outbox (delivered into ReplicaRecord) read through the library `ReplicaCounselRecordSource`; the LEGACY side is `CommissionPolicyService` with no source
   * (`activateDue` + the where-clause of the table). For each (market, kind, instant) the owner is read BEFORE the legacy read (which activates what is due), then the legacy read runs, then
   * the owner is read AGAIN after the resulting snapshot is delivered; the three answers must be equal. Instants ascend inside a step and a step is longer than its grid, so a snapshot's `asOf` never
   * lies after a later query (the owner reads at the real now; a simulated future is a test device only).
   */
  it('PARITY (C2): owner read from published snapshots equals the legacy table read before and after activation, 0 differences over a seeded matrix', async () => {
    const reader = async (model: string, recordId: string) => {
      const r = await c.prisma.replicaRecord.findUnique({ where: { model_recordId: { model, recordId } } });
      return r && !r.deleted ? { data: r.payload, version: Number(r.version), updatedAt: r.updatedAt } : null;
    };
    const source = new ReplicaCounselRecordSource(reader);
    const legacy = new CommissionPolicyService(c.prisma, svc as never, c.get(ZoneReads));
    const owner = new CommissionPolicyService(c.prisma, svc as never, c.get(ZoneReads), source);
    expect(legacy.counselSourceBinding().bound).toBe(false); expect(owner.counselSourceBinding()).toEqual({ bound: true, sourceKind: 'REPLICA' });

    let seed = 20261227;
    const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (((t ^ (t >>> 14)) >>> 0) % n); }; // mulberry32, seeded
    const view = async (p: CommissionPolicyService, kind: CounselRecordKind, market: string, at: Date) => {
      if (kind === COUNSEL_KIND) { const r = await p.counselFor(market, at); return JSON.stringify({ v: r.version, f: r.effectiveFrom?.toISOString() ?? null, p: r.record, s: await p.stamp(market, at) }); }
      const r = await p.disclosureFor(market, at); return JSON.stringify({ v: r.version, f: r.effectiveFrom?.toISOString() ?? null, p: r.disclosure, s: await p.stamp(market, at) });
    };
    const GRID = [0, 1 * DAY, 3 * DAY, 25 * DAY, 45 * DAY];
    let cases = 0; let differences = 0; let ops = 0; let n = 0; let withdrawn = 0; let refusals = 0;
    const diffs: string[] = [];
    for (let step = 0; step < 16; step++) {
      const now = new Date(T0 + step * 60 * DAY);
      const combos = ['EG', 'AE'].flatMap((market) => ([COUNSEL_KIND, DISCLOSURE_KIND] as CounselRecordKind[]).map((kind) => ({ market, kind })));
      for (const { market, kind } of combos) {
        const pick = rnd(10);
        try {
          const offsets: (number | null)[] = [null, null, 2 * DAY, 20 * DAY];
          const o = offsets[rnd(offsets.length)]; const from = o === null ? null : new Date(now.getTime() + o);
          if (pick < 5) { n++; const status = kind === COUNSEL_KIND ? ['APPROVED', 'APPROVED_WITH_CONDITIONS', 'REJECTED'][rnd(3)] : undefined; await apply(kind, market, payloadOf(kind, n, status), now, from); ops++; }
          else if (pick < 7) { // schedule a version for +2 days, then withdraw it before it takes effect
            n++; await apply(kind, market, payloadOf(kind, n), now, new Date(now.getTime() + 2 * DAY));
            const sched = await c.prisma.growthConfigVersion.findFirst({ where: { kind, scope: 'MARKET', scopeId: market, status: 'APPROVED', effectiveFrom: { gt: now } }, orderBy: { version: 'desc' } });
            if (sched) { await svc.withdraw(SUPER_B, sched.id, 'withdrawn by the matrix', now); ops++; withdrawn++; }
          } else if (pick < 8) { n++; const d = await draft(kind, market, payloadOf(kind, n)); await svc.submit(SUPER_A, d.id, now); await svc.reject(SUPER_B, d.id, 'matrix reject'); ops++; }
          else if (pick < 9) { // rollback to the oldest version that has been active, then approve it
            const old = await c.prisma.growthConfigVersion.findFirst({ where: { kind, scope: 'MARKET', scopeId: market, status: { in: ['SUPERSEDED', 'ROLLED_BACK', 'ACTIVE'] } }, orderBy: { version: 'asc' } });
            if (old) { const rb = await svc.rollback(SUPER_A, { kind, scope: 'MARKET', scopeId: market, toVersion: old.version, reason: 'matrix rollback' }, now); await svc.approve(SUPER_B, rb.id, now); ops++; }
          }
        } catch (e) { if (!/GROWTH_|transition|pending|budget|same|already/i.test((e as Error).message + ((e as { code?: string }).code ?? ''))) throw e; refusals++; }
      }
      await deliver();
      for (const g of GRID) { // ascending: the activation at `at` publishes asOf = at, so no later read may be earlier than that
        const at = new Date(now.getTime() + g);
        for (const { market, kind } of combos) {
          const before = await view(owner, kind, market, at);   // owner first: an APPROVED row that is due still reads as in force
          const truth = await view(legacy, kind, market, at);    // legacy: runs the real activateDue, which publishes
          await deliver();
          const after = await view(owner, kind, market, at);
          cases += 2;
          if (before !== truth) { differences++; diffs.push(`before ${kind} ${market} +${g / DAY}d step ${step}: owner ${before} legacy ${truth}`); }
          if (after !== truth) { differences++; diffs.push(`after ${kind} ${market} +${g / DAY}d step ${step}: owner ${after} legacy ${truth}`); }
        }
      }
    }
    expect(diffs.slice(0, 3)).toEqual([]);
    expect(differences).toBe(0);
    expect(cases).toBeGreaterThanOrEqual(500);
    expect(ops).toBeGreaterThanOrEqual(20); // the matrix really changed state (not a run of empty markets)
    expect(await c.prisma.growthConfigVersion.count({ where: { kind: { in: [COUNSEL_KIND, DISCLOSURE_KIND] }, scope: 'MARKET' } })).toBeGreaterThan(20);
    expect(withdrawn).toBeGreaterThan(0); // the matrix withdrew scheduled rows, rolled back, rejected and superseded: every transition kind took part
    expect(await c.prisma.growthConfigVersion.count({ where: { kind: { in: [COUNSEL_KIND, DISCLOSURE_KIND] }, status: { in: ['WITHDRAWN', 'REJECTED', 'ROLLED_BACK', 'SUPERSEDED', 'ACTIVE'] } } })).toBeGreaterThan(20);
    expect(refusals).toBeLessThan(ops);
  });

  /**
   * W916 conditions (W929): the owner as the library reads it (replica snapshots only) against the legacy table read, plus the lock, the skew bound and the held-row staleness.
   * Every value is a TEST placeholder; nothing here sets a counsel value, default or wording (class F stays INACTIVE).
   */
  describe('W916 conditions (P1, P2, T1, T3)', () => {
    const readerOf = async (model: string, recordId: string) => {
      const r = await c.prisma.replicaRecord.findUnique({ where: { model_recordId: { model, recordId } } });
      return r && !r.deleted ? { data: r.payload, version: Number(r.version), updatedAt: r.updatedAt } : null;
    };
    const legacy = () => new CommissionPolicyService(c.prisma, svc as never, c.get(ZoneReads));
    const ownerOf = (source = new ReplicaCounselRecordSource(readerOf)) => new CommissionPolicyService(c.prisma, svc as never, c.get(ZoneReads), source);
    const counselView = async (p: CommissionPolicyService, market: string, at: Date) => { const r = await p.counselFor(market, at); return { version: r.version, record: r.record }; };
    const lastSnapshot = async (kind: string, market: string) => {
      const evs = (await events()).filter((e) => e.env.data.model === COUNSEL_REPLICA_MODEL[kind as CounselRecordKind] && e.env.data.recordId === market);
      return snapshotOf(evs[evs.length - 1]);
    };

    it('T1: a PAST-DATED approval reaches the owner at the approval instant (owner equals the legacy read), because activation publishes', async () => {
      const cases = [
        { market: 'EG', v1From: null as Date | null, activateV1At: null as Date | null, v2From: new Date(T0 - 10 * DAY) },        // v2 is dated 10 days BEFORE the active v1
        { market: 'AE', v1From: new Date(T0 + 2 * DAY), activateV1At: new Date(T0 + 2 * DAY), v2From: new Date(T0) },          // v2 is dated before a scheduled-then-active v1
      ];
      const now2 = new Date(T0 + 40 * DAY);
      for (const k of cases) {
        await apply(COUNSEL_KIND, k.market, counselPayload(1), new Date(T0), k.v1From);
        if (k.activateV1At) await svc.activateDue(k.activateV1At);
        await deliver();
        expect((await counselView(ownerOf(), k.market, now2)).version).toBe(1); // before the past-dated approval both sides serve v1
        const v2 = await apply(COUNSEL_KIND, k.market, counselPayload(2), now2, k.v2From); // approve publishes the APPROVED row, activation publishes the ACTIVE one
        expect(v2.status).toBe('ACTIVE');
        await deliver();
        const truth = await counselView(legacy(), k.market, now2);
        const seen = await counselView(ownerOf(), k.market, now2);
        expect(truth.version).toBe(2); // the legacy table read puts the newest-dated row in force: v2 (dated before v1) takes over once v1 is closed
        expect(seen).toEqual(truth);   // the owner agrees at once, not at the next heartbeat
        expect((await lastSnapshot(COUNSEL_KIND, k.market)).rows.map((r) => [r.version, r.status])).toEqual([[2, 'ACTIVE']]); // v1 ended before the approval instant, so it left the snapshot (R4)
      }
    });

    it('P2: the advisory lock serialises concurrent writes of one (kind, market): the later snapshot reads the earlier COMMITTED state (interleaving probe)', async () => {
      const now = new Date(T0);
      const x = await draft(COUNSEL_KIND, 'EG', counselPayload(1), new Date(T0 + 2 * DAY)); await svc.submit(SUPER_A, x.id, now); await svc.approve(SUPER_B, x.id, now);
      const y = await draft(COUNSEL_KIND, 'EG', counselPayload(2), new Date(T0 + 3 * DAY)); await svc.submit(SUPER_A, y.id, now); await svc.approve(SUPER_B, y.id, now);
      expect((await c.prisma.growthConfigVersion.findMany({ where: { id: { in: [x.id, y.id] } } })).map((r) => r.status)).toEqual(['APPROVED', 'APPROVED']);
      const original = publisher.publish.bind(publisher);
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let aPublished!: () => void; const aDone = new Promise<void>((r) => { aPublished = r; });
      let calls = 0;
      jest.spyOn(publisher, 'publish').mockImplementation(async (...a: Parameters<CounselPublisher['publish']>) => {
        const mine = ++calls; const out = await original(...a);
        if (mine === 1) { aPublished(); await gate; } // transaction A has published and still holds its (uncommitted) state and the lock
        return out;
      });
      const a = svc.withdraw(SUPER_B, x.id, 'withdrawn by A', now);
      await aDone;                                       // A: row X withdrawn, snapshot built, not committed
      const b = svc.withdraw(SUPER_B, y.id, 'withdrawn by B', now); // B starts while A is open
      await new Promise((r) => setTimeout(r, 600));      // with the lock B waits here; without it B has already read X as still APPROVED
      release();
      await Promise.all([a, b]);
      expect((await c.prisma.growthConfigVersion.findMany({ where: { id: { in: [x.id, y.id] } } })).map((r) => r.status)).toEqual(['WITHDRAWN', 'WITHDRAWN']);
      const last = (await events()).slice(-1)[0];
      expect(snapshotOf(last).rows).toEqual([]); // the highest-version snapshot (B) saw A's committed withdrawal: nothing in force, so X cannot reappear at the owner
      await deliver();
      expect(await counselView(ownerOf(), 'EG', new Date(T0 + 4 * DAY))).toEqual(await counselView(legacy(), 'EG', new Date(T0 + 4 * DAY)));
    });

    it('W4 (W944): a SUCCESSFUL publish whose transaction later fails leaves no outbox row (the event commits or rolls back with the write), and a retry publishes once', async () => {
      const now = new Date(T0);
      await apply(COUNSEL_KIND, 'EG', counselPayload(1), now);
      const before = (await events()).length;
      await expect(c.prisma.$transaction(async (tx) => {
        expect(await publisher.publish(tx as never, COUNSEL_KIND, 'MARKET', 'EG', new Date(T0 + 1000))).toBe(true); // publish succeeded inside the transaction
        throw new Error('later statement failed');
      })).rejects.toThrow('later statement failed');
      expect((await events()).length).toBe(before); // rolled back with the transaction: no orphan event
      expect(await c.prisma.$transaction((tx) => publisher.publish(tx as never, COUNSEL_KIND, 'MARKET', 'EG', new Date(T0 + 1000)))).toBe(true);
      expect((await events()).length).toBe(before + 1);
    });

    it('P1 clock skew: a later write from a publisher whose clock is behind gets a LOWER version and the owner keeps the earlier state; the next heartbeat republish repairs it', async () => {
      const now = new Date(T0);
      await apply(COUNSEL_KIND, 'EG', counselPayload(1), now); // publisher A (this process, true clock): v1 ACTIVE
      await deliver();
      const laggard = new CounselPublisher(replica);
      const realNow = Date.now.bind(Date);
      jest.spyOn(publisher, 'publish').mockImplementation(async (...a: Parameters<CounselPublisher['publish']>) => {
        const skewed = jest.spyOn(Date, 'now').mockImplementation(() => realNow() - 5_000); // the second instance's clock is 5 s behind
        try { return await laggard.publish(...a); } finally { skewed.mockRestore(); }
      });
      const v2 = await apply(COUNSEL_KIND, 'EG', counselPayload(2), new Date(T0 + DAY)); // the later write: v2 ACTIVE at the Marketplace
      expect(v2.status).toBe('ACTIVE');
      jest.restoreAllMocks();
      const evs = (await events()).filter((e) => e.env.data.recordId === 'EG');
      const lastBySeq = (await c.prisma.outboxEvent.findMany({ where: { type: 'xdb.replica.changed' }, orderBy: { createdAt: 'asc' } })).map((e) => (e.payload as { data: { version: number } }).data.version).slice(-1)[0];
      expect(lastBySeq).toBeLessThan(Math.max(...evs.map((e) => e.env.data.version))); // the later write carries a lower version than an earlier one
      await deliver();
      const at = new Date(T0 + DAY);
      expect((await counselView(legacy(), 'EG', at)).version).toBe(2);
      expect((await counselView(ownerOf(), 'EG', at)).version).toBe(1); // the documented window: the owner serves the earlier state (a state the approver intended) ...
      const r = await c.get(CounselHeartbeatJob).runOnce(new Date(T0 + DAY + 5 * 60_000)); // ... until the next heartbeat tick republishes the current state with a fresh version
      expect(r.failed).toEqual([]);
      await deliver();
      expect(await counselView(ownerOf(), 'EG', at)).toEqual(await counselView(legacy(), 'EG', at));
      expect((await counselView(ownerOf(), 'EG', at)).version).toBe(2);
    });

    it('T3: a counsel row whose publish is held stays APPROVED, the heartbeat reports it in `failed`, and the owner snapshot ages out to UNAVAILABLE (fail-closed by staleness)', async () => {
      const now = new Date(T0);
      const d = await draft(COUNSEL_KIND, 'EG', counselPayload(1), new Date(T0 + DAY));
      await svc.submit(SUPER_A, d.id, now); await svc.approve(SUPER_B, d.id, now); // APPROVED, scheduled; the approval-time snapshot is published
      await deliver();
      const held = jest.spyOn(publisher, 'publish').mockRejectedValue(new CounselPublishError('RECORD_TOO_LARGE', 'forced'));
      const tick = new Date(T0 + 2 * DAY);
      const r = await c.get(CounselHeartbeatJob).runOnce(tick);
      expect(r.activated).toBe(0); expect(r.published).toBe(0);
      expect(r.failed).toEqual([{ kind: COUNSEL_KIND, market: 'EG', code: 'RECORD_TOO_LARGE' }]); // the held pair is reported, never silent
      expect(held).toHaveBeenCalled();
      expect((await c.prisma.growthConfigVersion.findUnique({ where: { id: d.id } }))!.status).toBe('APPROVED'); // not activated on one side only
      await deliver(); // nothing new to deliver: the owner still holds the approval-time snapshot (asOf = approval time)
      const fresh = await new ReplicaCounselRecordSource(readerOf).read(COUNSEL_KIND, 'EG', tick);
      expect(fresh).toMatchObject({ state: 'OK', row: { version: 1 } }); // inside the age bound the owner serves the approval-time snapshot (a stuck row does not open anything)
      const aged = new ReplicaCounselRecordSource(readerOf, { now: () => new Date(Date.now() + 31 * 60_000) }); // the owner's clock 31 minutes later, with no refresh from the held publisher
      expect(await aged.read(COUNSEL_KIND, 'EG', tick)).toMatchObject({ state: 'UNAVAILABLE' });
      const decision = await ownerOf(aged).gate('EG', 'COLLECTION_MODE', 'INVOICE_AND_COLLECT', true);
      expect(decision).toMatchObject({ allowed: false, reason: 'COUNSEL_STATE_UNAVAILABLE' }); // closed, and never shown as "not reviewed"
    });
  });
});
