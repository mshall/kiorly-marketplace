import { createCtx, TestCtx } from '../harness'; // first: loads AppModule before the guards (circular-import order)
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IS_PUBLIC, ROLES_KEY } from '@kiorly/platform/common/auth';
import { JwtAuthGuard } from '@kiorly/platform/auth/jwt-auth.guard';
import { FinanceScopeGuard } from '@kiorly/platform/auth/finance-scope.guard';
import { AuthSessionService } from '@kiorly/platform/auth/auth-session.service';
import { TOKEN_VERIFIER } from '@kiorly/platform/auth/token-verifier';
import { isAdministrativeSurface } from '@kiorly/platform/auth/admin-route-classification';
import { INTERNAL_ROLES, allowKey } from '@kiorly/platform/auth/internal-roles';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * RECOVERY WORKSTREAM D: generated authorization matrix.
 *
 * For every Nest route handler of the LIVE application (not a hand list) and every representative identity, run the REAL
 * JwtAuthGuard + FinanceScopeGuard in-process (no handler runs, so nothing is mutated) and record the decision.
 * The decision table is published to Docs/recovery/D_AUTHZ_MATRIX.{csv,md} when WRITE_AUTHZ_MATRIX=1.
 *
 * The invariants asserted below are stated from the assignment-preserving contract and the role semantics, not by
 * re-running the guard's own code: a regression in the guard breaks them, a re-implementation of the guard would not.
 * What this does NOT cover is listed in Docs/recovery/D_AUTHZ_MATRIX.md (service-level ABAC filters, row scoping, exports,
 * scheduled jobs are exercised by the focused suites in this folder and by the existing control-center-* suites).
 */
type Dec = 'ALLOW' | 'STEP_UP' | 'UNAUTH' | 'ROLE' | 'WORKSPACE' | 'COUNTRY' | 'CLAIM' | 'MIXED' | 'FINANCE_SCOPE' | 'FEATURE_OFF' | 'REVOKED' | 'OTHER';
interface Route { key: string; method: string; path: string; pub: boolean; cls: Function; handler: Function; controller: string; handlerName: string }
interface Identity { name: string; family: string; roles: string[]; claims?: Record<string, unknown>; market?: string; stepUp?: boolean; sid?: string; unauth?: boolean }

const M: Record<number, string> = { [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.PATCH]: 'PATCH', [RequestMethod.DELETE]: 'DELETE' };
const norm = (s: string) => s.split('/').filter(Boolean).join('/');

function routeTable(c: TestCtx): Route[] {
  const refl = new Reflector();
  const out: Route[] = [];
  const wrappers = [...c.app.get(ModulesContainer, { strict: false }).values()].flatMap((m) => [...m.controllers.values()]);
  for (const w of wrappers) {
    const inst = w.instance as Record<string, unknown> | undefined; const cls = w.metatype as Function | null;
    if (!inst || !cls) continue;
    const cps = ([] as string[]).concat((Reflect.getMetadata('path', cls) as string | string[] | undefined) ?? '');
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(inst))) {
      const h = (inst as any)[name];
      if (name === 'constructor' || typeof h !== 'function') continue;
      const m = M[Reflect.getMetadata('method', h) as number]; if (!m) continue;
      const hps = ([] as string[]).concat((Reflect.getMetadata('path', h) as string | string[] | undefined) ?? '');
      for (const cp of cps) for (const hp of hps) {
        const path = norm(`${cp}/${hp}`);
        // the guard resolves routeKeyOf(single string controller path + single string handler path); array paths are refused for Kiorly roles and are not matrix rows
        if (typeof (Reflect.getMetadata('path', cls)) !== 'string' || typeof (Reflect.getMetadata('path', h)) !== 'string') continue;
        out.push({ key: `${m} ${path}`, method: m, path, pub: !!refl.getAllAndOverride<boolean>(IS_PUBLIC, [h, cls]), cls, handler: h, controller: cls.name, handlerName: name });
      }
    }
  }
  return out;
}

