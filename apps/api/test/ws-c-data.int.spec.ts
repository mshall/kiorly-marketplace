import { createCtx, TestCtx } from './harness';
import { generate, assertSynthetic } from '../../../tools/synthetic/src';
import { oracle, expectedBookingCommission, DEFAULT_COMMISSION_RULES } from '../../../tests/oracle/oracle';
import { projectionRows } from '../../../tests/oracle/projection';
import { MarketplaceCommissionService } from '@kiorly/platform/commissions/marketplace-commission.service';
import { ProductPartnerReadClient } from '@kiorly/platform/ops/product-billing-projection.client';
import { ControlCenterRevenueFeedService, cairoMonthRange, cairoPeriod } from '@kiorly/platform/ops/control-center-revenue-feed.service';
import { PARTNER_READ_KINDS, VERTICALS_OF_KIND } from '@kiorly/platform/ops/partner-read-contracts';
import { buildProviderRevenueBlock, historyFrom } from '@kiorly/platform/ops/control-center-provider-revenue';

/**
 * Workstream C against a private Postgres (synthetic data only, no PHI, no live payments or messages):
 *  1. durable exception lifecycle over real HTTP + Prisma (acknowledge, assign, resolve, verify, dismiss; authz; audit; concurrency; append-only trail);
 *  2. revenue feed + contribution against an independent oracle, with the marketplace commission posted through the REAL commission service;
 *  3. incomplete or missing sources never show as zero.
 */
const EX = '/api/v1/admin/internal/control-center/exceptions';
const UE = '/api/v1/admin/internal/control-center/unit-economics';
const FEED_FLAG = 'control_center.exception_feed_v1';
const UE_FLAG = 'CONTROL_CENTER_UNIT_ECONOMICS_ENABLED';

