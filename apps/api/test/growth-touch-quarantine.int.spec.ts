import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Client } from 'pg';
import { parseAuditEvent, AUDIT_RECORDED_EVENT } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { createCtx, TestCtx } from './harness';
import { testDatabaseUrl } from './db-url';
import { seedTouch } from './growth-helpers';
import { GrowthMaintenanceService } from '../src/growth/growth-public';
import { FraudHoldService } from '../src/growth/fraud/fraud-hold.service';
import { ModelDataService } from '../src/growth/attribution-models/model-data.service';
import { TOUCH_QUARANTINE_ACTION } from '../src/growth/fraud/quarantine';

/**
 * AH-C2 P12-26 (AuditLog C1) on real Postgres (the single legacy database, where "AuditLog" exists):
 *  - the one-off backfill of GrowthTouchQuarantine from the quarantine audit rows: property run over generated fixtures, idempotent re-run, count check that fails when counts differ;
 *  - quarantineTouch writes the audit event and the marker in one transaction;
 *  - the marker, not the audit row, decides what a report leaves out;
 *  - growth_erase_subject / growth_purge_expired_v2: mode off writes AuditLog exactly as before, mode outbox writes only OutboxEvent rows the owner accepts, an outbox failure rolls the erase back.
 */
const MIG = join(__dirname, '../prisma/migrations');
const P12_26 = readdirSync(MIG).find((n) => n.endsWith('_p12_26_growth_sql_outbox'));
const BACKFILL = P12_26 ? readFileSync(join(MIG, P12_26, 'migration.sql'), 'utf8').split('-- Backfill')[1]!.replace(/^[^\n]*\n/, '') : '';
const MODE = 'AUDIT_OUTBOX_MODE';

/** Small deterministic PRNG (mulberry32): the same seed gives the same fixtures, so a failure names its seed. */
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

