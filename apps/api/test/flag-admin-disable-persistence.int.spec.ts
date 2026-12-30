import { flagGate } from '@kiorly/engines';
import { CATALOGUE_CODE_DEFAULTS, lookupCodeDefault } from '@kiorly/contracts';
const orgScopeOf = (k: string) => lookupCodeDefault(CATALOGUE_CODE_DEFAULTS, k)?.orgScope;
import { createCtx, TestCtx } from './harness';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox.service';

/**
 * Q-205 (G14 slice), Marketplace side: an admin disable is PERSISTED (a brand-new FlagsService built over the same database, i.e. a restart with no cache,
 * still answers OFF), is scoped exactly (global / market / organisation), is carried by the signed snapshot every product evaluates, and the control
 * plane and the shared engine give the same effective answer on that persisted state. Synthetic data only, test database only. FIXTURE_TESTED.
 */
describe('Q-205 flag admin-disable persistence and effective-state parity', () => {
  let c: TestCtx; let flags: FlagsService;
  beforeAll(async () => { c = await createCtx(); flags = c.get(FlagsService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const admin = async () => c.as('sa1', { roles: ['super_admin'] });
  const put = async (key: string, body: Record<string, unknown>) =>
    c.http().put(`/api/v1/admin/flags/${key}/values`).set(await admin()).send({ reason: 'q205', ticket: 'T-205', emergency: true, ...body });
  /** A restart: a new service over the same database, no cache carried over. */
  const restarted = () => new FlagsService(c.prisma, c.get(OutboxService));

  async function togglable(n: number): Promise<Array<{ key: string; product: string }>> {
    const out: Array<{ key: string; product: string }> = [];
    for (const { product } of await c.prisma.productRegistration.findMany({ select: { product: true } })) {
      const snap = (await flags.snapshot(product)).body as any;
      for (const f of snap.flags) {
        if (out.length >= n) return out;
        if (f.launchLocked || (f.dependsOn ?? []).length) continue;
        if ((await flags.evaluate(f.key, {})).effective) out.push({ key: f.key, product });
      }
    }
    return out;
  }

  it('fixture: enough default-effective flags exist to test with', async () => {
    expect((await togglable(3)).length).toBe(3);
  });

  it('GLOBAL OFF survives a restart, is in the served snapshot, the engine agrees, and ON restores it', async () => {
    const [f] = await togglable(1);
    await put(f!.key, { scope: 'GLOBAL', value: 'OFF' }).then((r) => expect(r.status).toBe(200));
    const fresh = restarted();
    expect((await fresh.evaluate(f!.key, {})).effective).toBe(false);
    expect((await fresh.evaluate(f!.key, { market: 'EG' })).effective).toBe(false);
    const snap = (await fresh.snapshot(f!.product)).body as any;
    const row = snap.flags.find((x: any) => x.key === f!.key);
    expect(row.values.global).toBe('OFF');
    const defs = snap.flags.map((x: any) => ({ key: x.key, dependsOn: x.dependsOn ?? [], launchLocked: !!x.launchLocked }));
    expect(flagGate.evaluate(snap, defs, f!.key, {}, { safetyKeys: [] }).enabled).toBe(false);
    await put(f!.key, { scope: 'GLOBAL', value: 'ON' }).then((r) => expect(r.status).toBe(200));
    expect((await restarted().evaluate(f!.key, {})).effective).toBe(true);
    // OFF over an EXISTING row (update path, not create): disabled again after another restart
    await put(f!.key, { scope: 'GLOBAL', value: 'OFF' }).then((r) => expect(r.status).toBe(200));
    expect((await restarted().evaluate(f!.key, {})).effective).toBe(false);
  });

  it('MARKET and ORG OFF persist and stay scoped: other markets and other organisations keep their value', async () => {
    const [a, b] = await togglable(2);
    await put(a!.key, { scope: 'MARKET', scopeId: 'EG', value: 'OFF' }).then((r) => expect(r.status).toBe(200));
    await put(b!.key, { scope: 'ORG', scopeId: 'tn_1', value: 'OFF' }).then((r) => expect(r.status).toBe(200));
    const fresh = restarted();
    expect((await fresh.evaluate(a!.key, { market: 'EG' })).effective).toBe(false);
    expect((await fresh.evaluate(a!.key, { market: 'eg' })).effective).toBe(false);
    expect((await fresh.evaluate(a!.key, { market: 'SA' })).effective).toBe(true);
    expect((await fresh.evaluate(b!.key, { orgId: 'tn_1', market: 'EG' })).effective).toBe(false);
    expect((await fresh.evaluate(b!.key, { orgId: 'tn_2', market: 'EG' })).effective).toBe(true);
    expect((await fresh.evaluate(b!.key, {})).effective).toBe(true);
  });

  it('the disable is audited and the flag version moves (a snapshot consumer can see the change)', async () => {
    const [f] = await togglable(1);
    const before = await flags.currentVersion();
    await put(f!.key, { scope: 'GLOBAL', value: 'OFF' }).then((r) => expect(r.status).toBe(200));
    expect(await restarted().currentVersion()).toBeGreaterThan(before);
    const rows = await restarted().auditQuery({ flagKey: f!.key });
    expect(rows.some((r: any) => r.newValue === 'OFF')).toBe(true);
  });

  it('after three persisted disables, control plane and engine agree for every flag of every product (restarted instance)', async () => {
    const picks = await togglable(3);
    await put(picks[0]!.key, { scope: 'GLOBAL', value: 'OFF' });
    await put(picks[1]!.key, { scope: 'MARKET', scopeId: 'EG', value: 'OFF' });
    await put(picks[2]!.key, { scope: 'ORG', scopeId: 'tn_1', value: 'OFF' });
    const fresh = restarted();
    const out: string[] = [];
    for (const { product } of await c.prisma.productRegistration.findMany({ select: { product: true } })) {
      const snap = (await fresh.snapshot(product)).body as any;
      const defs = snap.flags.map((x: any) => ({ key: x.key, dependsOn: x.dependsOn ?? [], launchLocked: !!x.launchLocked, ...(orgScopeOf(x.key) ? { orgScope: orgScopeOf(x.key) } : {}) }));
      for (const f of snap.flags) for (const ctx of [{}, { market: 'EG' }, { market: 'SA' }, { orgId: 'tn_1', market: 'EG' }, { orgId: 'tn_2', market: 'EG' }]) {
        const a = (await fresh.evaluate(f.key, ctx)).effective;
        const e = flagGate.evaluate(snap, defs, f.key, ctx, { safetyKeys: [] }).enabled;
        if (a !== e) out.push(`${product} ${f.key} ${JSON.stringify(ctx)} control=${a} engine=${e}`);
      }
    }
    expect(out).toEqual([]);
  });
});