describe('workstream C: durable exceptions + authoritative revenue (private DB)', () => {
  let c: TestCtx;
  let prevUe: string | undefined;
  const as = (sub: string, roles: string[]) => c.as(sub, { roles });
  beforeAll(async () => { prevUe = process.env[UE_FLAG]; c = await createCtx(); });
  afterAll(async () => { if (prevUe === undefined) delete process.env[UE_FLAG]; else process.env[UE_FLAG] = prevUe; await c.close(); });
  beforeEach(async () => { await c.reset(); delete process.env[UE_FLAG]; });

  describe('exception lifecycle', () => {
    const enable = async () => {
      const root = await as('root1', ['super_admin', 'ops_admin']);
      await c.http().put(`/api/v1/admin/flags/${FEED_FLAG}/gate`).set(root).send({ gateId: 'TEST-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
      for (let i = 0; i < 2; i++) await c.prisma.outboxEvent.create({ data: { type: 'test.dead', aggregateType: 'test', aggregateId: `o${i}`, payload: {}, status: 'DEAD' } });
    };
    const act = async (who: string, roles: string[], q: string, a: string, body: Record<string, unknown> = {}) => c.http().post(`${EX}/queues/${q}/${a}`).set(await as(who, roles)).send(body);
    const OPS = ['ops_admin'];

    it('flag OFF: every lifecycle route is 404 and nothing is stored', async () => {
      expect((await act('ops1', OPS, 'outbox', 'acknowledge')).status).toBe(404);
      expect((await c.http().get(`${EX}/records`).set(await as('ops1', OPS))).status).toBe(404);
      expect(await c.prisma.controlCenterExceptionRecord.count()).toBe(0);
    });

    it('a record is created only for an exception the rules detect now; a healthy queue is a 409, an unknown or hidden queue a 404', async () => {
      await enable();
      expect((await act('ops1', OPS, 'flags', 'acknowledge')).status).toBe(409); // no dead/open item in that queue
      expect((await act('ops1', OPS, 'nope', 'acknowledge')).status).toBe(404);
      expect((await act('ops1', OPS, 'identity', 'acknowledge')).status).toBe(404); // ops_admin cannot open identity; existence is not disclosed
      expect((await act('sup1', ['support'], 'outbox', 'acknowledge')).status).toBe(403); // route roles
      expect(await c.prisma.controlCenterExceptionRecord.count()).toBe(0);
    });

    it('full lifecycle: acknowledge, assign (workflow ops task), resolve, verify by a different person, trail is append-only and audited', async () => {
      await enable();
      const ack = await act('ops1', OPS, 'outbox', 'acknowledge', { note: 'looking' });
      expect(ack.status).toBeLessThan(300);
      expect(ack.body).toMatchObject({ state: 'ACKNOWLEDGED', automaticAction: false, noop: false });
      const id = ack.body.id as string;
      expect((await act('ops1', OPS, 'outbox', 'acknowledge')).body).toMatchObject({ id, noop: true }); // idempotent
      expect(await c.prisma.controlCenterExceptionRecord.count()).toBe(1);

      // the feed now shows the durable state (it was lost between requests before WS-C)
      const feed = await c.http().get(`/api/v1/admin/internal/control-center/exceptions/feed?feed=operations`).set(await as('ops1', OPS));
      const item = (feed.body.items as Array<Record<string, unknown>>).find((i) => i.queueId === 'outbox');
      expect(item).toMatchObject({ recordId: id, state: 'INVESTIGATING' });

      // assignee must be a qualified, known person
      expect((await act('ops1', OPS, 'outbox', 'assign', { assigneeSub: 'ghost' })).status).toBe(403);
      await c.prisma.opsStaffContact.create({ data: { sub: 'ops2', roles: OPS } });
      const asg = await act('ops1', OPS, 'outbox', 'assign', { assigneeSub: 'ops2' });
      expect(asg.status).toBeLessThan(300);
      expect(asg.body).toMatchObject({ ownerSub: 'ops2' });
      const task1 = await c.prisma.workflowOpsTask.findUniqueOrThrow({ where: { id: asg.body.opsTaskId } });
      expect(task1.cancelledAt).toBeNull();
      // reassign: the old task is cancelled, a new one is created
      const asg2 = await act('ops1', OPS, 'outbox', 'assign', { assigneeSub: 'ops1' });
      expect(asg2.body.ownerSub).toBe('ops1');
      expect((await c.prisma.workflowOpsTask.findUniqueOrThrow({ where: { id: task1.id } })).cancelledAt).not.toBeNull();
      expect(asg2.body.opsTaskId).not.toBe(task1.id);

      const res = await act('ops1', OPS, 'outbox', 'resolve', { note: 'drained dead letters' });
      expect(res.body).toMatchObject({ state: 'RESOLVED' });
      expect((await c.prisma.workflowOpsTask.findUniqueOrThrow({ where: { id: asg2.body.opsTaskId } })).cancelledAt).not.toBeNull();
      expect((await act('ops1', OPS, 'outbox', 'verify', { evidenceRef: 'ticket-9' })).status).toBe(403); // same person
      expect((await act('ops2', OPS, 'outbox', 'verify', {})).status).toBe(409); // no evidence
      const ver = await act('ops2', OPS, 'outbox', 'verify', { evidenceRef: 'ticket-9' });
      expect(ver.status).toBeLessThan(300);
      expect(ver.body.state).toBe('VERIFIED');

      const ev = await c.prisma.controlCenterExceptionEvent.findMany({ where: { recordId: id }, orderBy: { at: 'asc' } });
      expect(ev.map((e) => e.action)).toEqual(['OPENED', 'ACKNOWLEDGED', 'ASSIGNED', 'ASSIGNED', 'RESOLVED', 'VERIFIED']);
      await expect(c.prisma.$executeRawUnsafe(`UPDATE "ControlCenterExceptionEvent" SET note='x' WHERE "recordId"='${id}'`)).rejects.toThrow(/append-only/);
      await expect(c.prisma.$executeRawUnsafe(`DELETE FROM "ControlCenterExceptionEvent" WHERE "recordId"='${id}'`)).rejects.toThrow(/append-only/);
      expect(await c.prisma.auditLog.count({ where: { action: { startsWith: 'internal.exception_' } } })).toBeGreaterThanOrEqual(5);

      // verified is final: the next detection starts a NEW record, history stays
      const again = await act('ops1', OPS, 'outbox', 'acknowledge');
      expect(again.body.id).not.toBe(id);
      expect(await c.prisma.controlCenterExceptionRecord.count()).toBe(2);
      // the trail endpoint is reachable by the owner of the queue and hidden from others
      expect((await c.http().get(`${EX}/records/${id}/events`).set(await as('ops1', OPS))).body).toHaveLength(6);
    });

    it('dismiss needs a justification and a bounded window, hides the item from the feed until the window ends, and the item reappears after it', async () => {
      await enable();
      const until = new Date(Date.now() + 3_600_000).toISOString();
      expect((await act('ops1', OPS, 'outbox', 'dismiss', { justification: 'short', until })).status).toBe(400);
      expect((await act('ops1', OPS, 'outbox', 'dismiss', { justification: 'known vendor outage tracked in case 42', until: new Date(Date.now() - 1000).toISOString() })).status).toBe(400);
      const ok = await act('ops1', OPS, 'outbox', 'dismiss', { justification: 'known vendor outage tracked in case 42', until });
      expect(ok.body.state).toBe('DISMISSED');
      const feed = await c.http().get(`${EX}/feed?feed=operations`).set(await as('ops1', OPS));
      expect((feed.body.items as Array<{ queueId: string }>).some((i) => i.queueId === 'outbox')).toBe(false);
      expect(feed.body.suppressed.some((s: { queueId: string }) => s.queueId === 'outbox')).toBe(true);
      await c.prisma.controlCenterExceptionRecord.update({ where: { id: ok.body.id }, data: { dismissedUntil: new Date(Date.now() - 1000) } });
      const back = await c.http().get(`${EX}/feed?feed=operations`).set(await as('ops1', OPS));
      expect((back.body.items as Array<{ queueId: string }>).some((i) => i.queueId === 'outbox')).toBe(true);
    });

    it('two concurrent first touches create exactly one live record', async () => {
      await enable();
      const [a, b] = await Promise.all([act('ops1', OPS, 'outbox', 'acknowledge'), act('ops1', OPS, 'outbox', 'acknowledge')]);
      // Same designed answer as the ten-caller case below: a loser may get the retryable 409 CONCURRENT_UPDATE (never a duplicate create); at least one caller succeeds.
      const ok = (r: { status: number; body: unknown }) => r.status < 300 || (r.status === 409 && (r.body as { code?: string }).code === 'CONCURRENT_UPDATE');
      expect([a, b].every(ok)).toBe(true);
      expect([a, b].some((r) => r.status < 300)).toBe(true);
      expect(await c.prisma.controlCenterExceptionRecord.count({ where: { dedupeKey: 'cc:queue:outbox', state: { not: 'VERIFIED' } } })).toBe(1);
    });

    it('ten concurrent first touches create exactly one live record', async () => {
      await enable();
      const rs = await Promise.all(Array.from({ length: 10 }, () => act('ops1', OPS, 'outbox', 'acknowledge')));
      // Concurrent acknowledges are serialized on the record, but the optimistic version check may reject a loser with
      // 409 CONCURRENT_UPDATE (retryable); that is the designed concurrency answer, not a duplicate create.
      const bad = rs.filter((r) => !(r.status < 300 || (r.status === 409 && (r.body as { code?: string }).code === 'CONCURRENT_UPDATE')));
      if (bad.length) throw new Error('ten acknowledge unexpected statuses: ' + JSON.stringify(bad.map((r) => ({ status: r.status, body: r.body }))));
      expect(await c.prisma.controlCenterExceptionRecord.count({ where: { dedupeKey: 'cc:queue:outbox', state: { not: 'VERIFIED' } } })).toBe(1);
    });
  });

  describe('revenue feed and contribution vs the independent oracle', () => {
    const d = generate('functional');
    const rows = projectionRows(d);
    const exp = oracle(d);
    const fakeReads = (failKinds: string[] = []) => jest.spyOn(c.get(ProductPartnerReadClient), 'billing').mockImplementation((async (kind: (typeof PARTNER_READ_KINDS)[number]) => {
      if (failKinds.includes(kind)) return { ok: false, kind, reasonCode: 'TIMEOUT', freshness: 'unavailable', fetchedAt: null };
      const allowed = VERTICALS_OF_KIND[kind] as readonly string[];
      return { ok: true, kind, freshness: 'request_time', fetchedAt: d.asOf, data: { rows: rows.filter((r) => allowed.includes(r.vertical)), droppedRows: 0, noBillingSor: false, unavailable: [], asOf: d.asOf } };
    }) as never);

    const seedCommission = async () => {
      const svc = c.get(MarketplaceCommissionService);
      const dr = await svc.upsertDraft({ actor: 'fin-a', market: 'EG', service: 'CLINIC_IN_PERSON', bookingSource: 'KIORLY_MARKETPLACE', visitKind: 'FIRST_AT_FACILITY', percentBps: 1500, capMinor: 15000, eligibilityNote: 'synthetic fixture rule' });
      await svc.submit({ id: dr.id, actor: 'fin-a' });
      await svc.decide({ id: dr.id, approve: true, actor: 'fin-b' });
      const dr2 = await svc.upsertDraft({ actor: 'fin-a', market: 'EG', service: 'CLINIC_IN_PERSON', bookingSource: 'KIORLY_MARKETPLACE', visitKind: 'REPEAT_AT_FACILITY', percentBps: 0, eligibilityNote: 'synthetic fixture rule repeat' });
      await svc.submit({ id: dr2.id, actor: 'fin-a' });
      await svc.decide({ id: dr2.id, approve: true, actor: 'fin-b' });
      const mine = d.bookings.filter((b) => b.market === 'EG' || true);
      for (const b of mine) {
        await svc.postEvent({
          eventKey: b.eventKey, eventType: b.type, market: b.market, service: b.service, bookingSource: 'KIORLY_MARKETPLACE', patientKnownToFacility: b.patientKnownToFacility,
          collectedServiceMinor: b.collectedServiceMinor, refundServiceMinor: b.refundServiceMinor, bookingRef: b.bookingRef, facilityRef: b.orgId, currency: b.currency,
        });
      }
    };

    it('sequential partial refunds of one booking reverse the commission in proportion to the TOTAL refunded (two 50% refunds reverse 100%, never 75%)', async () => {
      await seedCommission();
      const svc = c.get(MarketplaceCommissionService);
      const base = { market: 'EG', service: 'CLINIC_IN_PERSON', bookingSource: 'KIORLY_MARKETPLACE', patientKnownToFacility: false, collectedServiceMinor: 0, bookingRef: 'SYN-BK-REFUNDS', facilityRef: 'SYN-ORG-X', currency: 'EGP' };
      await svc.postEvent({ ...base, eventKey: 'SYN-BK-REFUNDS:complete', eventType: 'COMPLETED_PAID', collectedServiceMinor: 80_000 });
      await svc.postEvent({ ...base, eventKey: 'SYN-BK-REFUNDS:r1', eventType: 'REFUND_PARTIAL', refundServiceMinor: 40_000 });
      await svc.postEvent({ ...base, eventKey: 'SYN-BK-REFUNDS:r2', eventType: 'REFUND_PARTIAL', refundServiceMinor: 40_000 });
      const rowsDb = await c.prisma.marketplaceCommissionAccrual.findMany({ where: { bookingRef: 'SYN-BK-REFUNDS' }, orderBy: { createdAt: 'asc' } });
      expect(rowsDb[0]!.commissionMinor).toBe(12_000);
      expect(rowsDb.reduce((n, r) => n + r.commissionMinor, 0)).toBe(0); // fully refunded: no commission remains
      // three equal quarter refunds of a 200.00 booking (commission capped at 150.00) must also net to zero commission at the end
      await svc.postEvent({ ...base, bookingRef: 'SYN-BK-Q', eventKey: 'SYN-BK-Q:complete', eventType: 'COMPLETED_PAID', collectedServiceMinor: 200_000 });
      for (let i = 1; i <= 4; i++) await svc.postEvent({ ...base, bookingRef: 'SYN-BK-Q', eventKey: `SYN-BK-Q:r${i}`, eventType: 'REFUND_PARTIAL', refundServiceMinor: 50_000 });
      expect((await c.prisma.marketplaceCommissionAccrual.findMany({ where: { bookingRef: 'SYN-BK-Q' } })).reduce((n, r) => n + r.commissionMinor, 0)).toBe(0);
    });

    it('synthetic dataset is safe to load (no real contact, sandbox payments)', () => { assertSynthetic(d); });

    it('commission posted through the real service equals the oracle per booking, including bookings with several partial refunds', async () => {
      await seedCommission();
      const rowsDb = await c.prisma.marketplaceCommissionAccrual.findMany();
      const refs = [...new Set(d.bookings.map((b) => b.bookingRef))];
      const bad: string[] = [];
      for (const ref of refs) {
        const evs = d.bookings.filter((b) => b.bookingRef === ref);
        const done = evs.find((b) => b.type === 'COMPLETED_PAID');
        if (!done) continue;
        const refunds = evs.filter((b) => b.type === 'REFUND_PARTIAL' || b.type === 'REFUND_FULL').map((b) => b.refundServiceMinor);
        const e = expectedBookingCommission(DEFAULT_COMMISSION_RULES, done.market, done.patientKnownToFacility, done.collectedServiceMinor, refunds);
        const got = rowsDb.filter((r) => r.bookingRef === ref).reduce((n, r) => n + r.commissionMinor, 0);
        if (Math.abs(got - e.net) > e.tolerance) bad.push(`${ref}: expected ${e.net} got ${got} (basis ${done.collectedServiceMinor}, refunds ${refunds.join('+')})`);
      }
      expect(bad).toEqual([]);
    });

    it('contribution over HTTP: revenue = oracle MRR + oracle commission, cost = approved actual only, coverage and definition exposed, currencies apart', async () => {
      process.env[UE_FLAG] = 'true';
      await seedCommission();
      fakeReads();
      const period = cairoPeriod(new Date());
      const maker = await as('fin1', ['finance']); const checker = await as('fin2', ['finance']);
      for (const cl of d.costLines) {
        const s = await c.http().post(`${UE}/cost-lines`).set(maker).send({ category: cl.category, amountMinor: String(cl.amountMinor), currency: cl.currency, period, sourceClass: cl.sourceClass, owner: 'fin1', sourceRef: cl.sourceRef });
        expect(s.status).toBeLessThan(300);
        if (cl.approved) await c.http().post(`${UE}/cost-lines/${s.body.id}/decision`).set(checker).send({ decision: 'APPROVE' }).expect(201);
      }
      const v = await c.http().get(`${UE}/contribution?period=${period}`).set(checker);
      expect(v.status).toBe(200);
      expect(v.body.revenueFeed).toMatchObject({ status: 'COMPLETE', source: 'LIVE_PARTNER_BILLING_READS', period });
      expect(v.body.revenueFeed.basis).toEqual(['CALCULATED_CONTRACTED', 'ACCRUED_COMMISSION']);
      expect(v.body.revenueFeed.coverage).toHaveLength(6);
      expect(v.body.revenueFeed.definition.notRevenue).toContain('GMV');
      expect(typeof v.body.revenueFeed.duplicatesDropped).toBe('number');
      expect(v.body.combined).toMatchObject({ status: 'UNAVAILABLE' });
      for (const cur of ['EGP', 'AED', 'SAR']) {
        const pc = v.body.perCurrency[cur];
        const revenue = (exp.mrr[cur] ?? 0) + (exp.commissionNet[cur] ?? 0);
        // commission may differ from the oracle by at most one minor unit per refund step (rounding); SaaS must be exact
        expect(BigInt(pc.revenueByStream.SAAS_CONTRACTED)).toBe(BigInt(exp.mrr[cur] ?? 0));
        expect(Math.abs(Number(pc.revenueMinor) - revenue)).toBeLessThanOrEqual(8);
        expect(pc.costMinor).toBe(String(exp.costApproved[cur] ?? 0));
        expect(pc.acquisitionMinor).toBe(String(exp.acquisitionApproved[cur] ?? 0));
        expect(pc.revenueIsLowerBound).toBe(false);
        expect(pc.label ?? v.body.label).toBeDefined();
        expect(pc.contribution.status).toBe('OK');
        expect(Math.abs(Number(pc.contribution.value) - (revenue - (exp.costApproved[cur] ?? 0)))).toBeLessThanOrEqual(8);
      }
      // the forecast cost line and the pending lines never reached the contribution
      expect(v.body.excluded.some((x: { reason: string }) => x.reason === 'FORECAST_NOT_ACTUAL')).toBe(true);
    });

    it('a product read that fails makes revenue a lower bound and contribution UNAVAILABLE, never a margin on part of the revenue', async () => {
      process.env[UE_FLAG] = 'true';
      fakeReads(['lab']);
      const period = cairoPeriod(new Date());
      const maker = await as('fin1', ['finance']); const checker = await as('fin2', ['finance']);
      const s = await c.http().post(`${UE}/cost-lines`).set(maker).send({ category: 'CLOUD_HOSTING', amountMinor: '100000', currency: 'EGP', period, sourceClass: 'ACTUAL_INVOICED', owner: 'fin1', sourceRef: 'SYN-INV-X' });
      await c.http().post(`${UE}/cost-lines/${s.body.id}/decision`).set(checker).send({ decision: 'APPROVE' }).expect(201);
      const v = await c.http().get(`${UE}/contribution?period=${period}`).set(checker);
      expect(v.body.revenueFeed.status).toBe('PARTIAL');
      expect(v.body.revenueFeed.incompleteReasons.join(' ')).toMatch(/SAAS_LAB_TIMEOUT/);
      expect(v.body.perCurrency.EGP.revenueIsLowerBound).toBe(true);
      expect(v.body.perCurrency.EGP.contribution).toMatchObject({ status: 'UNAVAILABLE', reason: 'REVENUE_INCOMPLETE' });
      expect(v.body.perCurrency.EGP.complete).toBe(false);
    });

    it('no product source at all: revenue is null (UNAVAILABLE), not zero; an uncaptured past month is UNAVAILABLE; a future month is refused', async () => {
      process.env[UE_FLAG] = 'true';
      fakeReads(['clinic', 'pharmacy', 'lab', 'dental', 'radiology']);
      const period = cairoPeriod(new Date());
      const maker = await as('fin1', ['finance']); const checker = await as('fin2', ['finance']);
      for (const p of [period, '2026-01']) {
        const s = await c.http().post(`${UE}/cost-lines`).set(maker).send({ category: 'CLOUD_HOSTING', amountMinor: '100000', currency: 'EGP', period: p, sourceClass: 'ACTUAL_INVOICED', owner: 'fin1', sourceRef: `SYN-INV-${p}` });
        await c.http().post(`${UE}/cost-lines/${s.body.id}/decision`).set(checker).send({ decision: 'APPROVE' }).expect(201);
        const v = await c.http().get(`${UE}/contribution?period=${p}`).set(checker);
        expect(v.body.perCurrency.EGP.revenueMinor).toBeNull();
        expect(v.body.perCurrency.EGP.contribution).toMatchObject({ status: 'UNAVAILABLE', reason: 'REVENUE_FEED_UNAVAILABLE' });
      }
      const past = await c.http().get(`${UE}/contribution?period=2026-01`).set(checker);
      expect(past.body.revenueFeed.incompleteReasons).toContain('NO_SNAPSHOT_FOR_PERIOD');
      expect((await c.http().get(`${UE}/contribution?period=2099-01`).set(checker)).status).toBe(400);
    });

    it('captured history: a month captured now is served as SNAPSHOT_HISTORY once it is closed, equals the oracle, and feeds the provider history view', async () => {
      process.env[UE_FLAG] = 'true';
      fakeReads();
      const fin = await as('fin1', ['finance']);
      const cap = await c.http().post(`${UE}/revenue-snapshots/capture`).set(fin);
      expect(cap.status).toBeLessThan(300);
      const period = cap.body.period as string;
      expect(await c.prisma.controlCenterRevenueSnapshot.count({ where: { period } })).toBeGreaterThan(d.subscriptions.length - 1);
      // capture is idempotent
      await c.http().post(`${UE}/revenue-snapshots/capture`).set(fin).expect(201);
      const n = await c.prisma.controlCenterRevenueSnapshot.count({ where: { period } });
      expect(n).toBe(d.subscriptions.length + 6); // one per subscription + one coverage marker per vertical
      const svc = c.get(ControlCenterRevenueFeedService);
      // Q-1084: `period` is an Africa/Cairo month. A "next month" computed in UTC is still the open period during the last hours of a UTC month (Cairo is
      // already in the next month while UTC is not), so derive the closed instant from the captured period itself: 5 days after that Cairo month ends.
      const periodEnd = cairoMonthRange(period).end;
      const closed = await svc.feed(period, new Date(periodEnd.getTime() + 5 * 86_400_000));
      expect(closed.source).toBe('REVENUE_SNAPSHOT_HISTORY');
      const sum: Record<string, number> = {};
      for (const l of closed.lines) if (l.stream === 'SAAS_CONTRACTED') sum[l.currency] = (sum[l.currency] ?? 0) + Number(l.amountMinor);
      for (const cur of Object.keys(exp.mrr)) expect(sum[cur]).toBe(exp.mrr[cur]);
      expect(closed.status).toBe('COMPLETE');
      // provider history for one paying organisation
      const payer = d.subscriptions.find((s) => s.status === 'ACTIVE' && s.mrrMinor > 0)!;
      const hist = historyFrom(await c.prisma.controlCenterRevenueSnapshot.findMany({ where: { canonicalOrgId: payer.orgId } }));
      expect(hist.state).toBe('AVAILABLE');
      expect(hist.periods.some((p) => p.contractedMonthlyMinor === payer.mrrMinor)).toBe(true);
      expect(historyFrom([]).state).toBe('NONE_CAPTURED');
      const org = d.orgs.find((o) => o.id === payer.orgId)!;
      const block = buildProviderRevenueBlock({ org: { orgRef: org.id, market: org.market, canonicalOrgId: org.id, product: org.vertical }, source: { ok: true, reasonCode: null, freshness: 'request_time', fetchedAt: d.asOf, asOf: d.asOf, rows: rows.filter((r) => r.canonicalOrgId === org.id), droppedRows: 0, noBillingSor: false }, auth: { allow: true, rowAllowed: () => true }, now: new Date(d.asOf), history: hist });
      expect(block.figures.realizedRevenue).toMatchObject({ basis: 'REALIZED', state: 'UNAVAILABLE' });
      expect(block.figures.contractedMrr.basis).toBe('CALCULATED');
      expect(block.history.state).toBe('AVAILABLE');
    });
  });
});