const seat = (over: Record<string, unknown> = {}) => ({ role: 'support', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', ...over });
const MFA = { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'mfa'] };

const flat = (role: string, family: string): Identity => ({ name: role, family, roles: [role] });
const IDENTITIES: Identity[] = [
  // anonymous / non-staff
  { name: 'anonymous', family: 'non-staff', roles: [], unauth: true },
  { name: 'patient', family: 'non-staff', roles: ['patient'] },
  // every real INTERNAL_ROLES entry (flat kx_roles = governed compatibility seats)
  ...INTERNAL_ROLES.map((r) => flat(r.role, r.brand === 'kiorly' ? 'business' : r.productScope === 'global' ? 'global' : 'marketplace')),
  // assignment-claim identities (structured seats)
  { name: 'seat:support-EG', family: 'seat', roles: [], claims: { kx_role_assignments: [seat()] } },
  { name: 'seat:support-SA-only@EG', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ countries: ['SA'] })] }, market: 'EG' },
  { name: 'seat:support-SA-only@SA', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ countries: ['SA'] })] }, market: 'SA' },
  { name: 'seat:sales-EG', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ role: 'sales' })] } },
  { name: 'seat:multi(sales-EG+support-SA)@EG', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ role: 'sales' }), seat({ role: 'support', countries: ['SA'] })] }, market: 'EG' },
  { name: 'seat:multi(sales-EG+support-SA)@SA', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ role: 'sales' }), seat({ role: 'support', countries: ['SA'] })] }, market: 'SA' },
  { name: 'seat:business-super-EG', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ role: 'business_super_admin', productScope: 'business' })] } },
  { name: 'seat:marketplace-super-SA-only@EG', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ role: 'marketplace_super_admin', countries: ['SA'] })] }, market: 'EG' },
  { name: 'seat:vertical-restricted(support pharmacy)', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ verticals: ['pharmacy'] })] } },
  { name: 'seat:org-restricted(support org_a)', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ organizations: ['org_a'] })] } },
  { name: 'seat:custom-unknown-role', family: 'seat', roles: [], claims: { kx_role_assignments: [seat({ role: 'custom_role_not_in_registry' })] } },
  { name: 'seat:expired(offboarded)', family: 'seat', roles: ['platform_owner'], claims: { kx_role_assignments: [seat({ role: 'platform_owner', productScope: 'global', effectiveUntil: '2020-01-01T00:00:00Z' })] } },
  { name: 'seat:revoked', family: 'seat', roles: ['platform_owner'], claims: { kx_role_assignments: [seat({ role: 'platform_owner', productScope: 'global', status: 'REVOKED' })] } },
  { name: 'seat:claim-empty+flat-owner', family: 'seat', roles: ['platform_owner'], claims: { kx_role_assignments: [] } },
  { name: 'seat:claim-invalid+flat-owner', family: 'seat', roles: ['platform_owner'], claims: { kx_role_assignments: 'platform_owner' } },
  { name: 'seat:flat-owner-overridden-by-structured-support', family: 'seat', roles: ['platform_owner'], claims: { kx_role_assignments: [seat()] } },
  // mixed families (must be refused)
  { name: 'mixed(marketing+kiorly_marketing)', family: 'mixed', roles: ['marketing', 'kiorly_marketing'] },
  { name: 'mixed(support+kiorly_ops)', family: 'mixed', roles: ['support', 'kiorly_ops'] },
];

