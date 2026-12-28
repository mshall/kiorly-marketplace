import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SetMetadata, type ExecutionContext } from '@nestjs/common';
import { APP_GUARD, MetadataScanner, Reflector } from '@nestjs/core';
import { AppModule } from '../app.module';
import { EmpiModule } from '@kiorly/platform/empi/empi-public';
import { AuthModule, routeKeyOf } from '@kiorly/platform/auth/auth-public';
import { JwtAuthGuard } from '@kiorly/platform/auth/jwt-auth.guard';
import { IS_PUBLIC, OPS_ROLES, ROLES_KEY, STEP_UP_ACR, STEP_UP_KEY, SUPER_ADMIN_ROLES } from '@kiorly/platform/common/auth';
import { FlagGuard, REQUIRES_FLAG } from '@kiorly/platform/control-plane/flag.guard';
import { PassportPartnerAuthService } from '@kiorly/platform/passport/passport-public';
import { CONTROL_CENTER_EMERGENCY_GATES, type EmergencyGate } from '@kiorly/platform/ops/control-center-emergency-gates';
import { ControlCenterEmergencyGuard } from '@kiorly/platform/ops/control-center-emergency.guard';
import { appRoots, selectRoots, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { KERNEL_SERVED_GATE_DROPS, kernelServed, kernelServedGateDropped, marketplaceEmergencyGates, providerServed } from '../ops/inventory-zone';
import { createMarketplaceAppModule, MarketplaceFlagsModule } from '../marketplace-flags-root';
import { serviceExtras, serviceRootExclusions } from '../service-bootstrap';
import { EMPI_OWNER_FLAG } from '../service-exclusions/empi';

/**
 * P12-28-E E-1, ruling 20261228T0300Z Option A. (a) The marketplace inventory drops exactly the two named EMPI migration gates, each only while the committed gateway map
 * proves it kernelServed; any other kernel-served gate still fails the marketplace parity. (b) Owner-composition parity: each dropped gate's route is mounted in the owner
 * role composition (role `all` mounts the monolith AppModule, selectRoots('all') = every AppModule root, no exclusion allowed) by an EmpiModule controller handler whose
 * route key is the gate route, AND the owner graph registers ControlCenterEmergencyGuard as APP_GUARD, AND that guard refuses the handler with 403 FEATURE_DISABLED when
 * the gate's switch is off. A missing mount, a missing guard, a renamed route or a public handler each fails here.
 * (c) Q-129, EMPI D-4 U1 (Q-112 gap 2): the DEPLOYED owner composition (workspace `platform-api`: `main.ts` runService('marketplace'), so bootstrapService's
 * createMarketplaceAppModule(AppModule), then the role marketplace service root: serviceExtras followed by the selected roots in AppModule order, with SERVICE_EXCLUSIONS_EMPI_OWNER
 * unset; rebuilt from those inputs because only reviewed files may call the compose helper) serves every EmpiModule route, enumerated from the
 * composition and bound to the generator scan (35, so drift fails), with its guard: staff Passport token plus ops / super-admin roles on `admin/empi`, the signed Passport
 * partner request on `partner/empi`, the patient's Passport token on `me/identity`, and `@StepUp` exactly where the pinned table says. Proven through the guards the
 * composition registers (JwtAuthGuard refuses without a token and without a fresh step-up; the partner handler authenticates before any service call), not by metadata only.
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

/** The deployed owner: the env `platform-api` boots with (fixture peer values only), EMPI owner flag unset. */
const DEPLOYED_ENV: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
class DeployedOwner {}
/** The service root bootstrapService('marketplace') starts, as a module graph: serviceExtras, then the selected roots of the current app module in AppModule order (the guard order). */
const deployedOwner = (env = DEPLOYED_ENV): { module: object; imports: unknown[] } => {
  const sel = selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', env));
  const loaded = new Set([...sel.active, ...sel.dependencyRoots]);
  return { module: DeployedOwner, imports: [...serviceExtras('marketplace', env), ...appRoots().filter((r) => loaded.has(r))] };
};
const EMPI_RULES = routeMap.kernelOwnerRules.filter((r) => r.dirs.includes('empi')).map((r) => r.pattern);
const prefixOf = (routeKey: string): string | undefined => { const p = routeKey.slice(routeKey.indexOf(' ') + 1); return EMPI_RULES.find((k) => p === k || p.startsWith(`${k}/`)); };
/** D-4 "same guards": the Passport credential each EMPI prefix requires. */
const AUTH_OF_PREFIX: Record<string, 'staff' | 'partner' | 'patient'> = { 'admin/empi': 'staff', 'partner/empi': 'partner', 'me/identity': 'patient' };
const PASSPORT_FLAG = 'kiorly.health_passport';
/** Pinned: the EMPI routes that need a fresh MFA step-up (17) and those limited to super admins (7); every other admin/empi route needs an ops role. */
const STEP_UP_ROUTES = [
  'POST admin/empi/sources', 'POST admin/empi/sources/:sourceRef/approve', 'POST admin/empi/sources/:sourceRef/disable', 'POST admin/empi/masters/:kupid/evidence',
  'POST admin/empi/evidence/:evidenceId/revoke', 'POST admin/empi/masters/:kupid/documents', 'POST admin/empi/mappings', 'POST admin/empi/mappings/:mappingId/revoke',
  'POST admin/empi/mappings/:mappingId/suspend', 'POST admin/empi/mappings/:mappingId/reinstate', 'POST admin/empi/masters/:kupid/suspend', 'POST admin/empi/masters/:kupid/reinstate',
  'POST admin/empi/migration/apply', 'POST admin/empi/migration/:runId/rollback', 'POST admin/empi/proposals', 'POST admin/empi/proposals/:proposalId/approve', 'POST admin/empi/proposals/:proposalId/reject',
];
const SUPER_ADMIN_ROUTES = [
  'POST admin/empi/sources/:sourceRef/approve', 'POST admin/empi/sources/:sourceRef/disable', 'POST admin/empi/mappings/:mappingId/reinstate', 'POST admin/empi/masters/:kupid/reinstate',
  'POST admin/empi/migration/apply', 'POST admin/empi/migration/:runId/rollback', 'POST admin/empi/proposals/:proposalId/approve',
];
const EMPI_ROUTE_COUNT = 35;

type Outcome = { allowed: boolean; status?: number; code?: string };
const outcomeOf = async (run: () => Promise<boolean> | boolean): Promise<Outcome> => {
  try { return { allowed: await run() }; } catch (e) {
    const err = e as { getStatus?: () => number; getResponse?: () => { code?: string } };
    return { allowed: false, status: err.getStatus?.(), code: err.getResponse?.()?.code };
  }
};
const ctxOf = (m: Mount, req: Record<string, unknown> = { headers: {}, method: m.routeKey.split(' ')[0] }) =>
  ({ getType: () => 'http', getHandler: () => m.handler, getClass: () => m.controller, switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;
const unusedVerifier = { verifyAccess: () => { throw new Error('the verifier must not be reached without a bearer token'); } };
const jwtGuard = () => new JwtAuthGuard(reflector, unusedVerifier as never, {} as never);
type StepUpProbe = { stepUp?: (ctx: ExecutionContext, user: Record<string, unknown>) => Promise<boolean> };
const STALE_USER = { sub: 'usr_fixture', roles: [] };
const freshUser = () => ({ sub: 'usr_fixture', roles: [], acr: STEP_UP_ACR, amr: ['mfa'], authTime: Math.floor(Date.now() / 1000) });
const PARTNER_SENTINEL = new Error('partner authentication refused (fixture)');
/** The partner handler, built with the composition's constructor types, must call PassportPartnerAuthService.authenticate(req) and reach no service before it succeeds. */
const partnerProbe = async (m: Mount): Promise<string | undefined> => {
  const types = reflector.get<unknown[] | undefined>('design:paramtypes', m.controller as never) ?? [];
  if (types.filter((t) => t === PassportPartnerAuthService).length !== 1) return 'controller does not inject PassportPartnerAuthService';
  const seen: unknown[] = []; const reached: string[] = [];
  const auth = { authenticate: (req: unknown) => { seen.push(req); return Promise.reject(PARTNER_SENTINEL); } };
  const other = new Proxy({}, { get: (_t, k) => (...args: unknown[]) => { void args; reached.push(String(k)); return Promise.resolve({}); } });
  const instance = new (m.controller as new (...a: unknown[]) => object)(...types.map((t) => (t === PassportPartnerAuthService ? auth : other)));
  const req = { headers: {}, method: m.routeKey.split(' ')[0], originalUrl: '/fixture' };
  let thrown: unknown;
  try { await (m.handler as (...a: unknown[]) => unknown).call(instance, req, {}); } catch (e) { thrown = e; }
  if (thrown !== PARTNER_SENTINEL || seen.length !== 1 || seen[0] !== req) return 'handler does not authenticate the signed partner request';
  if (reached.length) return `handler reaches ${reached.join(', ')} before partner authentication`;
  return undefined;
};

/** Every controller the composition SERVES: walk from the service root without entering a dependency-only, other-zone or excluded root (ServiceRouteGuard answers 404 for the rest). */
const servedControllers = (root: unknown, env: Record<string, string | undefined>): Set<object> => {
  const sel = selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', env));
  const foreign = new Set([...sel.dependencyRoots, ...sel.otherZone, ...sel.excluded].map((r) => (((r as { module?: object }).module ?? r) as object)));
  const out = new Set<object>(); const seen = new Set<object>(); const stack: unknown[] = [root];
  while (stack.length) {
    const m = unwrapRef(stack.pop());
    if (!m || typeof (m as { then?: unknown }).then === 'function') continue;
    const dyn = m as { module?: object; imports?: unknown[]; controllers?: object[] };
    const cls = (dyn.module ?? m) as object;
    if (seen.has(cls) || foreign.has(cls)) continue;
    seen.add(cls);
    for (const c of [...(reflector.get<object[] | undefined>('controllers', cls as never) ?? []), ...(dyn.module ? dyn.controllers ?? [] : [])]) out.add(c);
    stack.push(...(reflector.get<unknown[] | undefined>('imports', cls as never) ?? []), ...(dyn.module ? dyn.imports ?? [] : []));
  }
  return out;
};
const appGuards = (nodes: GraphNode[]) => nodes.flatMap((n) => n.providers.filter((p) => (p as { provide?: unknown }).provide === APP_GUARD).map((p) => (p as { useClass?: unknown }).useClass));
/** Index of the first root import whose module graph registers the guard (Nest scans the root imports in order, so this is the global guard order); -1 when none does. */
const guardPosition = (root: unknown, guard: unknown): number => {
  const dyn = root as { module?: object; imports?: unknown[] };
  const imports = [...(reflector.get<unknown[] | undefined>('imports', ((dyn.module ?? root) as object) as never) ?? []), ...(dyn.module ? dyn.imports ?? [] : [])];
  return imports.findIndex((i) => appGuards(graphOf(i)).includes(guard));
};

/**
 * Findings for one owner composition: [] only when it serves exactly the 35 EmpiModule routes under the three EMPI prefixes, registers the guards that enforce them
 * (JwtAuthGuard before FlagGuard) and provides PassportPartnerAuthService, and each route keeps its Passport credential and step-up, proven through those guards.
 */
const ownerGuardFindings = async (root: unknown, env = DEPLOYED_ENV, mutate: (ms: Mount[]) => Mount[] = (ms) => ms): Promise<string[]> => {
  const findings: string[] = [];
  const nodes = graphOf(root);
  const guards = appGuards(nodes);
  if (!guards.includes(JwtAuthGuard)) findings.push('owner composition registers no JwtAuthGuard APP_GUARD (Passport token, roles, step-up)');
  if (!guards.includes(FlagGuard)) findings.push('owner composition registers no FlagGuard APP_GUARD (@RequiresFlag)');
  if (guards.includes(JwtAuthGuard) && guards.includes(FlagGuard) && guardPosition(root, JwtAuthGuard) > guardPosition(root, FlagGuard)) findings.push('FlagGuard runs before JwtAuthGuard');
  if (!nodes.some((n) => n.providers.includes(PassportPartnerAuthService))) findings.push('owner composition provides no PassportPartnerAuthService');
  const served = servedControllers(root, env);
  const all = mutate(mountsOf(nodes));
  const strangers = all.filter((m) => prefixOf(m.routeKey) && m.module !== 'EmpiModule').map((m) => `${m.routeKey}: mounted by ${m.module} under an EMPI prefix`);
  findings.push(...strangers);
  const empi = all.filter((m) => m.module === 'EmpiModule');
  if (empi.length !== EMPI_ROUTE_COUNT) findings.push(`${empi.length} EmpiModule routes mounted (expected ${EMPI_ROUTE_COUNT})`);
  const keys = empi.map((m) => m.routeKey);
  for (const r of [...STEP_UP_ROUTES, ...SUPER_ADMIN_ROUTES]) if (!keys.includes(r)) findings.push(`${r}: pinned route not mounted`);
  for (const m of empi) {
    const r = m.routeKey; const at = [m.handler, m.controller] as never;
    const prefix = prefixOf(r);
    if (!prefix) { findings.push(`${r}: not under an EMPI kernel-owner prefix`); continue; }
    if (!served.has(m.controller)) findings.push(`${r}: controller is dependency-only in the owner composition (404 ROUTE_NOT_SERVED_HERE)`);
    const auth = AUTH_OF_PREFIX[prefix];
    const isPublic = !!reflector.getAllAndOverride<boolean>(IS_PUBLIC, at);
    const roles = reflector.getAllAndOverride<string[] | undefined>(ROLES_KEY, at);
    const flag = reflector.getAllAndOverride<string | undefined>(REQUIRES_FLAG, at);
    const wantStepUp = STEP_UP_ROUTES.includes(r);
    if (auth === 'partner') {
      if (!isPublic) findings.push(`${r}: partner route expects a staff or patient bearer token instead of the signed partner request`);
      const p = await partnerProbe(m);
      if (p) findings.push(`${r}: ${p}`);
    } else {
      const noToken = await outcomeOf(() => jwtGuard().canActivate(ctxOf(m)));
      if (noToken.allowed || noToken.status !== 401) findings.push(`${r}: ${auth} route is reachable without a Passport token (${JSON.stringify(noToken)})`);
      const wantRoles = auth === 'patient' ? undefined : SUPER_ADMIN_ROUTES.includes(r) ? SUPER_ADMIN_ROLES : OPS_ROLES;
      if (JSON.stringify(roles) !== JSON.stringify(wantRoles)) findings.push(`${r}: roles ${JSON.stringify(roles)} (expected ${JSON.stringify(wantRoles)})`);
    }
    if (auth !== 'staff' && flag !== PASSPORT_FLAG) findings.push(`${r}: @RequiresFlag ${String(flag)} (expected ${PASSPORT_FLAG})`);
    const probe = jwtGuard() as unknown as StepUpProbe;
    if (typeof probe.stepUp !== 'function') { findings.push('JwtAuthGuard has no step-up enforcement path'); continue; }
    const stale = await outcomeOf(() => probe.stepUp!(ctxOf(m), STALE_USER));
    const fresh = await outcomeOf(() => probe.stepUp!(ctxOf(m), freshUser()));
    const enforced = !stale.allowed && stale.status === 401 && stale.code === 'STEP_UP_REQUIRED' && fresh.allowed;
    if (wantStepUp && !enforced) findings.push(`${r}: step-up not enforced (stale ${JSON.stringify(stale)}, fresh ${JSON.stringify(fresh)})`);
    if (!wantStepUp && !stale.allowed) findings.push(`${r}: unexpected step-up demand (${JSON.stringify(stale)})`);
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

  describe('(c) Q-129 D-4 U1: the deployed owner composition (role marketplace, EMPI owner flag unset) keeps the Passport partner, patient and step-up guards on all 35 EMPI routes', () => {
    beforeAll(() => { useAppModule(createMarketplaceAppModule(AppModule)); }); // as bootstrapService does before composing
    afterAll(() => { useAppModule(AppModule); });
    const rootImports = (root: { imports: unknown[] }): unknown[] => root.imports;
    /** The route and guard metadata a remounted handler carries over (routeKeyOf reads path and method; the guards read the rest). */
    const HANDLER_KEYS = ['path', 'method', IS_PUBLIC, ROLES_KEY, STEP_UP_KEY, REQUIRES_FLAG];
    /** The mounts with one route's handler replaced by a copy whose metadata (and optionally body) is edited: the guard-removal mutants. */
    const remount = (route: string, edit: (meta: Map<string, unknown>) => void, body?: (...a: unknown[]) => unknown) => (ms: Mount[]): Mount[] => ms.map((m) => {
      if (m.routeKey !== route) return m;
      const original = m.handler as (...a: unknown[]) => unknown;
      const fn = body ?? function (this: unknown, ...a: unknown[]) { return original.apply(this, a); };
      const meta = new Map<string, unknown>(HANDLER_KEYS.map((k) => [k, reflector.get(k, original)] as [string, unknown]).filter(([, v]) => v !== undefined));
      edit(meta);
      for (const [k, v] of meta) (SetMetadata(k, v) as ClassDecorator)(fn);
      return { ...m, handler: fn };
    });

    it('the composition is the deployed one: role marketplace, snapshot flags module in place of ControlPlaneModule, no root exclusion, the EMPI owner flag unset, EmpiModule selected', () => {
      expect(Object.keys(DEPLOYED_ENV)).not.toContain(EMPI_OWNER_FLAG);
      expect(process.env[EMPI_OWNER_FLAG]).toBeUndefined();
      expect(serviceRootExclusions('marketplace', DEPLOYED_ENV)).toEqual([]);
      expect(selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', DEPLOYED_ENV)).active).toContain(EmpiModule);
      const imports = rootImports(deployedOwner());
      expect(imports.filter((i) => (i as { module?: unknown }).module === MarketplaceFlagsModule)).toHaveLength(1);
      expect(imports.map(nameOf)).not.toContain('ControlPlaneModule');
      expect(imports).toContain(EmpiModule);
    });

    it('the EMPI routes are enumerated from the composition: 35 EmpiModule handlers, equal to the route-map generator scan of dir empi, 24 staff, 6 partner and 5 patient routes', () => {
      const empi = mountsOf(graphOf(deployedOwner())).filter((m) => m.module === 'EmpiModule');
      expect(empi).toHaveLength(EMPI_ROUTE_COUNT);
      expect(new Set(empi.map((m) => m.routeKey)).size).toBe(EMPI_ROUTE_COUNT);
      expect([...EMPI_RULES].sort()).toEqual(['admin/empi', 'me/identity', 'partner/empi']);
      const gen = new URL(`file://${resolve(API, 'scripts/gen-service-route-map.mjs')}`).href;
      const scan = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { routes } from ${JSON.stringify(gen)}; process.stdout.write(JSON.stringify(routes().filter((r) => r.dir === 'empi').map((r) => r.path.join('/'))));`], { cwd: API, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' })) as string[];
      const shape = (routeKey: string) => routeKey.slice(routeKey.indexOf(' ') + 1).split('/').map((s) => (s.startsWith(':') ? ':' : s)).join('/');
      expect(empi.map((m) => shape(m.routeKey)).sort()).toEqual([...scan].sort());
      const byAuth = (a: string) => empi.filter((m) => AUTH_OF_PREFIX[prefixOf(m.routeKey) ?? ''] === a).length;
      expect([byAuth('staff'), byAuth('partner'), byAuth('patient')]).toEqual([24, 6, 5]);
      expect(STEP_UP_ROUTES).toHaveLength(17);
      expect(SUPER_ADMIN_ROUTES.every((r) => STEP_UP_ROUTES.includes(r))).toBe(true);
    });

    it('no guard finding: every route is served, JwtAuthGuard and FlagGuard are registered in order, staff and patient routes refuse a missing token, partner routes authenticate the signed request first, step-up exactly on the 17 pinned routes', async () => {
      expect(await ownerGuardFindings(deployedOwner())).toEqual([]);
    });

    it('mutants: removing any one guard from the composition or from a route is a finding (red proof kept in the suite)', async () => {
      const root = deployedOwner();
      class OwnerOnlyEmpi {}
      expect(await ownerGuardFindings({ module: OwnerOnlyEmpi, imports: [EmpiModule] })).toEqual(expect.arrayContaining(['owner composition registers no JwtAuthGuard APP_GUARD (Passport token, roles, step-up)', 'owner composition registers no FlagGuard APP_GUARD (@RequiresFlag)']));
      class OwnerAuthLate {} // AuthModule dropped from its root position: a later root still imports it, so its guard runs after FlagGuard
      expect(await ownerGuardFindings({ module: OwnerAuthLate, imports: rootImports(root).filter((i) => i !== AuthModule) })).toEqual(['FlagGuard runs before JwtAuthGuard']);
      class OwnerWithoutFlags {}
      expect(await ownerGuardFindings({ module: OwnerWithoutFlags, imports: rootImports(root).filter((i) => (i as { module?: unknown }).module !== MarketplaceFlagsModule) })).toEqual(['owner composition registers no FlagGuard APP_GUARD (@RequiresFlag)']);
      const apply = 'POST admin/empi/migration/apply';
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount(apply, (meta) => meta.delete(STEP_UP_KEY)))).toEqual([expect.stringMatching(new RegExp(`^${apply}: step-up not enforced`))]);
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount(apply, (meta) => meta.delete(ROLES_KEY)))).toEqual([`${apply}: roles ${JSON.stringify(OPS_ROLES)} (expected ${JSON.stringify(SUPER_ADMIN_ROLES)})`]);
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount('GET admin/empi/queue', (meta) => meta.set(STEP_UP_KEY, true)))).toEqual([expect.stringMatching(/^GET admin\/empi\/queue: unexpected step-up demand/)]);
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount('GET admin/empi/sources', (meta) => meta.set(IS_PUBLIC, true)))).toEqual([expect.stringMatching(/^GET admin\/empi\/sources: staff route is reachable without a Passport token/)]);
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount('GET me/identity/links', (meta) => meta.set(IS_PUBLIC, true)))).toEqual([expect.stringMatching(/^GET me\/identity\/links: patient route is reachable without a Passport token/)]);
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount('GET me/identity/links', (meta) => meta.set(REQUIRES_FLAG, 'kiorly.other')))).toEqual([`GET me/identity/links: @RequiresFlag kiorly.other (expected ${PASSPORT_FLAG})`]);
      const revoke = 'POST partner/empi/mappings/revoke';
      const unauthenticated = async function (this: { svc: { providerChange: (...a: unknown[]) => unknown } }, _req: unknown, b: { localPatientRef?: string }) { return this.svc.providerChange({ orgRef: 'org_fixture' }, b?.localPatientRef, 'REVOKE', ''); };
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount(revoke, () => undefined, unauthenticated as never))).toEqual([`${revoke}: handler does not authenticate the signed partner request`]);
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, remount(revoke, (meta) => meta.delete(IS_PUBLIC)))).toEqual([`${revoke}: partner route expects a staff or patient bearer token instead of the signed partner request`]);
      expect(await ownerGuardFindings(root, DEPLOYED_ENV, (ms) => ms.filter((m) => m.routeKey !== 'GET admin/empi/queue'))).toEqual(['34 EmpiModule routes mounted (expected 35)']);
      class OwnerWithoutEmpi {}
      expect(await ownerGuardFindings({ module: OwnerWithoutEmpi, imports: rootImports(root).filter((i) => i !== EmpiModule) })).toContain('0 EmpiModule routes mounted (expected 35)');
    });
  });
});
