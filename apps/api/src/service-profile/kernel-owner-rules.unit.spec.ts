import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * P12-08: the `kernelOwnerRules` of the gateway route map send the help / status / support / policy / reference-catalogue paths to the kernel (PLATFORM) owner
 * (edge target platform-api:4000, switched on in the workspace Caddy by KX_KERNEL_OWNER_ROUTE, default off). Offline: reads the generated route map and the generator's own
 * controller scan (same code that writes the map). No provider OpenAPI needed (route-ownership.unit.spec.ts covers that side).
 */
const API = resolve(__dirname, '../..');
const MAP = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8')) as {
  providerRules: Array<{ regex: string }>; marketplaceRules: Array<{ regex: string }>; unresolved: string[];
  kernelOwnerRules: Array<{ pattern: string; regex: string; dirs: string[] }>; counts: Record<string, unknown>;
};
const SNIPPET = readFileSync(resolve(API, '../../infra/kx-test-services/Caddyfile.services.snippet'), 'utf8');
const GEN = new URL(`file://${resolve(API, 'scripts/gen-service-route-map.mjs')}`).href;
const scan: { routes: Array<{ path: string[]; dir: string }>; rules: Array<{ pattern: string; regex: string; dirs: string[] }> } = JSON.parse(
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { routes, kernelOwnerRules } from ${JSON.stringify(GEN)}; process.stdout.write(JSON.stringify({ routes: routes().map(({ path, dir }) => ({ path, dir })), rules: kernelOwnerRules() }));`], { cwd: API, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }),
);

// P12-30-C: `audit-outbox` holds the owner-only AuditChainAdminModule controllers (3 routes: comms audit verify/seal + legal seal-verify); the moved
// AuditIntegrityController class file stays ops/audit-integrity.controller.ts, so its 2 routes are scanned under `ops` and targeted by path.
const TARGET_DIRS = ['audit-outbox', 'empi', 'help', 'policy', 'qualification', 'reference-catalogue', 'status'];
// providers has 5 routes (all admin/provider-adapters); webhooks has 7 (only its 2 webhooks/inbox routes are kernel-owner, the 5 public receivers stay marketplace).
const inTarget = (r: { path: string[]; dir: string }) => TARGET_DIRS.includes(r.dir) || (r.dir === 'ops' && r.path[0] === 'admin' && r.path[1] === 'audit-integrity') || r.dir === 'providers' || (r.dir === 'webhooks' && r.path[1] === 'inbox');
const concrete = (path: string[]) => '/api/v1/' + path.map((s) => (s === ':' ? 'x' : s)).join('/');
const matchesAny = (rules: Array<{ regex: string }>, c: string) => rules.some((r) => new RegExp(r.regex).test(c));
const sameShape = (a: string, b: string) => { const x = a.split('/'), y = b.split('/'); return x.length === y.length && x.every((s, i) => s === y[i] || s === ':' || y[i] === ':'); };
const targetRoutes = scan.routes.filter(inTarget);
const covered = (rules: Array<{ regex: string }>) => targetRoutes.filter((r) => !matchesAny(rules, concrete(r.path)));

describe('P12-08 kernelOwnerRules (edge path rules to the kernel owner)', () => {
  it('the committed map equals the generator output and keeps the 18 rules, the 86 frozen provider rules and the 3 unresolved paths', () => {
    expect(MAP.kernelOwnerRules).toEqual(scan.rules);
    expect(MAP.kernelOwnerRules.map((r) => r.pattern)).toEqual(['admin/audit-integrity', 'admin/comms/audit', 'admin/empi', 'admin/internal/help', 'admin/internal/legal/seal-verify', 'admin/policy', 'admin/provider-adapters', 'admin/qualification', 'admin/reference-catalogues', 'admin/status', 'admin/support', 'me/identity', 'partner/empi', 'reference/v1', 'status', 'support/guest-tickets', 'support/policy', 'webhooks/inbox']);
    expect(MAP.counts.kernelOwnerRules).toBe(18);
    expect(MAP.providerRules).toHaveLength(86); // +commercial-offers (provider pin ec140715)
    expect(MAP.counts.providerRulesFrozen).toBe(true);
    expect(MAP.unresolved).toEqual(['bookings', 'bookings/:', 'providers/:']);
    expect(MAP.marketplaceRules).toEqual([]);
  });

  it('every route of the target modules and the 7 P12-31 provider-adapters / webhooks-inbox routes is covered (0 uncovered), so none falls through to the business default after an unmount', () => {
    expect(targetRoutes.length).toBeGreaterThanOrEqual(60);
    expect(scan.routes.filter((r) => r.dir === 'providers').map((r) => concrete(r.path)).sort()).toEqual(['/api/v1/admin/provider-adapters', '/api/v1/admin/provider-adapters/x/flip', '/api/v1/admin/provider-adapters/x/health', '/api/v1/admin/provider-adapters/x/test', '/api/v1/admin/provider-adapters/webhooks/x/x'].sort());
    expect(scan.routes.filter((r) => r.dir === 'webhooks' && r.path[1] === 'inbox').map((r) => concrete(r.path)).sort()).toEqual(['/api/v1/webhooks/inbox', '/api/v1/webhooks/inbox/replay']);
    // P12-30-C: the owner-only audit-chain admin slice (P12-30-B): 3 routes in audit-outbox; the moved AuditIntegrityController class file is scanned under ops.
    expect(scan.routes.filter((r) => r.dir === 'audit-outbox').map((r) => concrete(r.path)).sort()).toEqual(['/api/v1/admin/comms/audit/seal', '/api/v1/admin/comms/audit/verify', '/api/v1/admin/internal/legal/seal-verify']);
    expect(scan.routes.filter((r) => r.dir === 'ops' && r.path[1] === 'audit-integrity').map((r) => concrete(r.path)).sort()).toEqual(['/api/v1/admin/audit-integrity/age-alert', '/api/v1/admin/audit-integrity/seal', '/api/v1/admin/audit-integrity/verify']); // 0.110.0 adds age-alert; covered by the existing admin/audit-integrity rule
    // P12-28-Q: the 6 admin qualification routes (all admin, no other route in the module)
    expect(scan.routes.filter((r) => r.dir === 'qualification').map((r) => concrete(r.path)).sort()).toEqual(['/api/v1/admin/qualification', '/api/v1/admin/qualification/devices', '/api/v1/admin/qualification/evidence', '/api/v1/admin/qualification/evidence/x/approve', '/api/v1/admin/qualification/evidence/x/revoke', '/api/v1/admin/qualification/integrations/x']);
    expect(covered(MAP.kernelOwnerRules).map((r) => concrete(r.path))).toEqual([]);
    // the named public routes and the admin paths of P12-06 / P12-07
    for (const p of ['/api/v1/status/components', '/api/v1/status/probes', '/api/v1/support/policy', '/api/v1/support/guest-tickets', '/api/v1/support/guest-tickets/lookup', '/api/v1/admin/status/events', '/api/v1/admin/status/events/x', '/api/v1/admin/support/guest-tickets', '/api/v1/admin/internal/help/catalogue', '/api/v1/admin/reference-catalogues', '/api/v1/admin/reference-catalogues/x/imports', '/api/v1/reference/v1/catalogues', '/api/v1/reference/v1/x/snapshot', '/api/v1/admin/policy', '/api/v1/admin/policy/x', '/api/v1/admin/qualification', '/api/v1/admin/qualification/devices', '/api/v1/admin/qualification/integrations/PAYMOB', '/api/v1/admin/qualification/evidence', '/api/v1/admin/qualification/evidence/x/approve', '/api/v1/admin/qualification/evidence/x/revoke', '/api/v1/admin/provider-adapters', '/api/v1/admin/provider-adapters/PSP/health', '/api/v1/admin/provider-adapters/PSP/test', '/api/v1/admin/provider-adapters/PSP/flip', '/api/v1/admin/provider-adapters/webhooks/PSP/adapter', '/api/v1/webhooks/inbox', '/api/v1/webhooks/inbox/replay', '/api/v1/admin/audit-integrity/verify', '/api/v1/admin/audit-integrity/seal', '/api/v1/admin/comms/audit/verify', '/api/v1/admin/comms/audit/seal', '/api/v1/admin/internal/legal/seal-verify']) {
      expect([p, matchesAny(MAP.kernelOwnerRules, p)]).toEqual([p, true]);
    }
  });

  it('no route of any other module is captured (admin/internal/support/lookup stays with ops; a future /support/<other> stays with the marketplace)', () => {
    const captured = scan.routes.filter((r) => !inTarget(r) && matchesAny(MAP.kernelOwnerRules, concrete(r.path))).map((r) => `${r.dir}: ${concrete(r.path)}`);
    expect(captured).toEqual([]);
    for (const p of ['/api/v1/admin/internal/support/lookup', '/api/v1/admin/internal/dashboards', '/api/v1/support/other', '/api/v1/statusx', '/api/v1/status-page', '/api/v1/admin/policyx', '/api/v1/me', '/api/v1/webhooks/kiorly', '/api/v1/webhooks/pharmacy', '/api/v1/webhooks/lab', '/api/v1/webhooks/radiology', '/api/v1/webhooks/dental', '/api/v1/webhooks/inboxx', '/api/v1/admin/provider-adapters2', '/api/v1/admin/provider-ops', '/api/v1/admin/comms/costs', '/api/v1/admin/comms/shadow-parity', '/api/v1/admin/internal/dashboards/legal', '/api/v1/admin/internal/legal/seal-verifyx', '/api/v1/admin/audit-integrityx']) expect([p, matchesAny(MAP.kernelOwnerRules, p)]).toEqual([p, false]);
  });

  it('is disjoint from the provider rules, the unresolved paths and the marketplace carve-outs on every scanned route', () => {
    const both = scan.routes.filter((r) => {
      const c = concrete(r.path);
      return matchesAny(MAP.kernelOwnerRules, c) && (matchesAny(MAP.providerRules, c) || MAP.unresolved.some((u) => sameShape(u, r.path.join('/'))) || matchesAny(MAP.marketplaceRules, c));
    });
    expect(both.map((r) => concrete(r.path))).toEqual([]);
  });

  it('the Caddy snippet routes the kernel paths to platform-api:4000 before the provider and default handlers, from the same rules', () => {
    const alt = MAP.kernelOwnerRules.map((r) => r.pattern).join('|');
    expect(SNIPPET).toContain(`@kernel_owner_paths path_regexp kernel_owner ^/api/v1/(${alt})(/.*)?$`);
    const k = SNIPPET.indexOf('handle @kernel_owner_paths {\n\t\timport upstream platform-api:4000\n\t}');
    expect(k).toBeGreaterThan(-1);
    expect(k).toBeLessThan(SNIPPET.indexOf('handle @provider_paths'));
    expect(k).toBeLessThan(SNIPPET.indexOf('handle @provider_unresolved'));
    expect(SNIPPET.indexOf('platform-provider:4020')).toBeGreaterThan(k);
    expect(SNIPPET).toContain('import upstream platform-marketplace:4010');
  });

  it('D-4 U2: an unreachable kernel owner is the typed 503 UPSTREAM_UNAVAILABLE (owner platform) from a site-level handle_errors whose path matcher is the routing one, byte for byte', () => {
    const body: Record<string, unknown> = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { KERNEL_OWNER_UNAVAILABLE } from ${JSON.stringify(GEN)}; process.stdout.write(JSON.stringify(KERNEL_OWNER_UNAVAILABLE));`], { cwd: API, encoding: 'utf8' }));
    expect(body).toEqual({ code: 'UPSTREAM_UNAVAILABLE', message: expect.any(String), state: 'unavailable', owner: 'platform', retryable: true });
    const split = SNIPPET.slice(SNIPPET.indexOf('(kx_service_split) {'), SNIPPET.indexOf('\n}\n', SNIPPET.indexOf('(kx_service_split) {')));
    expect(split).not.toContain('handle_errors'); // Caddy refuses handle_errors inside the @platform handle that imports kx_service_split
    const start = SNIPPET.indexOf('(kx_kernel_owner_unavailable) {');
    expect(start).toBeGreaterThan(SNIPPET.indexOf('(kx_service_split) {'));
    const errors = SNIPPET.slice(start, SNIPPET.indexOf('\n}\n', start));
    expect(errors.match(/handle_errors/g)).toHaveLength(1);
    const routing = SNIPPET.match(/^\t@kernel_owner_paths (path_regexp kernel_owner \S+)$/m)?.[1];
    expect(routing).toBeDefined();
    expect(errors.match(/^\t\t\t(path_regexp kernel_owner \S+)$/m)?.[1]).toBe(routing);
    // F19: the owner matcher carries the predicate of the workspace @kernel_owner_route (flag and service ids, kiorly-workspace compose/Caddyfile at dc248cc3), so a
    // kernel path with the flag off, or a down upstream of another service id (passport, webhooks...), keeps Caddy's default answer instead of `owner: platform`
    const matcher = errors.match(/^\t\t@kernel_owner_unavailable \{\n([\s\S]*?)\n\t\t\}$/m)?.[1]?.split('\n').map((l) => l.trim());
    expect(matcher).toEqual([
      'expression `"{$KX_KERNEL_OWNER_ROUTE:off}" == "on" && {err.status_code} in [502, 503, 504]`',
      'header_regexp X-Kx-Service ^(kiorly\\.api|kiorly\\.marketing|kiorly\\.admin)$',
      routing,
    ]);
    expect(errors).toContain(`respond \`${JSON.stringify(body)}\` 503`);
    expect(errors).toContain('header Content-Type application/json');
  });

  it('mutants turn the coverage check red: dropping any single rule leaves routes uncovered; narrowing a rule or removing its sub-path boundary does too', () => {
    for (const drop of MAP.kernelOwnerRules) expect(covered(MAP.kernelOwnerRules.filter((r) => r !== drop)).length).toBeGreaterThan(0);
    const narrowed = MAP.kernelOwnerRules.map((r) => (r.pattern === 'admin/internal/help' ? { regex: '^/api/v1/admin/internal/help/catalogue(/.*)?$' } : r.pattern === 'reference/v1' ? { regex: '^/api/v1/reference/v1/catalogues(/.*)?$' } : r.pattern === 'admin/provider-adapters' ? { regex: '^/api/v1/admin/provider-adapters$' } : r.pattern === 'webhooks/inbox' ? { regex: '^/api/v1/webhooks/inbox$' } : r));
    expect(covered(narrowed).length).toBeGreaterThan(0);
    const noSubpath = MAP.kernelOwnerRules.map((r) => ({ regex: r.regex.replace('(/.*)?$', '$') }));
    expect(covered(noSubpath).length).toBeGreaterThan(0);
  });

  /** runs the generator's own pattern-level checker in a child (ESM) with a kernel list and rule families */
  const disjointError = (kernelPatterns: string[], families: { providerRules?: unknown[]; unresolved?: string[]; marketplaceRules?: unknown[] }): string => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { assertKernelDisjoint } from ${JSON.stringify(GEN)}; const input = JSON.parse(process.argv[1]); try { assertKernelDisjoint(input.kernel.map((pattern) => ({ pattern, dirs: ['x'] })), input.families); process.stdout.write(JSON.stringify('')); } catch (e) { process.stdout.write(JSON.stringify(String(e.message))); }`, JSON.stringify({ kernel: kernelPatterns, families })], { cwd: API, encoding: 'utf8' }));
  const REAL = { providerRules: MAP.providerRules, unresolved: MAP.unresolved, marketplaceRules: MAP.marketplaceRules };
  const KERNEL = MAP.kernelOwnerRules.map((r) => r.pattern);

  it('pattern level: the 12 real prefixes are disjoint from the committed provider, unresolved and marketplace rules (the generator would throw otherwise)', () => {
    expect(disjointError(KERNEL, REAL)).toBe('');
  });

  it('mutant per rule family: a kernel prefix equal to, a prefix of, or below a provider rule / unresolved path / marketplace rule makes the generator throw (even with no scanned route)', () => {
    // provider family: equal, below, and a prefix of a provider rule (admin/pharmacy -> admin), parameter segment rules (providers/:/view)
    for (const bad of ['pharmacy', 'pharmacy/x', 'me/care/bookings', 'admin/payments', 'admin/lab', 'providers/:/view']) expect([bad, disjointError([...KERNEL, bad], REAL)]).toEqual([bad, expect.stringContaining('providerRules')]);
    // unresolved family
    for (const bad of ['bookings', 'bookings/:', 'providers/:', 'providers/x']) expect([bad, disjointError([...KERNEL, bad], { ...REAL, providerRules: [] })]).toEqual([bad, expect.stringContaining('unresolved')]);
    // marketplace carve-out family (the committed list is empty, so the mutant supplies one; entries carry `pattern` or only a `regex`)
    expect(disjointError([...KERNEL, 'status/extra'], { ...REAL, marketplaceRules: [{ pattern: 'status/extra', regex: '^/api/v1/status/extra$' }] })).toContain('marketplaceRules');
    expect(disjointError(KERNEL, { ...REAL, marketplaceRules: [{ regex: '^/api/v1/support/policy(/.*)?$' }] })).toContain('marketplaceRules');
    expect(disjointError(KERNEL, { ...REAL, marketplaceRules: [{ regex: '^/api/v1/admin/status/[^/]+(/.*)?$' }] })).toContain('marketplaceRules');
  });
  /** runs the generator's real build() in a child, optionally with an injected extra kernel rule; reports whether it threw (and the message) plus the rule count it built */
  const buildOutcome = (extra: Array<{ pattern: string; dirs: string[] }>): { threw: string; kernelOwnerRules: number } => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { build, KERNEL_OWNER_RULES } from ${JSON.stringify(GEN)}; const extra = JSON.parse(process.argv[1]); try { const m = build({ kernelRules: [...KERNEL_OWNER_RULES, ...extra] }); process.stdout.write(JSON.stringify({ threw: '', kernelOwnerRules: m.kernelOwnerRules.length })); } catch (e) { process.stdout.write(JSON.stringify({ threw: String(e.message), kernelOwnerRules: -1 })); }`, JSON.stringify(extra)], { cwd: API, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

  it('wiring: build() itself calls assertKernelDisjoint (an injected kernel prefix under a frozen provider rule or unresolved path makes build() throw), and still builds the real 18', () => {
    expect(buildOutcome([])).toEqual({ threw: '', kernelOwnerRules: 18 });
    expect(buildOutcome([{ pattern: 'pharmacy', dirs: ['x'] }]).threw).toContain('kernelOwnerRules pharmacy overlaps providerRules');
    expect(buildOutcome([{ pattern: 'bookings', dirs: ['x'] }]).threw).toContain('kernelOwnerRules bookings overlaps');
  });

  it("wiring: build() passes the frozen unresolved list to assertKernelDisjoint (a kernel prefix related ONLY to an unresolved entry, not to any frozen provider rule, makes build() throw)", () => {
    // `bookings/:/zzz` has the unresolved entries `bookings` and `bookings/:` as prefixes but differs from every provider rule (`bookings/:/cancel`, ...) at the third segment
    expect(buildOutcome([{ pattern: 'bookings/:/zzz', dirs: ['x'] }]).threw).toContain('kernelOwnerRules bookings/:/zzz overlaps unresolved');
  });
});
