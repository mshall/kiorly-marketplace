import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ExecutionContext } from '@nestjs/common';
import { APP_GUARD, MetadataScanner, Reflector } from '@nestjs/core';
import { AppModule } from '../app.module';
import { EmpiModule } from '@kiorly/platform/empi/empi-public';
import { routeKeyOf } from '@kiorly/platform/auth/auth-public';
import { CONTROL_CENTER_EMERGENCY_GATES, type EmergencyGate } from '@kiorly/platform/ops/control-center-emergency-gates';
import { ControlCenterEmergencyGuard } from '@kiorly/platform/ops/control-center-emergency.guard';
import { appRoots, selectRoots, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { KERNEL_SERVED_GATE_DROPS, kernelServed, kernelServedGateDropped, marketplaceEmergencyGates, providerServed } from '../ops/inventory-zone';

/**
 * P12-28-E E-1, ruling 20261228T0300Z Option A. (a) The marketplace inventory drops exactly the two named EMPI migration gates, each only while the committed gateway map
 * proves it kernelServed; any other kernel-served gate still fails the marketplace parity. (b) Owner-composition parity: each dropped gate's route is mounted in the owner
 * role composition (role `all` mounts the monolith AppModule, selectRoots('all') = every AppModule root, no exclusion allowed) by an EmpiModule controller handler whose
 * route key is the gate route, AND the owner graph registers ControlCenterEmergencyGuard as APP_GUARD, AND that guard refuses the handler with 403 FEATURE_DISABLED when
 * the gate's switch is off. A missing mount, a missing guard, a renamed route or a public handler each fails here.
 */
const API = resolve(__dirname, '../..');
const routeMap = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8')) as { kernelOwnerRules: Array<{ pattern: string; regex: string; dirs: string[] }> };
const NAMED = ['POST admin/empi/migration/apply', 'POST admin/empi/migration/:runId/rollback'];
const nameOf = (r: unknown): string => String((((r as { module?: unknown }).module ?? r) as { name?: unknown }).name);

const reflector = new Reflector();
const scanner = new MetadataScanner();
type GraphNode = { cls: object; controllers: object[]; providers: unknown[] };
const unwrapRef = (m: unknown): unknown => ((m as { forwardRef?: () => unknown })?.forwardRef ? (m as { forwardRef: () => unknown }).forwardRef() : m);
/** Every module of a Nest composition (static and dynamic imports, forwardRef), with its controllers and providers, read from Nest module metadata. */
const graphOf = (root: unknown): GraphNode[] => {
  const out: GraphNode[] = [];
  const seen = new Set<object>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const m = unwrapRef(stack.pop());
    if (!m || typeof (m as { then?: unknown }).then === 'function') continue;
    const dyn = m as { module?: object; imports?: unknown[]; controllers?: object[]; providers?: unknown[] };
    const cls = (dyn.module ?? m) as object;
    if (seen.has(cls)) continue;
    seen.add(cls);
    const meta = (k: string): unknown[] => reflector.get<unknown[] | undefined>(k, cls as never) ?? [];
    const extra = (xs: unknown[] | undefined) => (dyn.module ? xs ?? [] : []);
    out.push({ cls, controllers: [...meta('controllers'), ...extra(dyn.controllers)] as object[], providers: [...meta('providers'), ...extra(dyn.providers)] });
    stack.push(...meta('imports'), ...extra(dyn.imports));
  }
  return out;
};
type Mount = { module: string; controller: object; handler: object; routeKey: string };
const mountsOf = (nodes: GraphNode[]): Mount[] =>
  nodes.flatMap((n) => n.controllers.flatMap((c) => {
    const proto = (c as { prototype: object }).prototype;
    return scanner.getAllMethodNames(proto).flatMap((h) => {
      const handler = (proto as Record<string, object>)[h];
      const routeKey = routeKeyOf(c, handler);
      return routeKey ? [{ module: nameOf(n.cls), controller: c, handler, routeKey }] : [];
    });
  }));
