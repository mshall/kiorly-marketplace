import 'reflect-metadata';
import { SurgicalCareController, SurgicalTravelController } from './surgical-care.controller';
import { SURGICAL_OP_KEY, SURGICAL_POLICIES, SurgicalPolicyGuard } from './surgical-care.policy';
import { SurgicalCareService } from './surgical-care.service';
import { ROLES_KEY } from '@kiorly/platform/common/auth';

/** D1: route inventory. Every route of both controllers has an explicit, registered operation policy; nothing is inherited from a class-level role list. */
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
function inventory() {
  const rows: Array<{ route: string; handler: string; op?: string }> = [];
  for (const ctl of [SurgicalCareController, SurgicalTravelController]) {
    const base = Reflect.getMetadata('path', ctl) as string;
    for (const name of Object.getOwnPropertyNames(ctl.prototype)) {
      if (name === 'constructor') continue;
      const fn = (ctl.prototype as unknown as Record<string, object>)[name]!;
      const m = Reflect.getMetadata('method', fn) as number | undefined;
      if (m === undefined) continue;
      rows.push({ route: `${METHODS[m]} /${base}/${Reflect.getMetadata('path', fn)}`, handler: `${ctl.name}.${name}`, op: Reflect.getMetadata(SURGICAL_OP_KEY, fn) as string | undefined });
    }
  }
  return rows;
}

describe('surgical operation policy registry (D1)', () => {
  it('every route declares an operation that exists in the registry (deny by default)', () => {
    const rows = inventory();
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter((r) => !r.op || !SURGICAL_POLICIES[r.op]).map((r) => r.route)).toEqual([]);
  });
  it('no controller carries a class-level role list and both use the policy guard', () => {
    for (const ctl of [SurgicalCareController, SurgicalTravelController]) {
      expect(Reflect.getMetadata(ROLES_KEY, ctl)).toBeUndefined();
      expect((Reflect.getMetadata('__guards__', ctl) as unknown[]).includes(SurgicalPolicyGuard)).toBe(true);
    }
  });
  it('every registry entry is used by a route and no clinical operation lists an ops/finance/partner role', () => {
    const used = new Set(inventory().map((r) => r.op));
    expect(Object.keys(SURGICAL_POLICIES).filter((k) => !used.has(k))).toEqual([]);
    for (const [k, p] of Object.entries(SURGICAL_POLICIES)) {
      if (k.startsWith('clinical.') && p.scope === 'ASSIGNED_CLINICIAN') expect(p.roles.every((r) => ['clinician', 'surgeon', 'doctor'].includes(r))).toBe(true);
      expect(p.purpose.length).toBeGreaterThan(5);
    }
  });
  it('maker-checker operations are declared with an audit trail', () => {
    for (const p of Object.values(SURGICAL_POLICIES)) if (p.makerChecker) expect(p.audit).toBe(true);
  });
});

describe('fixture payment fails closed (D5)', () => {
  const ok = { SURGICAL_FIXTURE_PAYMENT: 'synthetic', NODE_ENV: 'test' } as NodeJS.ProcessEnv;
  it('allowed only when explicitly synthetic and every environment label is synthetic', () => {
    expect(SurgicalCareService.fixturePaymentAllowed(ok)).toBe(true);
    expect(SurgicalCareService.fixturePaymentAllowed({ ...ok, SURGICAL_FIXTURE_PAYMENT: undefined })).toBe(false);
    expect(SurgicalCareService.fixturePaymentAllowed({ SURGICAL_FIXTURE_PAYMENT: 'synthetic' } as NodeJS.ProcessEnv)).toBe(false); // unknown environment: closed
    for (const l of ['production', 'prod', 'pilot', 'live', 'staging', 'preview', '']) expect(SurgicalCareService.fixturePaymentAllowed({ ...ok, KIORLY_ENV: l || 'x' })).toBe(false);
    expect(SurgicalCareService.fixturePaymentAllowed({ ...ok, SECRET_ENVIRONMENT: 'prod' })).toBe(false);
    expect(SurgicalCareService.fixturePaymentAllowed({ ...ok, KX_PAY_ENVIRONMENT: 'LIVE' })).toBe(false);
  });
});
