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
  { pattern: 'admin/internal/help', dirs: ['help'] },
  { pattern: 'admin/policy', dirs: ['policy'] },
  { pattern: 'admin/reference-catalogues', dirs: ['reference-catalogue'] },
  { pattern: 'admin/status', dirs: ['status'] },
  { pattern: 'admin/support', dirs: ['status'] },
  { pattern: 'reference/v1', dirs: ['reference-catalogue'] },
  { pattern: 'status', dirs: ['status'] },
  { pattern: 'support/guest-tickets', dirs: ['status'] },
  { pattern: 'support/policy', dirs: ['status'] },
].map((r) => Object.freeze({ ...r, dirs: Object.freeze([...r.dirs]) })));
const rxOf = (pre) => `^/api/v1/${pre.map((s) => (s === ':' ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}(/.*)?$`;
export function kernelOwnerRules(rules = KERNEL_OWNER_RULES) {
  return [...rules].sort((a, b) => a.pattern.localeCompare(b.pattern)).map((r) => {
    if (!r.dirs.length) throw new Error(`kernel owner rule ${r.pattern} has no dirs`);
    return { pattern: r.pattern, regex: rxOf(r.pattern.split('/')), dirs: [...r.dirs] };
  });
}
/** Path segments of a gateway rule: its `pattern`, else derived from its `regex` (`[^/]+` = one segment `:`). */
const ruleSegs = (r) => (typeof r === 'string' ? r : r.pattern ?? String(r.regex).replace(/^\^\/api\/v1\//, '').replace(/\(\/\.\*\)\?\$$/, '').replace(/\$$/, '').replace(/\[\^\/\]\+/g, ':').replace(/\\(.)/g, '$1')).split('/').filter(Boolean);
/** Segment-wise prefix relation, `:` matches one segment: true when one path is equal to, a prefix of, or has as prefix the other. */
const prefixRelated = (a, b) => { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i] && a[i] !== ':' && b[i] !== ':') return false; return true; };
/** P12-08 fail closed at pattern level (provider controllers are not scanned here): a kernel prefix must not be equal to, a prefix of, or have as prefix ANY provider rule, unresolved path or marketplace rule. */
export function assertKernelDisjoint(kernel, { providerRules = [], unresolved = [], marketplaceRules = [] } = {}) {
  const others = [['providerRules', providerRules], ['unresolved', unresolved], ['marketplaceRules', marketplaceRules]];
  for (const k of kernel) for (const [family, list] of others) for (const o of list) if (prefixRelated(ruleSegs(k), ruleSegs(o))) throw new Error(`kernelOwnerRules ${k.pattern} overlaps ${family} ${typeof o === 'string' ? o : o.pattern ?? o.regex}`);
}
/** `kernelRules` is an injection point for the wiring test only (default: the real KERNEL_OWNER_RULES). */
export function build({ kernelRules = KERNEL_OWNER_RULES } = {}) {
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
    counts: { routes: all.length, marketplaceRoutes: mp.length, providerRoutes: pv.length, sharedRoutes: all.length - mp.length - pv.length, providerRules: frozen ? frozen.providerRules.length : keep.length, unresolved: frozen ? frozen.unresolved.length : unresolved.size, providerRulesFrozen: !!frozen, kernelOwnerRules: kernel.length },
    providerRules: frozen ? frozen.providerRules : keep.sort((a, b) => key(a.prefix).localeCompare(key(b.prefix))).map((r) => ({ pattern: key(r.prefix), regex: regex(r.prefix), dirs: [...r.dirs].sort() })),
    unresolved: frozen ? frozen.unresolved : [...unresolved].sort(),
    // Paths the MARKETPLACE serves that sit under a provider prefix (a provider rule is a prefix; the gateway matches these first and sends them to the marketplace). Reviewed manual entries, kept when the provider rules are frozen.
    marketplaceRules: frozen ? frozen.marketplaceRules ?? [] : [],
    // P12-08: paths owned by the kernel (PLATFORM) owner process (platform-api), generated from KERNEL_OWNER_RULES above. Additive: providerRules/unresolved/marketplaceRules are untouched.
    kernelOwnerRules: kernel,
  };
}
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
`;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const m = build(); const text = JSON.stringify(m, null, 2) + '\n'; const snip = snippet(m);
  if (process.argv.includes('--check')) { if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== text || !existsSync(SNIPPET) || readFileSync(SNIPPET, 'utf8') !== snip) { console.error('boundaries/service-route-map.json is stale: run node scripts/gen-service-route-map.mjs'); process.exit(1); } console.log('service-route-map.json is current'); }
  else { writeFileSync(OUT, text); writeFileSync(SNIPPET, snip); console.log(JSON.stringify(m.counts)); }
}
