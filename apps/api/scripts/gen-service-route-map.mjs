// Which service serves which URL path (the gateway routing plan). Static scan of every @Controller (no boot): controller base path joined with each method
// path, owner = zone of the top-level module directory (boundaries/classification.json). Both services embed SHARED, so only PROVIDER routes need a rule:
// the default target is the marketplace service. A PROVIDER rule is the SHORTEST path prefix that no MARKETPLACE route lives under; two routes of different
// zones with the same full path pattern cannot be split by path and are listed under `unresolved`. Writes boundaries/service-route-map.json.
//   node scripts/gen-service-route-map.mjs            write
//   node scripts/gen-service-route-map.mjs --check    exit 1 when stale
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadJson, makeZoneOf } from './module-dependency-map.mjs';
import { PACKAGE_ONLY_DIRS, platformSrcFiles } from '../../../scripts/platform-src.mjs';

const API = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(API, 'src');
const OUT = join(API, 'boundaries', 'service-route-map.json');
const SNIPPET = join(API, '..', '..', 'infra', 'kx-test-services', 'Caddyfile.services.snippet');
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'generated' && d.endsWith('prisma') ? [] : walk(p)) : [p]; });
const segs = (p) => String(p).split('/').filter(Boolean).map((s) => (s.startsWith(':') || s === '*' ? ':' : s));
const SKIP_DIRS = new Set(['service-profile', 'service-ports', 'provider-ports', 'marketplace-search']); // added only by the service entry points