const hasEmergencyGuard = (nodes: GraphNode[]) => nodes.some((n) => n.providers.some((p) => (p as { provide?: unknown }).provide === APP_GUARD && (p as { useClass?: unknown }).useClass === ControlCenterEmergencyGuard));
const SWITCH = 'CONTROL_CENTER_ADMIN_WRITES_ENABLED';
const guardOutcome = async (m: Mount, switchValue: string): Promise<{ allowed: boolean; status?: number; code?: string }> => {
  const before = process.env[SWITCH];
  process.env[SWITCH] = switchValue;
  const ctx = { getType: () => 'http', getHandler: () => m.handler, getClass: () => m.controller, switchToHttp: () => ({ getRequest: () => ({ user: { sub: 'usr_fixture' } }) }) } as unknown as ExecutionContext;
  try {
    return { allowed: await new ControlCenterEmergencyGuard(reflector).canActivate(ctx) };
  } catch (e) {
    const err = e as { getStatus?: () => number; getResponse?: () => { code?: string } };
    return { allowed: false, status: err.getStatus?.(), code: err.getResponse?.()?.code };
  } finally {
    if (before === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = before;
  }
};
/** Findings for one composition: [] only when every dropped gate is mounted by an EmpiModule handler under its exact route key and the composition registers the emergency guard. */
const ownerParityFindings = (root: unknown, drops: readonly string[]): string[] => {
  const nodes = graphOf(root);
  const mounts = mountsOf(nodes);
  const findings: string[] = [];
  if (!hasEmergencyGuard(nodes)) findings.push('owner composition registers no ControlCenterEmergencyGuard APP_GUARD');
  for (const route of drops) {
    const hits = mounts.filter((m) => m.routeKey === route);
    if (hits.length !== 1) findings.push(`${route}: ${hits.length} owner mounts (expected 1)`);
    else if (hits[0].module !== 'EmpiModule') findings.push(`${route}: mounted by ${hits[0].module}, not EmpiModule`);
    if (!CONTROL_CENTER_EMERGENCY_GATES.some((g) => g.route === route)) findings.push(`${route}: not an emergency gate`);
  }
  return findings;
};

describe('P12-28-E E-1 ruling 20261228T0300Z Option A: named kernel-served emergency-gate drop and owner-composition parity', () => {
  beforeAll(() => { useAppModule(AppModule); });

  describe('(a) marketplaceEmergencyGates drops exactly the two named gates, each map-proven kernelServed', () => {
    it('the drop list is exactly the two named routes, both are real emergency gates and both are kernelServed by the committed map through the admin/empi rule', () => {
      expect([...KERNEL_SERVED_GATE_DROPS]).toEqual(NAMED);
      expect(Object.isFrozen(KERNEL_SERVED_GATE_DROPS)).toBe(true);
      for (const route of NAMED) {
        expect([route, CONTROL_CENTER_EMERGENCY_GATES.filter((g) => g.route === route).map((g) => g.capability)]).toEqual([route, ['adminWrites']]);
        expect([route, kernelServed(route), providerServed(route)]).toEqual([route, true, false]);
      }
      expect(routeMap.kernelOwnerRules.filter((r) => r.pattern === 'admin/empi')).toEqual([{ pattern: 'admin/empi', regex: '^/api/v1/admin/empi(/.*)?$', dirs: ['empi'] }]);
    });

    it('the real gate set loses exactly the provider-served gates and the two named gates, nothing else', () => {
      const kept = marketplaceEmergencyGates().map((g) => g.route);
      const dropped = CONTROL_CENTER_EMERGENCY_GATES.map((g) => g.route).filter((r) => !kept.includes(r));
      expect(dropped.filter((r) => !providerServed(r))).toEqual(NAMED);
      expect(kept.length).toBe(CONTROL_CENTER_EMERGENCY_GATES.length - CONTROL_CENTER_EMERGENCY_GATES.filter((g) => providerServed(g.route)).length - 2);
    });

    it('a third, hypothetical kernel-served gate is NOT dropped (no pattern drop): the parity check still sees it', () => {
      const third: EmergencyGate = { route: 'POST admin/empi/masters/:kupid/suspend', capability: 'adminWrites', category: 'suspension' };
      const fourth: EmergencyGate = { route: 'POST admin/policy/publish', capability: 'adminWrites', category: 'cc_admin_write' };
      for (const g of [third, fourth]) expect([g.route, kernelServed(g.route), kernelServedGateDropped(g.route)]).toEqual([g.route, true, false]);
      const named = CONTROL_CENTER_EMERGENCY_GATES.filter((g) => NAMED.includes(g.route));
      expect(marketplaceEmergencyGates([...named, third, fourth]).map((g) => g.route)).toEqual([third.route, fourth.route]);
    });

    it('a named gate the map no longer proves kernelServed is NOT dropped (the name alone is not enough)', () => {
      for (const route of NAMED) expect([route, kernelServedGateDropped(route, () => false)]).toEqual([route, false]);
      expect(kernelServedGateDropped('POST admin/empi/migration/apply/', () => true)).toBe(false);
      expect(kernelServedGateDropped('post admin/empi/migration/apply', () => true)).toBe(false);
    });
  });

  describe('(b) owner-composition parity: each dropped gate route is mounted WITH its emergency gate in the owner role composition', () => {
    it('the owner role mounts every AppModule root (EmpiModule included) and refuses exclusions', () => {
      expect(selectRoots('all').active).toEqual(appRoots());
      expect(selectRoots('all').active).toContain(EmpiModule);
      expect(() => selectRoots('all', appRoots(), undefined, [{ module: 'EmpiModule', reason: 'x', servedBy: 'platform' }])).toThrow(/not allowed for role "all"/);
    });

    it('the owner composition (AppModule) has no parity finding: one EmpiModule mount per dropped route and the emergency guard registered', () => {
      expect(ownerParityFindings(AppModule, KERNEL_SERVED_GATE_DROPS)).toEqual([]);
    });

    it('the owner guard refuses each dropped route with 403 FEATURE_DISABLED when adminWrites is off, and lets it through when on (the handler is not public)', async () => {
      const mounts = mountsOf(graphOf(AppModule));
      for (const route of KERNEL_SERVED_GATE_DROPS) {
        const m = mounts.find((x) => x.routeKey === route) as Mount;
        expect([route, await guardOutcome(m, 'false')]).toEqual([route, { allowed: false, status: 403, code: 'FEATURE_DISABLED' }]);
        expect([route, await guardOutcome(m, 'true')]).toEqual([route, { allowed: true }]);
      }
    });

    it('mutants: a composition without EmpiModule, without the guard, or a drop naming an unmounted route each has findings', () => {
      class OwnerWithoutEmpi {}
      const rootsNoEmpi = appRoots().filter((r) => r !== EmpiModule);
      const noEmpi = { module: OwnerWithoutEmpi, imports: rootsNoEmpi };
      expect(graphOf(noEmpi).some((n) => n.cls === EmpiModule)).toBe(false);
      expect(ownerParityFindings(noEmpi, KERNEL_SERVED_GATE_DROPS)).toEqual(NAMED.map((r) => `${r}: 0 owner mounts (expected 1)`));
      class OwnerOnlyEmpi {}
      expect(ownerParityFindings({ module: OwnerOnlyEmpi, imports: [EmpiModule] }, KERNEL_SERVED_GATE_DROPS)).toEqual(['owner composition registers no ControlCenterEmergencyGuard APP_GUARD']);
      expect(ownerParityFindings(AppModule, [...KERNEL_SERVED_GATE_DROPS, 'POST admin/empi/migration/replay'])).toEqual(['POST admin/empi/migration/replay: 0 owner mounts (expected 1)', 'POST admin/empi/migration/replay: not an emergency gate']);
    });
  });
});
