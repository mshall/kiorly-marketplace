import { flagGate } from '@kiorly/engines';
import { CATALOGUE_CODE_DEFAULTS, lookupCodeDefault } from '@kiorly/contracts';
const orgScopeOf = (k: string) => lookupCodeDefault(CATALOGUE_CODE_DEFAULTS, k)?.orgScope;
const scopedOf = (k: string) => !!orgScopeOf(k);
import { createCtx, TestCtx } from './harness';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';

/**
 * G-P1-04 / E06: Kiorly is the flag control plane and keeps its evaluator (persisted values, gate evidence, cohorts, emergency overrides). Every product
 * evaluates the SIGNED SNAPSHOT Kiorly serves with the shared @kiorly/engines flagGate. This parity test proves the two never disagree: for every flag of
 * every product snapshot, at global, market and organisation scope, with values switched OFF at each layer.
 */
describe('G-P1-04 flag gate parity: control plane vs shared engine on the served snapshot', () => {
  let c: TestCtx; let flags: FlagsService;
  beforeAll(async () => { c = await createCtx(); flags = c.get(FlagsService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const products = async () => (await c.prisma.productRegistration.findMany({ select: { product: true } })).map((p) => p.product);
  async function mismatches() {
    const out: string[] = [];
    for (const product of await products()) {
      const snap = (await flags.snapshot(product)).body as any;
      // definitions carry the contract orgScope (engines 0.13.1), so Nurse and Physio flags fail closed in the engine exactly as in the control plane
      const defs = snap.flags.map((f: any) => ({ key: f.key, dependsOn: f.dependsOn ?? [], launchLocked: !!f.launchLocked, ...(orgScopeOf(f.key) ? { orgScope: orgScopeOf(f.key) } : {}) }));
      for (const f of snap.flags) for (const ctx of [{}, { market: 'EG' }, { market: 'SA' }, { orgId: 'tn_1', market: 'EG' }, { orgId: 'tn_2', market: 'EG' }]) {
        const a = (await flags.evaluate(f.key, ctx)).effective;
        const b = flagGate.evaluate(snap, defs, f.key, ctx, { safetyKeys: [] }).enabled;
        if (a !== b) out.push(`${product} ${f.key} ${JSON.stringify(ctx)} control=${a} engine=${b}`);
      }
    }
    return out;
  }
  const admin = async () => c.as('sa1', { roles: ['super_admin'] });
  const off = async (key: string, body: Record<string, unknown>) => c.http().put(`/api/v1/admin/flags/${key}/values`).set(await admin()).send({ value: 'OFF', reason: 'parity test', ticket: 'T-1', emergency: true, ...body }).expect(200);

  it('agrees on the seeded catalogue', async () => {
    expect(await products()).not.toHaveLength(0);
    expect(await mismatches()).toEqual([]);
  });

  it('org-scoped flags stay OFF in the control plane without an organisation edition or pack (fail closed)', async () => {
    const scoped = (await flags.snapshot('kiorly-clinic')).body as any;
    const keys = scoped.flags.map((f: any) => f.key).filter((k: string) => scopedOf(k));
    expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) for (const ctx of [{}, { market: 'EG' }, { orgId: 'tn_1', market: 'EG' }]) expect({ k, ctx, on: (await flags.evaluate(k, ctx)).effective }).toEqual({ k, ctx, on: false });
  });

  it('agrees after OFF at global, market and organisation scope (dependencies follow)', async () => {
    const snap = (await flags.snapshot((await products())[0]!)).body as any;
    const keys = snap.flags.filter((f: any) => !f.launchLocked).map((f: any) => f.key).slice(0, 3);
    if (keys[0]) await off(keys[0], { scope: 'GLOBAL' });
    if (keys[1]) await off(keys[1], { scope: 'MARKET', scopeId: 'EG' });
    if (keys[2]) await off(keys[2], { scope: 'ORG', scopeId: 'tn_1' });
    flags.invalidate();
    expect(await mismatches()).toEqual([]);
  });
});
