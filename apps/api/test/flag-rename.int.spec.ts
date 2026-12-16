import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCtx, TestCtx } from './harness';
import { FLAG_ALIASES, FLAG_CATALOGUE } from '../src/control-plane/control-plane-public';

/** kiorex.* -> kiorly.* flag-key rename: the additive migration and the alias, against a real database (fixtures only, no real data). */
const SQL = readFileSync(join(__dirname, '../prisma/migrations/20271216090000_flag_keys_kiorly_additive/migration.sql'), 'utf8');
const statements = SQL.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);

describe('flag key rename kiorex.* -> kiorly.* (additive migration + alias)', () => {
  let c: TestCtx;
  let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx({ devMarketGate: false }); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); admin = await c.as('admin_1', { roles: ['ops_admin', 'super_admin'] }); });

  const runMigration = () => c.prisma.$transaction(async (tx) => { for (const s of statements) await tx.$executeRawUnsafe(s); });
  const effective = async (key: string, market?: string) => (await c.flags.evaluate(key, market ? { market } : {})).effective;

  /** Turn the freshly seeded database into the pre-migration one: legacy definition rows only, with data under the old names. */
  async function preMigrationState() {
    const defs = await c.prisma.flagDefinition.findMany({ where: { key: { in: Object.values(FLAG_ALIASES) } } });
    for (const d of defs) {
      const { key, createdAt, ...rest } = d;
      await c.prisma.flagDefinition.create({ data: { ...rest, key: Object.entries(FLAG_ALIASES).find(([, n]) => n === key)![0], dependsOn: d.dependsOn.map((x) => Object.entries(FLAG_ALIASES).find(([, n]) => n === x)?.[0] ?? x), createdAt } });
    }
    await c.prisma.flagDefinition.deleteMany({ where: { key: { in: Object.values(FLAG_ALIASES) } } });
    c.flags.invalidate();
  }

  it('copies definitions, values, gate evidence, audit and change requests; keeps the old rows; changes no flag state; is idempotent', async () => {
    await preMigrationState();
    // legacy data: a plain flag OFF globally + one market, a locked flag with and without evidence, a money-path request, audit rows
    const mk = (flagKey: string, scope: string, scopeId: string, value: string) => c.prisma.flagValue.create({ data: { flagKey, scope, scopeId, value, reason: 'fixture', ticket: 'T-1', setBy: 'fixture' } });
    await mk('kiorex.reviews', 'GLOBAL', '', 'OFF');
    await mk('kiorex.marketplace', 'MARKET', 'SA', 'OFF');
    await mk('kiorex.record_vault', 'GLOBAL', '', 'ON');
    await c.prisma.flagGateEvidence.create({ data: { flagKey: 'kiorex.home_visits', gateId: 'GHV1', approver: 'fixture', approvedOn: new Date(), documentUrl: 'https://example.invalid/doc', recordedBy: 'fixture' } });
    await c.prisma.flagChangeRequest.create({ data: { id: 'req_fixture', flagKey: 'kiorex.pay_deposits', scope: 'GLOBAL', scopeId: '', value: 'OFF', reason: 'fixture', ticket: 'T-2', requestedBy: 'fixture' } });
    await c.prisma.flagAudit.create({ data: { id: 'aud_fixture', flagKey: 'kiorex.reviews', scope: 'GLOBAL', scopeId: '', oldValue: 'ON', newValue: 'OFF', actor: 'fixture', event: 'TOGGLE' } });
    c.flags.invalidate();
    const before = { reviews: await effective('kiorex.reviews'), mkSA: await effective('kiorex.marketplace', 'SA'), mkEG: await effective('kiorex.marketplace', 'EG'), vault: await effective('kiorex.record_vault'), hv: await effective('kiorex.home_visits'), dep: await effective('kiorex.pay_deposits') };
    // Fallback before the copy: the NEW key already reads the legacy decision (a deploy ahead of the migration loses nothing).
    expect(await effective('kiorly.reviews')).toBe(before.reviews);
    expect(before.reviews).toBe(false);

    await runMigration();
    c.flags.invalidate();

    const n = Object.keys(FLAG_ALIASES).length;
    expect(await c.prisma.flagDefinition.count({ where: { key: { in: Object.values(FLAG_ALIASES) } } })).toBe(n);
    expect(await c.prisma.flagDefinition.count({ where: { key: { in: Object.keys(FLAG_ALIASES) } } })).toBe(n); // legacy rows kept
    for (const cat of FLAG_CATALOGUE.filter((f) => f.key.startsWith('kiorly.'))) {
      const row = (await c.prisma.flagDefinition.findUnique({ where: { key: cat.key } }))!;
      expect({ lock: row.launchLocked, money: row.moneyPath, product: row.product, deps: row.dependsOn, gates: row.gateIds }).toEqual({ lock: !!cat.launchLocked, money: !!cat.moneyPath, product: cat.product, deps: cat.dependsOn, gates: cat.gateIds ?? [] });
    }
    expect(await c.prisma.flagValue.findUnique({ where: { flagKey_scope_scopeId: { flagKey: 'kiorly.reviews', scope: 'GLOBAL', scopeId: '' } } })).toMatchObject({ value: 'OFF', reason: 'fixture' });
    expect(await c.prisma.flagValue.findUnique({ where: { flagKey_scope_scopeId: { flagKey: 'kiorex.reviews', scope: 'GLOBAL', scopeId: '' } } })).not.toBeNull();
    expect(await c.prisma.flagGateEvidence.count({ where: { flagKey: 'kiorly.home_visits', gateId: 'GHV1' } })).toBe(1);
    expect(await c.prisma.flagChangeRequest.findFirst({ where: { flagKey: 'kiorly.pay_deposits', status: 'PENDING' } })).not.toBeNull();
    expect(await c.prisma.flagChangeRequest.findUnique({ where: { id: 'req_fixture' } })).not.toBeNull();
    expect(await c.prisma.flagAudit.count({ where: { flagKey: 'kiorly.reviews', event: 'TOGGLE' } })).toBe(1);

    // state is unchanged through either name
    expect({ reviews: await effective('kiorly.reviews'), mkSA: await effective('kiorly.marketplace', 'SA'), mkEG: await effective('kiorly.marketplace', 'EG'), vault: await effective('kiorly.record_vault'), hv: await effective('kiorly.home_visits'), dep: await effective('kiorly.pay_deposits') }).toEqual(before);
    expect({ reviews: await effective('kiorex.reviews'), hv: await effective('kiorex.home_visits') }).toEqual({ reviews: before.reviews, hv: before.hv });
    // a launch-locked flag with only one of its two gates stays OFF; one with no evidence stays OFF
    expect(await effective('kiorly.home_visits')).toBe(false);
    expect(await effective('kiorly.ai_navigation')).toBe(false);

    const counts = async () => [await c.prisma.flagDefinition.count(), await c.prisma.flagValue.count(), await c.prisma.flagGateEvidence.count(), await c.prisma.flagChangeRequest.count(), await c.prisma.flagAudit.count()];
    const once = await counts();
    await runMigration();
    expect(await counts()).toEqual(once);
  });

  it('launch-locked flags are never turned ON by the rename (no evidence anywhere => still AWAITING_GATE under both names)', async () => {
    await preMigrationState();
    await runMigration();
    c.flags.invalidate();
    for (const [old, now] of Object.entries(FLAG_ALIASES)) {
      const d = FLAG_CATALOGUE.find((f) => f.key === now)!;
      if (!d.launchLocked) continue;
      for (const k of [old, now]) { const r = await c.flags.evaluate(k, {}); expect(r.effective).toBe(false); }
    }
    expect(await c.prisma.flagGateEvidence.count()).toBe(0);
  });

  it('admin list and gate board show only kiorly.* keys; the old key is accepted on the API and writes the new key', async () => {
    await preMigrationState();
    await runMigration();
    c.flags.invalidate();
    const list = (await c.http().get('/api/v1/admin/flags').set(admin).expect(200)).body as Array<{ key: string }>;
    expect(list.filter((f) => f.key.startsWith('kiorex.'))).toEqual([]);
    expect(list.filter((f) => f.key.startsWith('kiorly.')).length).toBeGreaterThanOrEqual(Object.keys(FLAG_ALIASES).length);
    await c.http().put('/api/v1/admin/flags/kiorex.reviews/values').set(admin).send({ scope: 'GLOBAL', value: 'OFF', reason: 'alias test', ticket: 'T-9' }).expect(200);
    expect(await c.prisma.flagValue.findUnique({ where: { flagKey_scope_scopeId: { flagKey: 'kiorly.reviews', scope: 'GLOBAL', scopeId: '' } } })).toMatchObject({ value: 'OFF' });
    expect(await c.prisma.flagValue.count({ where: { flagKey: 'kiorex.reviews' } })).toBe(0);
    expect(await c.prisma.flagAudit.count({ where: { flagKey: 'kiorly.reviews', event: 'TOGGLE' } })).toBe(1);
    expect(await effective('kiorex.reviews')).toBe(false);
  });

  it('product snapshots keep the legacy names on the wire by default (live Clinic ships the old contracts catalogue)', async () => {
    const snap = await c.flags.snapshot('kiorly-clinic');
    const keys = snap.body.flags.map((f: { key: string }) => f.key);
    expect(keys).toContain('kiorex.marketplace');
    expect(keys).not.toContain('kiorly.marketplace');
    const listing = snap.body.flags.find((f: { key: string }) => f.key === 'clinic.kiorex_listing');
    expect(listing?.dependsOn).toEqual(['kiorex.marketplace']);
  });

  it('public effective flags answer under both names with the same decision (installed web/mobile builds still read kiorex.*)', async () => {
    await c.http().put('/api/v1/admin/flags/kiorly.reviews/values').set(admin).send({ scope: 'GLOBAL', value: 'OFF', reason: 'compat', ticket: 'T-3' }).expect(200);
    const flags = (await c.http().get('/api/v1/flags/effective').expect(200)).body.flags;
    expect(flags['kiorly.reviews']).toMatchObject({ enabled: false });
    expect(flags['kiorex.reviews']).toEqual(flags['kiorly.reviews']);
    for (const [old, now] of Object.entries(FLAG_ALIASES)) if (flags[now]) expect(flags[old]).toEqual(flags[now]);
  });
});
