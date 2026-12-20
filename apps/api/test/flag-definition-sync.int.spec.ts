import { createCtx, TestCtx } from './harness';
import { FLAG_CATALOGUE, FlagDefinitionSyncService, syncableCatalogue } from '@kiorly/platform/control-plane/control-plane-public';

const PASSPORT = ['clinic.passport_portal_v1', 'clinic.passport_identity_v1', 'pharmacy.passport_portal', 'lab.passport_portal', 'radiology.passport_portal_v1', 'dental.passport_portal'];

/** Definition sync against a real database: definitions only, idempotent, lock-safe, no value/gate/audit written, snapshot version moves only on change. */
describe('flag definition sync (catalogue to FlagDefinition)', () => {
  let c: TestCtx;
  let sync: FlagDefinitionSyncService;
  const want = () => syncableCatalogue(FLAG_CATALOGUE).length;
  beforeAll(async () => { c = await createCtx({ devMarketGate: false }); sync = c.app.get(FlagDefinitionSyncService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const counts = async () => ({ values: await c.prisma.flagValue.count(), gates: await c.prisma.flagGateEvidence.count(), audits: await c.prisma.flagAudit.count(), products: await c.prisma.productRegistration.count() });
  const version = async () => (await c.prisma.controlState.findUnique({ where: { id: 1 } }))!.version;

  it('creates one definition per catalogue key on an empty table, writes nothing else, and is a no-op the second time', async () => {
    await c.prisma.flagDefinition.deleteMany();
    const before = await counts();
    const v0 = await version();
    const r1 = await sync.syncNow();
    expect(r1).toMatchObject({ ok: true, updated: 0 });
    expect(r1.created).toBe(want());
    expect(await c.prisma.flagDefinition.count()).toBe(want());
    expect(await counts()).toEqual(before);
    const v1 = await version();
    expect(v1).toBeGreaterThan(v0);
    const r2 = await sync.syncNow();
    expect(r2).toMatchObject({ ok: true, created: 0, updated: 0 });
    expect(await version()).toBe(v1);
    expect((await sync.drift()).drift).toBe(0);
    for (const k of PASSPORT) {
      const row = await c.prisma.flagDefinition.findUnique({ where: { key: k } });
      expect(row).toMatchObject({ launchLocked: true, class: 'LAUNCH_LOCKED' });
      expect((await c.flags.evaluate(k, { market: 'EG' })).effective).toBe(false); // locked, no gate: stays OFF
    }
  });

  it('repairs a missing row and a drifted row, leaves a runtime-registered row alone, and never writes values or gates', async () => {
    await c.prisma.flagDefinition.delete({ where: { key: 'clinic.passport_portal_v1' } });
    await c.prisma.flagDefinition.update({ where: { key: 'clinic.passport_identity_v1' }, data: { whenOff: 'drifted' } });
    await c.prisma.flagDefinition.create({ data: { key: 'runtime.fixture_flag', product: 'all', class: 'MODULE', scopes: ['GLOBAL'], dependsOn: [], description: 'fixture' } });
    const before = await counts();
    const d = await sync.drift();
    expect(d.missingInDatabase).toContain('clinic.passport_portal_v1');
    expect(d.changed).toContain('clinic.passport_identity_v1');
    expect(d.notInCode).toContain('runtime.fixture_flag');
    expect((await sync.syncNow()).ok).toBe(true);
    expect((await c.prisma.flagDefinition.findUnique({ where: { key: 'clinic.passport_portal_v1' } }))).not.toBeNull();
    expect((await c.prisma.flagDefinition.findUnique({ where: { key: 'clinic.passport_identity_v1' } }))!.whenOff).not.toBe('drifted');
    expect((await c.prisma.flagDefinition.findUnique({ where: { key: 'runtime.fixture_flag' } }))).not.toBeNull();
    expect(await counts()).toEqual(before);
    expect((await sync.drift()).drift).toBe(0);
  });

  it('concurrent runs (several API tasks) do not race: no error, no duplicate, one set of rows', async () => {
    await c.prisma.flagDefinition.deleteMany();
    const rs = await Promise.all([sync.syncNow(), sync.syncNow(), sync.syncNow(), sync.syncNow()]);
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(await c.prisma.flagDefinition.count()).toBe(want());
  });

  it('the admin list shows the Passport keys to platform_owner and the drift report is admin-only', async () => {
    await c.prisma.flagDefinition.deleteMany();
    await sync.syncNow();
    const owner = await c.as('owner_1', { roles: ['platform_owner'] });
    const list = (await c.http().get('/api/v1/admin/flags').set(owner).expect(200)).body as Array<{ key: string }>;
    for (const k of PASSPORT) expect(list.map((f) => f.key)).toContain(k);
    const drift = (await c.http().get('/api/v1/admin/flags/definition-drift').set(owner).expect(200)).body;
    expect(drift.drift).toBe(0);
    await c.http().get('/api/v1/admin/flags/definition-drift').set(await c.as('p')).expect(403);
  });

  it('a failing sync is reported, not thrown, and the next run recovers', async () => {
    const spy = jest.spyOn(c.prisma, '$transaction' as never).mockRejectedValueOnce(new Error('boom') as never);
    const r = await sync.syncNow();
    spy.mockRestore();
    expect(r.ok).toBe(false);
    expect(sync.getStatus()).toMatchObject({ lastOk: false });
    expect((await sync.syncNow()).ok).toBe(true);
    expect(sync.getStatus()).toMatchObject({ lastOk: true, lastError: null });
  });
});