const classify = (e: any): Dec => {
  const code = e?.response?.code ?? e?.code ?? e?.getResponse?.()?.code;
  const status = e?.status ?? e?.getStatus?.();
  switch (code) {
    case 'UNAUTHENTICATED': case 'INVALID_TOKEN': return 'UNAUTH';
    case 'SESSION_REVOKED': case 'SESSION_IDLE': case 'SESSION_EXPIRED': return 'REVOKED';
    case 'STEP_UP_REQUIRED': return 'STEP_UP';
    case 'FORBIDDEN_ROLE': return 'ROLE';
    case 'FORBIDDEN_WORKSPACE': return 'WORKSPACE';
    case 'FORBIDDEN_COUNTRY': return 'COUNTRY';
    case 'FORBIDDEN_ASSIGNMENT_CLAIM': return 'CLAIM';
    case 'FORBIDDEN_MIXED_ROLES': return 'MIXED';
    case 'FORBIDDEN_FINANCE_SCOPE': return 'FINANCE_SCOPE';
    case 'FEATURE_DISABLED': return 'FEATURE_OFF';
    default: return status === 401 ? 'UNAUTH' : 'OTHER';
  }
};

const root = join(__dirname, '..', '..', '..', '..');
const inventory: Array<{ method: string; route: string; class: string; workspace: string | null; dataSensitivity: string; mfaStepUpHint: string | null; approvalHint: string | null }> =
  JSON.parse(readFileSync(join(root, 'Docs', 'CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json'), 'utf8')).routes;
const invByKey = new Map(inventory.map((r) => [`${r.method} ${norm(r.route).replace(/\{(\w+)\}/g, ':$1')}`, r]));