describe('P12-26 GrowthTouchQuarantine and the growth SQL functions (real Postgres)', () => {
  let c: TestCtx; let pg: Client;
  beforeAll(async () => { c = await createCtx(); pg = new Client({ connectionString: testDatabaseUrl().replace(/\?.*$/, '') }); await pg.connect(); });
  afterAll(async () => { await pg?.end(); await c.close(); });
  beforeEach(async () => { await c.reset(); delete process.env[MODE]; });
  afterAll(() => { delete process.env[MODE]; });

  const backfill = () => pg.query(BACKFILL); // one simple-query message: the inserts and the count check commit or roll back together
  const markers = async () => (await c.prisma.growthTouchQuarantine.findMany({ orderBy: { touchId: 'asc' } })).map((m) => ({ touchId: m.touchId, at: m.quarantinedAt.toISOString(), source: m.source }));
  const audit = (resourceId: string | null, createdAt: Date, action = TOUCH_QUARANTINE_ACTION) => c.prisma.auditLog.create({ data: { actor: 'system:fraud', action, resource: 'GrowthTouchpoint', resourceId, metadata: { reversible: true }, createdAt } });

  it('the migration has a backfill block', () => { expect(P12_26).toBeDefined(); expect(BACKFILL).toContain('GrowthTouchQuarantine'); });

  it('property (20 generated fixtures): one marker per distinct quarantined touch at its earliest audit time, existing markers kept, audit rows untouched, a re-run changes nothing', async () => {
    for (let seed = 1; seed <= 20; seed++) {
      await c.reset();
      const r = rng(seed); const ids = Array.from({ length: 1 + Math.floor(r() * 8) }, (_, i) => `t${seed}_${i}`);
      const expected = new Map<string, Date>();
      for (let n = Math.floor(r() * 30); n > 0; n--) {
        const id = r() < 0.1 ? null : ids[Math.floor(r() * ids.length)]!; const at = new Date(Date.UTC(2026, 0, 1) + Math.floor(r() * 300) * 86_400_000 + Math.floor(r() * 1000));
        const quarantine = r() < 0.75;
        await audit(id, at, quarantine ? TOUCH_QUARANTINE_ACTION : 'growth.fraud.other');
        if (quarantine && id && (!expected.has(id) || at < expected.get(id)!)) expected.set(id, at);
      }
      // the new code already wrote a marker for some touches (audit event and marker in one transaction): the backfill must leave those as they are
      const kept = [...expected.keys()].filter(() => r() < 0.3);
      for (const id of kept) await c.prisma.growthTouchQuarantine.create({ data: { touchId: id, quarantinedAt: new Date('2027-01-01T00:00:00Z'), source: 'FRAUD_ENGINE' } });
      const auditBefore = await c.prisma.auditLog.count();
      await backfill();
      const after = await markers();
      expect({ seed, got: after }).toEqual({ seed, got: [...expected.keys()].sort().map((id) => kept.includes(id) ? { touchId: id, at: '2027-01-01T00:00:00.000Z', source: 'FRAUD_ENGINE' } : { touchId: id, at: expected.get(id)!.toISOString(), source: 'BACKFILL_AUDIT' }) });
      await backfill();
      expect({ seed, rerun: await markers() }).toEqual({ seed, rerun: after });
      expect(await c.prisma.auditLog.count()).toBe(auditBefore);
    }
  });

  it('the count check fails the whole run when the marker count differs from the distinct quarantined touches, and nothing of that run stays', async () => {
    await audit('t_a', new Date('2026-12-01T00:00:00Z'));
    await c.prisma.growthTouchQuarantine.create({ data: { touchId: 't_orphan', source: 'FRAUD_ENGINE' } }); // a marker with no audit event: counts 1 vs 2
    await expect(backfill()).rejects.toThrow(/P12-26 backfill count check failed: 1 quarantined touch\(es\) in AuditLog, 2 GrowthTouchQuarantine row\(s\)/);
    expect((await markers()).map((m) => m.touchId)).toEqual(['t_orphan']); // t_a was not inserted: the failed check rolled the run back
  });

  it('quarantineTouch: audit event and marker commit together, roll back together, and a repeat keeps one marker', async () => {
    const hold = c.get(FraudHoldService);
    await hold.quarantineTouch('t_1'); await hold.quarantineTouch('t_1');
    expect(await c.prisma.auditLog.count({ where: { action: TOUCH_QUARANTINE_ACTION, resourceId: 't_1' } })).toBe(2); // the audit trail keeps one event per decision, as before
    expect((await markers()).map((m) => [m.touchId, m.source])).toEqual([['t_1', 'FRAUD_ENGINE']]);
    await pg.query(`CREATE FUNCTION p12_26_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'p12-26 injected marker failure'; END $$;
      CREATE TRIGGER p12_26_fail BEFORE INSERT ON "GrowthTouchQuarantine" FOR EACH ROW EXECUTE FUNCTION p12_26_fail();`);
    try {
      await expect(hold.quarantineTouch('t_2')).rejects.toThrow(/p12-26 injected marker failure/);
      expect(await c.prisma.auditLog.count({ where: { resourceId: 't_2' } })).toBe(0); // no audit event without its marker
    } finally { await pg.query('DROP TRIGGER p12_26_fail ON "GrowthTouchQuarantine"; DROP FUNCTION p12_26_fail();'); }
  });

  it('the marker is the source of truth: a marker without an audit row excludes the touch, an audit row without a marker does not', async () => {
    const sub = 'sub_q1';
    await c.prisma.patientProfile.upsert({ where: { sub }, create: { sub }, update: {} });
    await c.prisma.consentRecord.create({ data: { sub, purpose: 'ANALYTICS_MEASUREMENT', granted: true, version: 'v', source: 'app', createdAt: new Date(Date.now() - 10 * 86_400_000) } });
    const a = await seedTouch(c, { kind: 'CAMPAIGN', sub, ageMs: 2 * 86_400_000 }); const b = await seedTouch(c, { kind: 'ORGANIC_SEARCH', sub, ageMs: 86_400_000 });
    const data = c.get(ModelDataService);
    const kinds = async () => (await data.touchesOf('EG', [sub], new Date(Date.now() - 30 * 86_400_000), new Date())).map((t) => t.kind).sort();
    await c.prisma.growthTouchQuarantine.create({ data: { touchId: a.id, source: 'FRAUD_ENGINE' } });
    await audit(b.id, new Date());
    expect(await kinds()).toEqual(['ORGANIC_SEARCH']);
  });

  describe('growth SQL functions and the audit mode', () => {
    const maint = () => c.get(GrowthMaintenanceService);
    const events = async () => (await c.prisma.outboxEvent.findMany({ where: { type: AUDIT_RECORDED_EVENT }, orderBy: { createdAt: 'asc' } }));
    const auditRows = (action: string) => c.prisma.auditLog.findMany({ where: { action } });

    it('mode off (default): purge writes the two AuditLog rows exactly as before and no outbox event', async () => {
      await maint().purgeExpired();
      expect((await auditRows('growth.purge_expired')).map((r) => [r.actor, r.resource, r.resourceId])).toEqual([['system:growth', 'GrowthRetention', null]]);
      expect(await auditRows('growth.purge_expired_v2')).toHaveLength(1);
      expect(await events()).toHaveLength(0);
    });

    it('mode outbox: purge writes two OutboxEvent rows the owner parses (actor profile), no AuditLog row; erase writes one with the sha256 of the sub', async () => {
      process.env[MODE] = 'outbox';
      await maint().purgeExpired();
      expect(await c.prisma.auditLog.count()).toBe(0);
      const ev = await events();
      expect(ev).toHaveLength(2);
      const rows = ev.map((e) => {
        const p = e.payload as { sourceDb: string; targets: string[]; data: unknown };
        expect([e.aggregateType, e.aggregateId, e.target, e.status, p.sourceDb, p.targets]).toEqual(['AuditLog', 'kiorly', 'DB:PLATFORM', 'PENDING', 'MARKETPLACE', ['PLATFORM']]);
        const row = parseAuditEvent(p.data, 'actor');
        expect(e.dedupeKey).toBe(`audit:${row.id}`);
        return row;
      });
      expect(rows.map((x) => x.action).sort()).toEqual(['growth.purge_expired', 'growth.purge_expired_v2']);
      expect(rows.every((x) => x.actor === 'system:growth' && x.resource === 'GrowthRetention' && x.resourceId === null && typeof x.metadata === 'object' && x.metadata !== null)).toBe(true);
      await seedTouch(c, { kind: 'ORGANIC_SEARCH', sub: 'sub_erase' });
      await maint().eraseSubject('sub_erase');
      const erase = (await events()).map((e) => parseAuditEvent((e.payload as { data: unknown }).data, 'actor')).filter((x) => x.action === 'growth.erase_subject');
      expect(erase.map((x) => [x.resource, x.resourceId])).toEqual([['GrowthSubject', createHash('sha256').update('sub_erase', 'utf8').digest('hex')]]);
      expect(JSON.stringify(await events())).not.toContain('sub_erase');
      expect(await c.prisma.auditLog.count()).toBe(0);
    });

    it('mode outbox: a failing outbox insert aborts the erase and rolls it back whole (0 partial erasures)', async () => {
      process.env[MODE] = 'outbox';
      await seedTouch(c, { kind: 'ORGANIC_SEARCH', sub: 'sub_keep' });
      await pg.query(`CREATE FUNCTION p12_26_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'p12-26 injected outbox failure'; END $$;
        CREATE TRIGGER p12_26_fail_outbox BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION p12_26_fail_outbox();`);
      try {
        await expect(maint().eraseSubject('sub_keep')).rejects.toThrow(/p12-26 injected outbox failure/);
      } finally { await pg.query('DROP TRIGGER p12_26_fail_outbox ON "OutboxEvent"; DROP FUNCTION p12_26_fail_outbox();'); }
      expect(await c.prisma.growthTouchpoint.count({ where: { sub: 'sub_keep' } })).toBe(1);
      expect(await events()).toHaveLength(0);
    });

    it('an invalid setting value raises inside the function, not a silent fallback to either path', async () => {
      await expect(pg.query(`BEGIN; SELECT set_config('kx.audit_outbox_mode', 'maybe', true); SELECT growth_purge_expired_v2(now()); COMMIT;`)).rejects.toThrow(/kx\.audit_outbox_mode must be "off" or "outbox"/);
      await pg.query('ROLLBACK');
      expect(await c.prisma.auditLog.count()).toBe(0);
    });
  });
});
