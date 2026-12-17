import { createCtx, TestCtx } from './harness';

/**
 * M-9 wire over real HTTP + Prisma (synthetic data only, no PHI, no money movement):
 * 1. exception feed route (catalogue flag control_center.exception_feed_v1, launch-locked OFF);
 * 2. unit economics + manual cost lines (env CONTROL_CENTER_UNIT_ECONOMICS_ENABLED, OFF by default; finance scope GLOBAL_FINANCIAL_GOVERNANCE).
 */
const FEED = '/api/v1/admin/internal/control-center/exceptions/feed';
const UE = '/api/v1/admin/internal/control-center/unit-economics';
const UE_FLAG = 'CONTROL_CENTER_UNIT_ECONOMICS_ENABLED';
const FEED_FLAG = 'control_center.exception_feed_v1';

describe('exception feed + unit economics wire (M-9)', () => {
  let c: TestCtx;
  let prevUe: string | undefined;
  const as = (sub: string, roles: string[]) => c.as(sub, { roles });
  beforeAll(async () => { prevUe = process.env[UE_FLAG]; c = await createCtx(); });
  afterAll(async () => { if (prevUe === undefined) delete process.env[UE_FLAG]; else process.env[UE_FLAG] = prevUe; await c.close(); });
  beforeEach(async () => { await c.reset(); delete process.env[UE_FLAG]; });

  describe('exception feed', () => {
    it('flag OFF by default (launch-locked, no gate): status DISABLED, no items, never an automatic action', async () => {
      const r = await c.http().get(FEED).set(await as('ops1', ['ops_admin']));
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ status: 'DISABLED', items: [], automaticActions: false });
    });

    it('roles without a feed are refused (403), an unknown feed is a 400', async () => {
      expect((await c.http().get(FEED).set(await as('sup1', ['support']))).status).toBe(403);
      expect((await c.http().get(FEED).set(await as('mk1', ['marketing']))).status).toBe(403);
      const ops = await as('ops1', ['ops_admin']);
      expect((await c.http().get(`${FEED}?feed=nope`).set(ops)).status).toBe(400);
      expect((await c.http().get(`${FEED}?limit=99`).set(ops)).status).toBe(400);
    });

    it('with the gate recorded (fixture) the feed ranks only queues the caller can open, advisory only, and audits the read', async () => {
      const root = await as('root1', ['super_admin', 'ops_admin']);
      await c.http().put(`/api/v1/admin/flags/${FEED_FLAG}/gate`).set(root).send({ gateId: 'TEST-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
      // two dead outbox events: the outbox queue is a global INTEGRATION queue with no SLA, so it needs the BACKLOG/ANY_OPEN rule to surface
      for (let i = 0; i < 2; i++) await c.prisma.outboxEvent.create({ data: { type: 'test.dead', aggregateType: 'test', aggregateId: `o${i}`, payload: {}, status: 'DEAD' } });
      const r = await c.http().get(`${FEED}?limit=3`).set(await as('ops1', ['ops_admin']));
      expect(r.status).toBe(200);
      expect(r.body.status).not.toBe('DISABLED');
      expect(r.body.automaticActions).toBe(false);
      expect(r.body.items.length).toBeLessThanOrEqual(3);
      const allowed = new Set(['partners', 'leads', 'flags', 'outbox', 'safety', 'support', 'resolution']); // ops_admin cannot open labHolds or identity
      for (const it of r.body.items) { expect(allowed.has(it.queueId)).toBe(true); expect(it.automaticAction).toBe(false); expect(it.recordId).toBeNull(); }
      const audit = await c.prisma.auditLog.findMany({ where: { action: 'internal.exception_feed_viewed' } });
      expect(audit.length).toBe(1);
      // a finance caller sees only the FINANCIAL kind (resolution queue), never the outbox
      const fin = await c.http().get(`${FEED}?feed=finance`).set(await as('fin1', ['finance']));
      expect(fin.status).toBe(200);
      for (const it of fin.body.items) expect(it.queueId).toBe('resolution');
      // a business leader cannot open the finance feed
      expect((await c.http().get(`${FEED}?feed=finance`).set(await as('biz1', ['business_super_admin']))).status).toBe(403);
    });
  });

  describe('unit economics', () => {
    const line = (over: Record<string, unknown> = {}) => ({ category: 'CLOUD_HOSTING', amountMinor: '500000', currency: 'EGP', period: '2026-12', sourceClass: 'ACTUAL_INVOICED', owner: 'fin1', sourceRef: 'INV-SYN-1', ...over });

    it('flag OFF (default): every route answers 404 and nothing is stored', async () => {
      const fin = await as('fin1', ['finance']);
      expect((await c.http().get(`${UE}/contribution?period=2026-12`).set(fin)).status).toBe(404);
      expect((await c.http().get(`${UE}/cost-lines?period=2026-12`).set(fin)).status).toBe(404);
      expect((await c.http().post(`${UE}/cost-lines`).set(fin).send(line())).status).toBe(404);
      expect(await c.prisma.controlCenterCostLine.count()).toBe(0);
    });

    it('finance scope: roles outside the allow-list are 403 on reads and writes (flag ON)', async () => {
      process.env[UE_FLAG] = 'true';
      for (const [sub, role] of [['s1', 'support'], ['s2', 'sales'], ['s3', 'marketing'], ['s4', 'growth_admin']] as const) {
        const t = await as(sub, [role]);
        expect((await c.http().get(`${UE}/contribution?period=2026-12`).set(t)).status).toBe(403);
        expect((await c.http().post(`${UE}/cost-lines`).set(t).send(line())).status).toBe(403);
      }
      // platform-wide cost is a Global surface like the Pay rails: product supers and Business finance seats are refused by the workspace gate
      for (const [sub, role] of [['biz1', 'business_super_admin'], ['mkt1', 'marketplace_super_admin'], ['kf1', 'kiorly_finance']] as const) {
        const t = await as(sub, [role]);
        expect((await c.http().get(`${UE}/cost-lines?period=2026-12`).set(t)).status).toBe(403);
        expect((await c.http().post(`${UE}/cost-lines`).set(t).send(line())).status).toBe(403);
      }
    });

    it('maker-checker: submit, self-approval refused, a second finance user approves, then the contribution shows cost with revenue UNAVAILABLE when no product source answers (never zero)', async () => {
      process.env[UE_FLAG] = 'true';
      const maker = await as('fin1', ['finance']); const checker = await as('fin2', ['finance']);
      const sub = await c.http().post(`${UE}/cost-lines`).set(maker).send(line());
      expect(sub.status).toBeLessThan(300);
      expect(sub.body).toMatchObject({ status: 'PENDING_CHECK', amountMinor: '500000', makerSub: 'fin1' });
      const id = sub.body.id as string;

      // pending lines never count
      const before = await c.http().get(`${UE}/contribution?period=2026-12`).set(maker);
      expect(before.status).toBe(200);
      expect(before.body.perCurrency).toEqual({});

      const self = await c.http().post(`${UE}/cost-lines/${id}/decision`).set(maker).send({ decision: 'APPROVE' });
      expect(self.status).toBe(403);
      expect(self.body.code).toBe('SELF_APPROVAL');
      expect((await c.http().post(`${UE}/cost-lines/${id}/decision`).set(checker).send({ decision: 'MAYBE' })).status).toBe(400);
      const ok = await c.http().post(`${UE}/cost-lines/${id}/decision`).set(checker).send({ decision: 'APPROVE' });
      expect(ok.status).toBeLessThan(300);
      expect(ok.body).toMatchObject({ status: 'APPROVED', checkerSub: 'fin2' });
      expect(ok.body.contentHash).toMatch(/^[0-9a-f]{64}$/);

      // approved lines are immutable
      expect((await c.http().patch(`${UE}/cost-lines/${id}`).set(maker).send(line({ amountMinor: '1' }))).status).toBe(400);

      const view = await c.http().get(`${UE}/contribution?period=2026-12`).set(checker);
      expect(view.status).toBe(200);
      // WS-C: the revenue feed is connected; in this suite no product billing door is configured, so the SaaS part is UNAVAILABLE (never a zero)
      expect(view.body).toMatchObject({ label: 'CONTRIBUTION_MARGIN_NOT_NET_PROFIT' });
      expect(view.body.revenueFeed).toMatchObject({ status: 'PARTIAL', source: 'NONE' });
      const egp = view.body.perCurrency.EGP;
      expect(egp.costMinor).toBe('500000');
      expect(egp.revenueMinor).toBeNull();
      expect(egp.contribution).toMatchObject({ status: 'UNAVAILABLE', reason: 'REVENUE_FEED_UNAVAILABLE' });
      expect(egp.contributionMarginPct).toMatchObject({ status: 'UNAVAILABLE' });

      const events = await c.prisma.controlCenterCostEvent.findMany({ orderBy: { at: 'asc' } });
      expect(events.map((e) => e.action)).toEqual(['SUBMITTED', 'APPROVED']);
      const list = await c.http().get(`${UE}/cost-lines?period=2026-12`).set(checker);
      expect(list.body).toHaveLength(1);
    });

    it('currencies stay separate and are never combined; compensation data and bad input are refused', async () => {
      process.env[UE_FLAG] = 'true';
      const maker = await as('fin1', ['finance']); const checker = await as('fin2', ['finance']);
      for (const l of [line({ sourceRef: 'INV-A' }), line({ currency: 'USD', amountMinor: '1000', sourceRef: 'INV-B' })]) {
        const s = await c.http().post(`${UE}/cost-lines`).set(maker).send(l);
        await c.http().post(`${UE}/cost-lines/${s.body.id}/decision`).set(checker).send({ decision: 'APPROVE' }).expect(201);
      }
      const v = await c.http().get(`${UE}/contribution?period=2026-12`).set(checker);
      expect(Object.keys(v.body.perCurrency).sort()).toEqual(['EGP', 'USD']);
      expect(v.body.combined).toMatchObject({ status: 'UNAVAILABLE', reason: 'NO_APPROVED_CONVERSION_POLICY' });

      const bad = (b: Record<string, unknown>) => c.http().post(`${UE}/cost-lines`).set(maker).send(b);
      expect((await bad(line({ note: 'monthly salary for ops lead' }))).status).toBe(400);
      expect((await bad(line({ amountMinor: 5000 }))).status).toBe(400); // number, not a digit string
      expect((await bad(line({ sourceRef: undefined }))).status).toBe(400); // invoiced needs a reference
      expect((await c.http().get(`${UE}/contribution?period=2026-13`).set(maker)).status).toBe(400);
      expect((await c.http().get(`${UE}/contribution`).set(maker)).status).toBe(400);
    });
  });
});