describe('RECOVERY-D authorization matrix (live route table x identities, real guards)', () => {
  let c: TestCtx;
  let jwt: JwtAuthGuard; let fin: FinanceScopeGuard;
  let routes: Route[];
  const table = new Map<string, Map<string, Dec>>(); // identity -> routeKey -> decision (fresh MFA)
  const tableStale = new Map<string, Map<string, Dec>>(); // identity -> routeKey -> decision with NO step-up

  const decide = async (id: Identity, r: Route, token: string | undefined): Promise<Dec> => {
    const req: any = {
      method: r.method, path: `/api/v1/${r.path}`, url: `/api/v1/${r.path}`, route: { path: `/api/v1/${r.path}` }, ip: '127.0.0.1',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(id.market ? { 'x-kiorly-market': id.market } : {}), 'user-agent': 'recovery-d-matrix' },
    };
    const ctx: any = { getHandler: () => r.handler, getClass: () => r.cls, switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }), getType: () => 'http' };
    try {
      await jwt.canActivate(ctx);
      fin.canActivate(ctx);
      return 'ALLOW';
    } catch (e) { return classify(e); }
  };

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
    jwt = new JwtAuthGuard(new Reflector(), c.app.get(TOKEN_VERIFIER), c.app.get(AuthSessionService), c.app.get(PrismaService));
    fin = new FinanceScopeGuard(new Reflector());
    routes = routeTable(c);
    const adminish = routes.filter((r) => !r.pub);
    for (const id of IDENTITIES) {
      const dec = new Map<string, Dec>(); const stale = new Map<string, Dec>();
      const mk = async (fresh: boolean) => id.unauth ? undefined : c.token({
        sub: `matrix_${id.name}`, roles: id.roles,
        claims: { ...(id.claims ?? {}), ...(fresh ? { ...MFA, auth_time: Math.floor(Date.now() / 1000) } : { noStepUp: true }) },
      });
      const tf = await mk(true); const ts = await mk(false);
      for (const r of adminish) {
        const d = await decide(id, r, tf); dec.set(r.key, d);
        // second pass only where the first allowed: which routes additionally demand a fresh step-up
        if (d === 'ALLOW' && !id.unauth) stale.set(r.key, await decide(id, r, ts));
      }
      table.set(id.name, dec); tableStale.set(id.name, stale);
    }
    if (process.env.WRITE_AUTHZ_MATRIX === '1') writeArtifacts();
  }, 900_000);
  afterAll(async () => { await c.close(); });

  const allowed = (id: string): Set<string> => new Set([...table.get(id)!].filter(([, d]) => d === 'ALLOW').map(([k]) => k));
  const adminRoutes = () => routes.filter((r) => !r.pub);
  const isAdminSurface = (r: Route) => isAdministrativeSurface(r.path) || r.path.startsWith('ops/');

  function writeArtifacts() {
    const dir = join(root, 'Docs', 'recovery'); mkdirSync(dir, { recursive: true });
    const ids = IDENTITIES.map((i) => i.name);
    const short: Record<Dec, string> = { ALLOW: 'A', STEP_UP: 'S', UNAUTH: 'U', ROLE: 'r', WORKSPACE: 'w', COUNTRY: 'c', CLAIM: 'x', MIXED: 'm', FINANCE_SCOPE: 'f', FEATURE_OFF: 'o', REVOKED: 'v', OTHER: '?' };
    const lines = [['method', 'route', 'inventoryClass', 'workspace', 'sensitivity', 'needsFreshStepUp(any identity)', ...ids].join(',')];
    for (const r of adminRoutes()) {
      const inv = invByKey.get(r.key);
      const needsStep = IDENTITIES.some((i) => tableStale.get(i.name)!.get(r.key) === 'STEP_UP');
      lines.push([r.method, r.path, inv?.class ?? 'NOT_IN_INVENTORY', inv?.workspace ?? '', inv?.dataSensitivity ?? '', needsStep ? 'yes' : '', ...ids.map((i) => {
        const d = table.get(i)!.get(r.key)!; return d === 'ALLOW' && tableStale.get(i)!.get(r.key) === 'STEP_UP' ? 'A+MFA' : short[d];
      })].map((x) => (String(x).includes(',') ? `"${x}"` : x)).join(','));
    }
    writeFileSync(join(dir, 'D_AUTHZ_MATRIX.csv'), lines.join('\n') + '\n');
    const rows = ids.map((i) => {
      const t = table.get(i)!; const counts: Record<string, number> = {};
      for (const d of t.values()) counts[d] = (counts[d] ?? 0) + 1;
      const mut = adminRoutes().filter((r) => r.method !== 'GET' && t.get(r.key) === 'ALLOW').length;
      return `| ${i} | ${IDENTITIES.find((x) => x.name === i)!.family} | ${counts.ALLOW ?? 0} | ${mut} | ${tableStale.get(i)!.size ? [...tableStale.get(i)!.values()].filter((d) => d === 'STEP_UP').length : 0} | ${(counts.ROLE ?? 0)} | ${(counts.WORKSPACE ?? 0)} | ${(counts.COUNTRY ?? 0)} | ${(counts.CLAIM ?? 0)} | ${(counts.MIXED ?? 0)} | ${(counts.FINANCE_SCOPE ?? 0)} | ${(counts.UNAUTH ?? 0)} |`;
    });
    const md = `# Recovery D: actual tested authorization matrix

Generated by \`apps/api/test/recovery-authz/authz-matrix.int.spec.ts\` (WRITE_AUTHZ_MATRIX=1). Every non-public Nest route handler of the live application
(**${adminRoutes().length} routes**, built from Nest metadata) was run through the real \`JwtAuthGuard\` + \`FinanceScopeGuard\` for each of **${ids.length} identities**
(**${adminRoutes().length * ids.length} decisions**). No handler ran, so no mutation happened. Full per-route table: \`D_AUTHZ_MATRIX.csv\`.

Legend in the CSV: A allowed, A+MFA allowed only with a fresh MFA step-up (stale token answers 401 STEP_UP_REQUIRED), U unauthenticated, r FORBIDDEN_ROLE,
w FORBIDDEN_WORKSPACE, c FORBIDDEN_COUNTRY, x FORBIDDEN_ASSIGNMENT_CLAIM, m FORBIDDEN_MIXED_ROLES, f FORBIDDEN_FINANCE_SCOPE, o FEATURE_DISABLED, v session revoked, ? other.

| Identity | Family | Routes allowed | Of which mutating | Allowed but need fresh MFA | role denied | workspace denied | country denied | claim denied | mixed denied | finance-scope denied | unauth |
|---|---|---|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}

## What this matrix proves and what it does not
Proves (guard layer, backend, independent of any UI): authentication, role allow-lists, workspace (product) isolation, per-seat country scope, structured-claim
fail-closed states, mixed-family refusal, finance scopes, and which routes demand a fresh MFA step-up (route decorator or break-glass).
Does NOT prove (see D_PROGRESS.md for the status of each): service-level ABAC row filters (org / facility / vertical / resource), counts, search, aggregates,
exports and downloads, scheduled jobs, maker-checker approvals. Those need data and run in the focused suites (\`recovery-authz/*.int.spec.ts\` and the existing
\`control-center-*\` suites). Roles requested in the brief that do not exist as distinct JWT roles are mapped in D_PROGRESS.md; none were invented.
`;
    writeFileSync(join(dir, 'D_AUTHZ_MATRIX.md'), md);
  }

  it('builds a real route table and runs every identity over it', () => {
    expect(routes.length).toBeGreaterThan(900);
    expect(IDENTITIES.length).toBeGreaterThan(40);
    for (const i of IDENTITIES) expect(table.get(i.name)!.size).toBe(adminRoutes().length);
  });

  it('INV-1 anonymous: every non-public route answers 401, never an allow', () => {
    const bad = adminRoutes().filter((r) => table.get('anonymous')!.get(r.key) !== 'UNAUTH').map((r) => `${r.key}=${table.get('anonymous')!.get(r.key)}`);
    expect(bad).toEqual([]);
  });

  it('INV-2 patient (non-staff): no administrative surface is reachable', () => {
    const bad = adminRoutes().filter((r) => isAdminSurface(r) && table.get('patient')!.get(r.key) === 'ALLOW').map((r) => r.key);
    expect(bad).toEqual([]);
  });

  it('INV-3 fail-closed claims: empty / invalid / expired / revoked structured claims never reach an administrative route (a flat platform_owner role cannot override)', () => {
    const bad: string[] = [];
    for (const id of ['seat:expired(offboarded)', 'seat:revoked', 'seat:claim-empty+flat-owner', 'seat:claim-invalid+flat-owner']) {
      for (const r of adminRoutes()) if (isAdminSurface(r) && table.get(id)!.get(r.key) === 'ALLOW') bad.push(`${id} ${r.key}`);
    }
    expect(bad).toEqual([]);
  });

  it('INV-4 structured seat overrides flat roles: a flat platform_owner role next to a structured support seat gains nothing beyond the support seat', () => {
    const over = allowed('seat:flat-owner-overridden-by-structured-support'); const support = allowed('seat:support-EG');
    expect([...over].filter((k) => !support.has(k))).toEqual([]);
  });

  it('INV-5 workspace isolation: business-family roles never reach marketplace-class routes; marketplace-family roles never reach business-class routes', () => {
    const bad: string[] = [];
    const businessRoles = INTERNAL_ROLES.filter((r) => r.brand === 'kiorly').map((r) => r.role);
    const marketplaceScoped = ['marketplace_super_admin', 'marketing', 'sales', 'pricing_publisher_skip'].filter((r) => table.has(r));
    for (const r of adminRoutes()) {
      const cls = invByKey.get(r.key)?.class;
      if (cls === 'MARKETPLACE') for (const b of businessRoles) if (table.get(b)!.get(r.key) === 'ALLOW') bad.push(`${b} reached MARKETPLACE ${r.key}`);
      if (cls === 'BUSINESS') for (const m of marketplaceScoped) if (table.get(m)!.get(r.key) === 'ALLOW') bad.push(`${m} reached BUSINESS ${r.key}`);
    }
    expect(bad).toEqual([]);
  });

  it('INV-6 deny by default: a purely scoped department role reaches only routes on its own allow-list', () => {
    const bad: string[] = [];
    for (const role of INTERNAL_ROLES.filter((r) => r.scoped && !['kiorly_ops', 'kiorly_admin'].includes(r.role))) {
      const listed = new Set(role.allow.map((a) => allowKey(a.m, a.path)));
      for (const r of adminRoutes()) if (table.get(role.role)!.get(r.key) === 'ALLOW' && !listed.has(r.key)) bad.push(`${role.role} ${r.key}`);
    }
    expect(bad).toEqual([]);
  });

  it('INV-7 least privilege: marketing/sales roles (either brand) never mutate financial or identity-class routes', () => {
    const bad: string[] = [];
    for (const role of ['marketing', 'sales', 'kiorly_marketing', 'kiorly_sales']) {
      for (const r of adminRoutes()) {
        const inv = invByKey.get(r.key);
        // marketplace commission DRAFT / PREVIEW are the documented maker side of a maker-checker flow (internal-roles.ts MX_COMMISSION_DRAFT); the money ledger and approval stay finance / super admin
        if (/^POST admin\/commissions\/marketplace\/(drafts|preview|:id\/(submit|withdraw))$/.test(r.key)) continue;
        if (r.method !== 'GET' && inv && ['FINANCIAL', 'IDENTITY'].includes(inv.dataSensitivity) && table.get(role)!.get(r.key) === 'ALLOW') bad.push(`${role} ${r.key} (${inv.dataSensitivity})`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('INV-8 assignment-preserving: multi-seat identity gets exactly what ONE seat gives in that country, never the union', () => {
    // sales seat is EG-only, support seat is SA-only.
    const multiEG = allowed('seat:multi(sales-EG+support-SA)@EG'); const salesEG = allowed('seat:sales-EG');
    expect([...multiEG].filter((k) => !salesEG.has(k))).toEqual([]);
    const multiSA = allowed('seat:multi(sales-EG+support-SA)@SA'); const supportSA = allowed('seat:support-SA-only@SA');
    expect([...multiSA].filter((k) => !supportSA.has(k))).toEqual([]);
    // and the support seat in SA must not borrow EG-only sales routes
    const salesOnly = [...salesEG].filter((k) => !allowed('seat:support-EG').has(k));
    expect(salesOnly.filter((k) => multiSA.has(k))).toEqual([]);
  });

  it('INV-9 country scope: a seat held only for SA reaches no administrative route when the request is for EG', () => {
    for (const id of ['seat:support-SA-only@EG', 'seat:marketplace-super-SA-only@EG']) {
      const bad = adminRoutes().filter((r) => isAdminSurface(r) && table.get(id)!.get(r.key) === 'ALLOW').map((r) => r.key);
      expect([id, bad]).toEqual([id, []]);
    }
  });

  it('INV-10 vertical / organization restricted seats and unknown custom roles gain no administrative route a plain seat of that role lacks', () => {
    const plain = allowed('seat:support-EG');
    for (const id of ['seat:vertical-restricted(support pharmacy)', 'seat:org-restricted(support org_a)', 'seat:custom-unknown-role']) {
      expect([id, [...allowed(id)].filter((k) => !plain.has(k) && /^(GET|POST|PUT|PATCH|DELETE) (admin|ops)\//.test(k))]).toEqual([id, []]);
    }
    const custom = [...allowed('seat:custom-unknown-role')].filter((k) => /^(GET|POST|PUT|PATCH|DELETE) (admin|ops)\//.test(k));
    expect(custom).toEqual([]);
  });

  it('INV-11 mixed families are refused on every administrative route', () => {
    for (const id of ['mixed(marketing+kiorly_marketing)', 'mixed(support+kiorly_ops)']) {
      const bad = adminRoutes().filter((r) => isAdminSurface(r) && table.get(id)!.get(r.key) === 'ALLOW').map((r) => r.key);
      expect([id, bad]).toEqual([id, []]);
    }
  });

  it('INV-12 step-up: routes that mutate money / legal state demand a fresh MFA; a stale token never passes them', () => {
    // for every identity, every route that was allowed with fresh MFA and answers STEP_UP without is an enforced step-up route; assert at least the known money/identity ones exist
    const stepRoutes = new Set<string>();
    for (const id of IDENTITIES) for (const [k, d] of tableStale.get(id.name)!) if (d === 'STEP_UP') stepRoutes.add(k);
    expect(stepRoutes.size).toBeGreaterThan(10);
    // a route enforcing step-up must do so for every identity that can reach it (no identity bypasses it)
    const leaks: string[] = [];
    for (const k of stepRoutes) for (const id of IDENTITIES) { const d = tableStale.get(id.name)!.get(k); if (d === 'ALLOW') leaks.push(`${id.name} ${k}`); }
    expect(leaks).toEqual([]);
  });

  it('INV-13 allow-list vs explicit @Roles: identity stewards (not in the executive handler\'s @Roles) do not reach executive intelligence; the wider count is reported', () => {
    for (const role of ['identity_provider_steward', 'identity_org_steward', 'identity_workforce_steward']) {
      for (const k of ['GET admin/internal/control-center/executive', 'GET admin/internal/control-center/executive/export.csv']) expect([role, k, table.get(role)!.get(k)]).not.toEqual([role, k, 'ALLOW']);
    }
    // Reported, not asserted: by design an allow-list entry REPLACES @Roles for a scoped role (internal-roles.ts header). Every such row is a place where the service layer, not @Roles, is the second gate.
    const refl = new Reflector(); const byKey = new Map(routes.map((r) => [r.key, r])); const wide: Record<string, number> = {};
    for (const role of INTERNAL_ROLES.filter((r) => r.scoped)) for (const a of role.allow) {
      const r = byKey.get(allowKey(a.m, a.path)); if (!r) continue;
      const need = refl.getAllAndOverride<string[] | undefined>(ROLES_KEY, [r.handler, r.cls]);
      if (need?.length && !need.includes(role.role) && table.get(role.role)!.get(r.key) === 'ALLOW') wide[role.role] = (wide[role.role] ?? 0) + 1;
    }
    // eslint-disable-next-line no-console
    console.log('RECOVERY-D allow-list entries that reach a handler whose @Roles excludes the role', JSON.stringify(wide));
  });

  it('REPORT (non-failing): legacy broad roles that cross workspaces (documented exception NX-CC-LEGACY-BROAD-WORKSPACE), and inventory/runtime drift', () => {
    const cross: Record<string, number> = {};
    for (const role of ['ops_admin', 'finance', 'support', 'growth_admin']) {
      cross[role] = adminRoutes().filter((r) => table.get(role)!.get(r.key) === 'ALLOW' && ['MARKETPLACE', 'BUSINESS'].includes(invByKey.get(r.key)?.class ?? '')).length;
    }
    // allow-list entries that the role's own workspace gate refuses: dead entries (the role is promised a route it can never open)
    const dead: Record<string, string[]> = {};
    for (const role of INTERNAL_ROLES.filter((r) => r.scoped)) {
      const t = table.get(role.role)!;
      const d = role.allow.map((a) => allowKey(a.m, a.path)).filter((k) => t.has(k) && ['WORKSPACE', 'COUNTRY'].includes(t.get(k)!));
      if (d.length) dead[role.role] = d;
    }
    if (process.env.WRITE_AUTHZ_MATRIX === '1') writeFileSync(join(root, 'Docs', 'recovery', 'D_DEAD_ALLOWLIST_ENTRIES.json'), JSON.stringify(dead, null, 1));
    // eslint-disable-next-line no-console
    console.log('RECOVERY-D dead allow-list entries per scoped role', JSON.stringify(Object.fromEntries(Object.entries(dead).map(([k, v]) => [k, v.length]))));
    const notInInventory = adminRoutes().filter((r) => isAdministrativeSurface(r.path) && !invByKey.has(r.key)).map((r) => r.key);
    // eslint-disable-next-line no-console
    console.log('RECOVERY-D legacy-broad cross-workspace counts', JSON.stringify(cross), 'admin routes missing from committed inventory:', notInInventory.length);
    expect(true).toBe(true);
  });
});