export function routes() {
  const zoneOf = makeZoneOf(loadJson('classification.json'));
  const out = [];
  // controllers of the SHARED zone ship in @kiorly/platform: scan the virtual union of apps/api/src and the package sources
  const own = walk(SRC).filter((x) => x.endsWith('.ts') && !x.endsWith('.spec.ts') && !x.endsWith('.d.ts')).map((f) => ({ rel: relative(SRC, f).split(sep), abs: f }));
  const have = new Set(own.map((x) => x.rel.join('/')));
  const pkg = platformSrcFiles().filter((x) => x.rel.endsWith('.ts') && !x.rel.endsWith('.d.ts') && !PACKAGE_ONLY_DIRS.some((d) => x.rel.startsWith(d)) && !/(^|\/)prisma\/generated\//.test(x.rel) && !have.has(x.rel)).map((x) => ({ rel: x.rel.split('/'), abs: x.abs }));
  for (const { rel, abs: f } of [...own, ...pkg]) {
    if (rel.length < 2 || SKIP_DIRS.has(rel[0])) continue;
    const dir = rel[0], text = readFileSync(f, 'utf8');
    const heads = [...text.matchAll(/@Controller\(\s*(?:\[([^\]]*)\]|(['"`])([^'"`]*)\2)?\s*\)/g)];
    heads.forEach((m, i) => {
      const body = text.slice(m.index, i + 1 < heads.length ? heads[i + 1].index : text.length);
      const bases = m[1] !== undefined ? [...m[1].matchAll(/['"`]([^'"`]*)['"`]/g)].map((x) => x[1]) : [m[3] ?? ''];
      const methods = [...body.matchAll(/@(?:Get|Post|Put|Patch|Delete|All)\(\s*(?:(['"`])([^'"`]*)\1)?\s*\)/g)].map((x) => x[2] ?? '');
      for (const b of bases) for (const mp of methods.length ? methods : ['']) out.push({ path: segs(`${b}/${mp}`), dir, zone: zoneOf(dir) });
    });
  }
  return out.filter((r) => r.path.length);
}
const key = (p) => p.join('/');
/**
 * P12-08: path prefixes owned by the kernel (PLATFORM) owner process, NOT by the provider service and NOT by the marketplace business process. Source of truth for the
 * `kernelOwnerRules` of the route map (never read back from the committed file). Disjoint from providerRules/unresolved (build() throws otherwise). Edge target: the owner
 * upstream platform-api:4000, switched on only by the workspace Caddy flag KX_KERNEL_OWNER_ROUTE (default off), so adding a rule here changes no live traffic.
 */
export const KERNEL_OWNER_RULES = Object.freeze([
  // P12-30-C: exact owner-only audit-chain routes (P12-30-B lifted them out of OpsModule/CommsAdminController/InternalDashboardsController into the owner kernel's
  // AuditChainAdminModule). The Marketplace business role does not mount them; the edge sends these exact paths to the kernel owner (platform-api) only when
  // KX_KERNEL_OWNER_ROUTE is on, like every kernelOwnerRule. `admin/comms/audit` is the two comms chain routes only (other admin/comms/* routes stay Marketplace);
  // `admin/internal/legal/seal-verify` is the single legal seal-verify route (the rest of admin/internal/* stays Marketplace, e.g. the dashboards and support lookup).
  { pattern: 'admin/audit-integrity', dirs: ['ops'] },
  { pattern: 'admin/comms/audit', dirs: ['audit-outbox'] },
  // P12-28-E (E-1, ruling 20261228T0215Z D-1/D-2): the whole EmpiModule, 24 admin + 6 partner + 5 patient routes, all under these three prefixes and no other module's.
  { pattern: 'admin/empi', dirs: ['empi'] },
  { pattern: 'admin/internal/help', dirs: ['help'] },
  { pattern: 'admin/internal/legal/seal-verify', dirs: ['audit-outbox'] },
  { pattern: 'admin/policy', dirs: ['policy'] },
  { pattern: 'admin/provider-adapters', dirs: ['providers'] },
  { pattern: 'admin/qualification', dirs: ['qualification'] },
  { pattern: 'admin/reference-catalogues', dirs: ['reference-catalogue'] },
  { pattern: 'admin/status', dirs: ['status'] },
  { pattern: 'admin/support', dirs: ['status'] },
  { pattern: 'me/identity', dirs: ['empi'] },
  { pattern: 'partner/empi', dirs: ['empi'] },
  { pattern: 'reference/v1', dirs: ['reference-catalogue'] },
  { pattern: 'status', dirs: ['status'] },
  { pattern: 'support/guest-tickets', dirs: ['status'] },
  { pattern: 'support/policy', dirs: ['status'] },
  { pattern: 'webhooks/inbox', dirs: ['webhooks'] },
].map((r) => Object.freeze({ ...r, dirs: Object.freeze([...r.dirs]) })));
const rxOf = (pre) => `^/api/v1/${pre.map((s) => (s === ':' ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}(/.*)?$`;
export function kernelOwnerRules(rules = KERNEL_OWNER_RULES) {
  return [...rules].sort((a, b) => a.pattern.localeCompare(b.pattern)).map((r) => {
    if (!r.dirs.length) throw new Error(`kernel owner rule ${r.pattern} has no dirs`);
    return { pattern: r.pattern, regex: rxOf(r.pattern.split('/')), dirs: [...r.dirs] };
  });
}
/** Path segments of a gateway rule: its `pattern`, else derived from its `regex` (`[^/]+` = one segment `:`). */
const ruleSegs = (r) => (typeof r === 'string' ? r : r.pattern ?? String(r.regex).replace(/^\^\/api\/v1\//, '').replace(/\(\/\.\*\)\?\$$/, '').replace(/\$$/, '').replace(/\[\^\/\]\+/g, ':').replace(/\\(.)/g, '$1')).split('/').filter(Boolean).map((q) => (/^:[\w-]+$/.test(q) || /^\{[\w-]+\}$/.test(q) ? ':' : q));
/** Segment-wise prefix relation, `:` matches one segment: true when one path is equal to, a prefix of, or has as prefix the other. */
const prefixRelated = (a, b) => { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i] && a[i] !== ':' && b[i] !== ':') return false; return true; };
/** P12-08 fail closed at pattern level (provider controllers are not scanned here): a kernel prefix must not be equal to, a prefix of, or have as prefix ANY provider rule, unresolved path or marketplace rule. */
export function assertKernelDisjoint(kernel, { providerRules = [], unresolved = [], marketplaceRules = [] } = {}) {
  const others = [['providerRules', providerRules], ['unresolved', unresolved], ['marketplaceRules', marketplaceRules]];
  for (const k of kernel) for (const [family, list] of others) for (const o of list) if (prefixRelated(ruleSegs(k), ruleSegs(o))) throw new Error(`kernelOwnerRules ${k.pattern} overlaps ${family} ${typeof o === 'string' ? o : o.pattern ?? o.regex}`);
}
/**
 * E2-T1 (Admin separation): the route-level allow-list of the Admin service (`adminRules`). ONE source, three consumers, none wired yet (no guard, no Caddy block, no snippet change here):
 *  (a) the in-process allow-list of the future `AdminRouteAllowListGuard`  -> adminAllowList(),
 *  (b) the Caddy `@admin_owned` path matcher (E3)                          -> adminCaddyMatcher(),
 *  (c) the per-owner matchers of the typed error (`owner: admin`)          -> adminOwnerMatchers().
 * Step 1 serves exactly five routes (design 1.2): health live, ready, service and the two admin/runtime GETs. Every rule is EXACT: a new prefix rule needs an explicit `kind: 'prefix'` and a review.
 * Pure and deterministic: no clock, no network, no filesystem. Patterns are lower-case literals; matching is case SENSITIVE (Caddy `path_regexp` is, Express is not: the guard must use
 * matchAdminRule so `Admin/Runtime` is not served by Admin and 404s where it lands).
 */
export const ADMIN_RULES = Object.freeze([
  { pattern: 'admin/runtime/dependencies', kind: 'exact', methods: ['GET'] },
  { pattern: 'admin/runtime/status', kind: 'exact', methods: ['GET'] },
  { pattern: 'health/live', kind: 'exact', methods: ['GET'] },
  { pattern: 'health/ready', kind: 'exact', methods: ['GET'] },
  { pattern: 'health/service', kind: 'exact', methods: ['GET'] },
].map((r) => Object.freeze({ ...r, methods: Object.freeze([...r.methods]) })));
const ADMIN_SEG = /^[a-z0-9][a-z0-9._-]*$/;
const escRx = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Normalises a rule pattern to its segments. A path parameter (`:id` or `{id}`) becomes the one-segment marker `:`. Throws on anything that could widen a rule:
 * empty or `.`/`..` segments, upper case, `%`, `*`, `\`, whitespace, a leading or trailing slash.
 */
export function normaliseAdminPattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.length) throw new Error('admin rule pattern must be a non-empty string');
  if (pattern.startsWith('/') || pattern.endsWith('/')) throw new Error(`admin rule ${pattern}: no leading or trailing slash`);
  return pattern.split('/').map((seg) => {
    if (/^:[a-zA-Z_][\w-]*$/.test(seg) || /^\{[a-zA-Z_][\w-]*\}$/.test(seg)) return ':';
    if (seg === '.' || seg === '..' || !ADMIN_SEG.test(seg)) throw new Error(`admin rule ${pattern}: segment "${seg}" is not an allowed lower-case literal`);
    return seg;
  });
}
const adminSegRx = (segs) => segs.map((q) => (q === ':' ? '[^/]+' : escRx(q))).join('/');
/** `^/api/v1/<segments>$` for an exact rule, `^/api/v1/<segments>(/.*)?$` for a prefix rule (same anchoring as the provider and kernel rules). */
export function adminRuleRegex(pattern, kind = 'exact') {
  if (kind !== 'exact' && kind !== 'prefix') throw new Error(`admin rule ${pattern}: kind must be exact or prefix`);
  return `^/api/v1/${adminSegRx(normaliseAdminPattern(pattern))}${kind === 'prefix' ? '(/.*)?$' : '$'}`;
}
/** Validated, sorted rules with their regex. Throws on a duplicate pattern, an empty or non-GET-style method list, or a bad pattern. `rules` is an injection point for tests (default ADMIN_RULES). */
export function adminRules(rules = ADMIN_RULES) {
  if (!rules || typeof rules[Symbol.iterator] !== 'function' || ![...rules].length) throw new Error('no admin rules: an empty Admin rule set must never become a catch-all (fail closed)');
  const seen = new Set();
  return [...rules].sort((a, b) => a.pattern.localeCompare(b.pattern)).map((r) => {
    const kind = r.kind ?? 'exact';
    const regex = adminRuleRegex(r.pattern, kind);
    const id = normaliseAdminPattern(r.pattern).join('/');
    if (seen.has(id)) throw new Error(`duplicate admin rule ${r.pattern}`);
    seen.add(id);
    const methods = [...new Set(r.methods ?? [])].sort();
    if (!methods.length || methods.some((m) => !/^[A-Z]+$/.test(m))) throw new Error(`admin rule ${r.pattern}: methods must be a non-empty list of upper-case HTTP verbs`);
    return { pattern: r.pattern, kind, methods, owner: 'admin', regex };
  });
}
/**
 * Request-path normalisation (fail closed, returns null for anything ambiguous). The path is the raw path WITHOUT query: it must start with /api/v1/ and contain no `?`, `#`, `%`
 * (an encoded dot, slash or backslash would be decoded differently by the edge, Express and a proxy, so no encoding is accepted at all), backslash, any character outside printable ASCII (C0/C1 controls, DEL,
 * space, U+2028/2029, NBSP, BOM, every non-ASCII character), empty segment (`//`), or `.` / `..` segment. A trailing slash is NOT stripped: an exact rule does not match it. Case is NOT folded.
 */
export function normaliseAdminRequestPath(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/api/v1/')) return null;
  if (/[^\u0021-\u007e]|[?#%\\]/.test(raw)) return null;
  const segs = raw.slice('/api/v1/'.length).split('/');
  const body = segs.length && segs[segs.length - 1] === '' ? segs.slice(0, -1) : segs;
  if (!body.length || body.some((q) => q === '' || q === '.' || q === '..')) return null;
  return raw;
}
/** The reference matcher the guard and the edge contract test share: normalise first (null = not served), then method and regex, case sensitive. Returns the rule or null. */
export function matchAdminRule(rules, method, raw) {
  const path = normaliseAdminRequestPath(raw);
  if (path === null) return null;
  return rules.find((r) => r.methods.includes(method) && new RegExp(r.regex).test(path)) ?? null;
}
/** Output helpers refuse an empty set and any rule whose kind, pattern or regex is not what adminRules() would produce for it (fail closed, never a catch-all). */
function assertAdminRuleSet(rules) {
  if (!Array.isArray(rules) || !rules.length) throw new Error('no admin rules: refusing to build an output from an empty rule set');
  for (const r of rules) if (!r || r.regex !== adminRuleRegex(r.pattern, r.kind)) throw new Error(`admin rule ${r && r.pattern} is not a rule produced by adminRules() (kind, pattern or regex mismatch)`);
}
/** (a) in-process allow-list entries, most specific (longest) first. */
export function adminAllowList(rules) {
  assertAdminRuleSet(rules);
  return [...rules].sort((a, b) => b.pattern.split('/').length - a.pattern.split('/').length || a.pattern.localeCompare(b.pattern)).flatMap((r) => r.methods.map((method) => ({ method, regex: r.regex })));
}
/** (b) the single Caddy (Go RE2) expression for `@admin_owned`: `^/api/v1/(?:a$|b(?:/.*)?$)`. Not written into any Caddyfile or snippet by this task. */
export function adminCaddyMatcher(rules) {
  assertAdminRuleSet(rules);
  const alt = [...rules].sort((a, b) => a.pattern.localeCompare(b.pattern)).map((r) => `${adminSegRx(normaliseAdminPattern(r.pattern))}${r.kind === 'prefix' ? '(?:/.*)?' : ''}$`).join('|');
  return `^/api/v1/(?:${alt})`;
}
/** (c) per-owner matchers for the typed error, most specific first; the label is always `admin`, never a default owner. */
export function adminOwnerMatchers(rules) {
  assertAdminRuleSet(rules);
  return [...rules].sort((a, b) => b.pattern.split('/').length - a.pattern.split('/').length || a.pattern.localeCompare(b.pattern)).map((r) => ({ owner: r.owner, regex: r.regex }));
}
/** Fail closed at pattern level: no Admin rule may be equal to, a prefix of, or have as prefix any provider rule, unresolved path, marketplace carve-out or kernel owner rule (the three lists the edge already has). */
export function assertAdminDisjoint(admin, { providerRules = [], unresolved = [], marketplaceRules = [], kernelOwnerRules: kernel = [] } = {}) {
  const others = [['providerRules', providerRules], ['unresolved', unresolved], ['marketplaceRules', marketplaceRules], ['kernelOwnerRules', kernel]];
  for (const a of admin) for (const [family, list] of others) for (const o of list) if (prefixRelated(ruleSegs(a), ruleSegs(o))) throw new Error(`adminRules ${a.pattern} overlaps ${family} ${typeof o === 'string' ? o : o.pattern ?? o.regex}`);
}
/** `kernelRules` is an injection point for the wiring test only (default: the real KERNEL_OWNER_RULES). */
export function build({ kernelRules = KERNEL_OWNER_RULES, adminRulesIn = ADMIN_RULES } = {}) {
  const all = routes();
  const mp = all.filter((r) => r.zone === 'MARKETPLACE'), pv = all.filter((r) => r.zone === 'PROVIDER');
  const under = (rs, pre) => rs.some((r) => pre.every((s, i) => r.path[i] === s));
  const rules = new Map(); const unresolved = new Set();
  for (const r of pv) {
    let pre = null;
    for (let d = 1; d <= r.path.length; d++) { const cand = r.path.slice(0, d); if (!under(mp, cand)) { pre = cand; break; } }
    if (!pre) { unresolved.add(key(r.path)); continue; }
    rules.set(key(pre), { prefix: pre, dirs: new Set() }); rules.get(key(pre)).dirs.add(r.dir);
  }
  // drop a rule when a shorter rule already covers it
  const keep = [...rules.values()].filter((a) => ![...rules.values()].some((b) => b !== a && b.prefix.length < a.prefix.length && b.prefix.every((s, i) => a.prefix[i] === s)));
  const regex = (pre) => `^/api/v1/${pre.map((s) => (s === ':' ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}(/.*)?$`;
  const frozen = !pv.length && existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
  // P12-08 fail-closed: a kernel owner rule must never share a concrete route with a provider rule or an unresolved (same path, both zones) entry
  const kernel = kernelOwnerRules(kernelRules);
  const provRx = (frozen ? frozen.providerRules : keep.map((r) => ({ regex: regex(r.prefix) }))).map((r) => new RegExp(r.regex));
  const unresolvedList = frozen ? frozen.unresolved : [...unresolved];
  assertKernelDisjoint(kernel, { providerRules: frozen ? frozen.providerRules : keep.map((r) => ({ pattern: key(r.prefix), regex: regex(r.prefix) })), unresolved: unresolvedList, marketplaceRules: frozen ? frozen.marketplaceRules ?? [] : [] });
  const admin = adminRules(adminRulesIn);
  assertAdminDisjoint(admin, { providerRules: frozen ? frozen.providerRules : keep.map((r) => ({ pattern: key(r.prefix), regex: regex(r.prefix) })), unresolved: unresolvedList, marketplaceRules: frozen ? frozen.marketplaceRules ?? [] : [], kernelOwnerRules: kernel });
  const sameShape = (a, b) => { const x = a.split('/'), y = b.split('/'); return x.length === y.length && x.every((q, i) => q === y[i] || q === ':' || y[i] === ':'); };
  for (const r of all) {
    const concrete = '/api/v1/' + r.path.map((q) => (q === ':' ? 'x' : q)).join('/');
    if (!kernel.some((k) => new RegExp(k.regex).test(concrete))) continue;
    if (provRx.some((rx) => rx.test(concrete)) || unresolvedList.some((u) => sameShape(u, r.path.join('/')))) throw new Error(`kernelOwnerRules overlap a provider/unresolved rule at ${concrete}`);
  }
  // The provider controllers are not in this repository any more (kiorly-provider-services owns them). The gateway still needs their path rules, so with no provider route
  // in the scan the committed rules are FROZEN: kept as they are, and changed only when the provider repository publishes a new plan (a manual, reviewed edit).
  return {
    _doc: 'GENERATED by scripts/gen-service-route-map.mjs. Gateway plan: a request whose path matches a provider rule goes to the provider service, everything else to the marketplace service (both embed SHARED). Rules are the shortest provider prefixes no marketplace route lives under; `:` is one path segment.',
    globalPrefix: '/api/v1',
    counts: { routes: all.length, marketplaceRoutes: mp.length, providerRoutes: pv.length, sharedRoutes: all.length - mp.length - pv.length, providerRules: frozen ? frozen.providerRules.length : keep.length, unresolved: frozen ? frozen.unresolved.length : unresolved.size, providerRulesFrozen: !!frozen, kernelOwnerRules: kernel.length, adminRules: admin.length },
    providerRules: frozen ? frozen.providerRules : keep.sort((a, b) => key(a.prefix).localeCompare(key(b.prefix))).map((r) => ({ pattern: key(r.prefix), regex: regex(r.prefix), dirs: [...r.dirs].sort() })),
    unresolved: frozen ? frozen.unresolved : [...unresolved].sort(),
    // Paths the MARKETPLACE serves that sit under a provider prefix (a provider rule is a prefix; the gateway matches these first and sends them to the marketplace). Reviewed manual entries, kept when the provider rules are frozen.
    marketplaceRules: frozen ? frozen.marketplaceRules ?? [] : [],
    // P12-08: paths owned by the kernel (PLATFORM) owner process (platform-api), generated from KERNEL_OWNER_RULES above. Additive: providerRules/unresolved/marketplaceRules are untouched.
    kernelOwnerRules: kernel,
    // E2-T1: the Admin service route allow-list (exact rules, step 1 = health + admin/runtime). Additive: nothing above changes, no snippet or Caddy output reads it yet.
    adminRules: admin,
  };
}
/**
 * D-4 U2: body of the typed 503 the edge answers when the kernel owner (platform-api) is unreachable on a kernel-owner path. The edge error contract `UPSTREAM_UNAVAILABLE`
 * (Clinic `_docs/admin-separation/ADMIN_RUNTIME_AND_EDGE_DESIGN_2026-12-27.md`, error-code registry and section 2 (c), `owner: platform` for the kernel owner), plus the
 * `message` every API error carries (Docs/API.md). No typed-answer flag of its own: the KX_KERNEL_OWNER_ROUTE gate below is the switch.
 */
export const KERNEL_OWNER_UNAVAILABLE = Object.freeze({ code: 'UPSTREAM_UNAVAILABLE', message: 'The owning service is unavailable', state: 'unavailable', owner: 'platform', retryable: true });
/**
 * Design F19 (owner label = routing): the predicate of the workspace `@kernel_owner_route` (kiorly-workspace infra/tofu/deploy/compose/Caddyfile), the flag and the service ids
 * that route a kernel-owner path to platform-api. With the flag off, or for any other service id, the typed answer must not fire. Change it only together with that matcher.
 */
export const KERNEL_OWNER_ROUTE_GATE = Object.freeze({ flag: 'KX_KERNEL_OWNER_ROUTE', serviceIds: '^(kiorly\\.api|kiorly\\.marketing|kiorly\\.admin)$' });
export function snippet(m) {
  const mpAlt = (m.marketplaceRules ?? []).map((r) => r.regex.replace(/^\^\/api\/v1\//, '').replace(/\$$/, '')).join('|');
  const alt = m.providerRules.map((r) => r.regex.replace(/^\^\/api\/v1\//, '').replace(/\(\/\.\*\)\?\$$/, '')).join('|');
  const kernelAlt = (m.kernelOwnerRules ?? []).map((r) => r.regex.replace(/^\^\/api\/v1\//, '').replace(/\(\/\.\*\)\?\$$/, '')).join('|');
  return `# GENERATED by apps/api/scripts/gen-service-route-map.mjs from apps/api/boundaries/service-route-map.json. kx-test (TEST) only.
# Path split of the platform API between the two services. Provider-owned paths go to platform-provider, every other path to platform-marketplace
# (both embed the SHARED platform). Replaces \`import upstream platform-api:4000\` inside the @platform handler ONLY when the "services" compose profile runs
# AND the founder flips routing (see Docs/SERVICE_SEPARATION_RUNTIME.md section 4). Unresolved paths (same path owned by both zones) go to the provider service.
(kx_service_split) {
	${mpAlt ? `@marketplace_carveouts path_regexp marketplace ^/api/v1/(${mpAlt})$\n\thandle @marketplace_carveouts {\n\t\timport upstream platform-marketplace:4010\n\t}\n\t` : ''}${kernelAlt ? `@kernel_owner_paths path_regexp kernel_owner ^/api/v1/(${kernelAlt})(/.*)?$\n\thandle @kernel_owner_paths {\n\t\timport upstream platform-api:4000\n\t}\n\t` : ''}@provider_paths path_regexp provider ^/api/v1/(${alt})(/.*)?$
	@provider_unresolved path ${m.unresolved.map((u) => '/api/v1/' + u.replace(/:/g, '*')).join(' ')}
	handle @provider_paths {
		import upstream platform-provider:4020
	}
	handle @provider_unresolved {
		import upstream platform-provider:4020
	}
	handle {
		import upstream platform-marketplace:4010
	}
}
${kernelAlt ? `
# Typed 503 when the kernel owner is unreachable on a kernel-owner path (D-4 U2). Caddy refuses handle_errors inside a handle, so this is its own snippet: import
# kx_kernel_owner_unavailable once at the site level, never inside a handle. The matcher carries the predicate of the workspace @kernel_owner_route (design F19): the
# ${KERNEL_OWNER_ROUTE_GATE.flag} flag, the same X-Kx-Service ids and the @kernel_owner_paths path_regexp byte for byte. So it answers only when that route really sent the request
# to platform-api: with the flag off, or for another service id (passport, webhooks...), every error keeps Caddy's default answer. It answers only errors Caddy raises
# itself (dial failure, no healthy upstream, timeout); a 502/503/504 that a reachable upstream returns passes through untouched.
(kx_kernel_owner_unavailable) {
	handle_errors {
		@kernel_owner_unavailable {
			expression \`"{$${KERNEL_OWNER_ROUTE_GATE.flag}:off}" == "on" && {err.status_code} in [502, 503, 504]\`
			header_regexp X-Kx-Service ${KERNEL_OWNER_ROUTE_GATE.serviceIds}
			path_regexp kernel_owner ^/api/v1/(${kernelAlt})(/.*)?$
		}
		handle @kernel_owner_unavailable {
			header Content-Type application/json
			header Cache-Control no-store
			respond \`${JSON.stringify(KERNEL_OWNER_UNAVAILABLE)}\` 503
		}
	}
}
` : ''}`;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const m = build(); const text = JSON.stringify(m, null, 2) + '\n'; const snip = snippet(m);
  if (process.argv.includes('--check')) { if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== text || !existsSync(SNIPPET) || readFileSync(SNIPPET, 'utf8') !== snip) { console.error('boundaries/service-route-map.json is stale: run node scripts/gen-service-route-map.mjs'); process.exit(1); } console.log('service-route-map.json is current'); }
  else { writeFileSync(OUT, text); writeFileSync(SNIPPET, snip); console.log(JSON.stringify(m.counts)); }
}
