#!/usr/bin/env node
// Cross-service route-ownership contract (Decision 12 Option E, Phase B, W455). Static: no database, no booted service, no network.
//
//   node .github/ci/contract-route-ownership.mjs --provider <provider openapi at provider.ref> [--route-map <service-route-map.json>] [--pin <provider sha>] [--report <out.json>]
//
// The gateway sends a request to the provider when it matches a provider rule of the committed route map (and no marketplace carve-out), to the marketplace otherwise. The provider
// rules are FROZEN in this repository (the provider controllers left it), so nothing else compares them with what the provider really serves. This check does, against two committed artifacts:
//   provider side     the provider's committed OpenAPI at the pinned `provider.ref` (an immutable git artifact, read with a sparse checkout, no live peer)
//   marketplace side  the controller scan of this repository (`routes()` of gen-service-route-map.mjs): everything the marketplace service embeds, zones MARKETPLACE and SHARED
//   PROVIDER_OP_ROUTED_TO_MARKETPLACE   a provider operation the marketplace scan does not serve, but the gateway sends to the marketplace: a real 404 (the 22 Dec pay-route defect class)
//   MARKETPLACE_ROUTE_ROUTED_TO_PROVIDER a route only the marketplace owns (zone MARKETPLACE) that the gateway sends to the provider, which does not document it: a real 404 the other way
// Routes that both sides serve (SHARED) are never a finding. Methods are not compared (the controller scan keeps paths only): this is a PATH ownership contract. Fail closed: an unreadable or implausibly small input is a failure (exit 2), never a pass.
// Exit 0 = contract holds, 1 = findings, 2 = invalid input.
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
export const MIN_OPERATIONS = 100; // a document with fewer operations than this is a truncated or wrong input, not a small service

/** Endpoints every service entry point adds for itself (SKIP_DIRS of gen-service-route-map.mjs: service-profile, service-ports). Both services serve them; callers address a service directly, never through the gateway split. Exact, reviewed. */
export const PER_SERVICE_ENDPOINTS = new Set(['GET /api/v1/health/service', 'POST /api/v1/internal/ports/{port}/{op}']);

export class InputError extends Error {}

/** Every `METHOD /path` operation of an OpenAPI document. */
export function operationsOf(doc, label = 'document') {
  const paths = doc?.paths;
  if (!paths || typeof paths !== 'object') throw new InputError(`${label}: no paths object`);
  const ops = new Map();
  for (const [p, item] of Object.entries(paths)) for (const m of METHODS) if (item && typeof item === 'object' && item[m]) ops.set(`${m.toUpperCase()} ${p}`, p);
  if (ops.size < MIN_OPERATIONS) throw new InputError(`${label}: only ${ops.size} operations (< ${MIN_OPERATIONS}), refusing to treat it as a service surface`);
  return ops;
}

/** Compile the gateway rules of a route map once; `ownerOf(path)` mirrors `servedBy` in apps/api/test/pay-route-contract.ts and the harness gateway. */
export function gateway(routeMap) {
  if (!routeMap || !Array.isArray(routeMap.providerRules) || routeMap.providerRules.length === 0) throw new InputError('route map: no providerRules');
  const compile = (r, what) => { try { return new RegExp(r.regex); } catch (e) { throw new InputError(`route map: bad ${what} regex ${JSON.stringify(r.regex)}: ${e.message}`); } };
  const provider = routeMap.providerRules.map((r) => compile(r, 'provider rule'));
  const carve = (routeMap.marketplaceRules ?? []).map((r) => compile(r, 'marketplace rule'));
  const unresolved = (routeMap.unresolved ?? []).map((u) => new RegExp(`^/api/v1/${String(u).replace(/:[A-Za-z]*/g, '[^/]+')}$`));
  return {
    ownerOf(openapiPath) {
      const concrete = openapiPath.replace(/\{[^}]+\}/g, 'x1'); // a path parameter is one non-empty segment
      if (carve.some((re) => re.test(concrete))) return 'marketplace';
      return [...provider, ...unresolved].some((re) => re.test(concrete)) ? 'provider' : 'marketplace';
    },
    providerPatterns: routeMap.providerRules.map((r, i) => ({ pattern: r.pattern ?? r.regex, re: provider[i] })),
  };
}

/** Segment match: `:` in a scanned route is one any segment; a parameter in the document only matches a parameter. */
const segMatch = (docSegs, routeSegs) => docSegs.length === routeSegs.length && docSegs.every((s, i) => routeSegs[i] === ':' || s === routeSegs[i]);
const docSegs = (p) => p.replace(/^\/api\/v1\//, '').split('/').filter(Boolean).map((s) => (/^\{[^}]+\}$/.test(s) ? ':' : s));
const routePath = (segs) => `/api/v1/${segs.map((s) => (s === ':' ? '{p}' : s)).join('/')}`;

/** `marketplaceRoutes`: [{ path: string[] (':' = parameter), zone: 'MARKETPLACE'|'SHARED' }] from the controller scan. */
export function verify({ routeMap, providerDoc, marketplaceRoutes }) {
  const gw = gateway(routeMap);
  const P = operationsOf(providerDoc, 'provider openapi');
  if (!Array.isArray(marketplaceRoutes) || marketplaceRoutes.length < MIN_OPERATIONS) throw new InputError(`marketplace scan: ${marketplaceRoutes?.length ?? 0} routes (< ${MIN_OPERATIONS}), refusing to treat it as a service surface`);
  const providerSegs = [...P.values()].map(docSegs);
  const findings = [];
  for (const [op, p] of P) { if (PER_SERVICE_ENDPOINTS.has(op)) continue; const d = docSegs(p); if (gw.ownerOf(p) === 'marketplace' && !marketplaceRoutes.some((r) => segMatch(d, r.path))) findings.push({ code: 'PROVIDER_OP_ROUTED_TO_MARKETPLACE', op }); }
  for (const r of marketplaceRoutes) if (r.zone === 'MARKETPLACE' && gw.ownerOf(routePath(r.path)) === 'provider' && !providerSegs.some((d) => segMatch(d, r.path))) findings.push({ code: 'MARKETPLACE_ROUTE_ROUTED_TO_PROVIDER', op: `ANY ${routePath(r.path)}` });
  // Informational only (never fails): a provider rule that matches no operation the provider documents.
  const providerPaths = [...P.values()].map((p) => p.replace(/\{[^}]+\}/g, 'x1'));
  const unmatchedRules = gw.providerPatterns.filter((r) => !providerPaths.some((p) => r.re.test(p))).map((r) => r.pattern);
  findings.sort((a, b) => (a.code + a.op).localeCompare(b.code + b.op));
  return { ok: findings.length === 0, counts: { providerOperations: P.size, marketplaceRoutes: marketplaceRoutes.length, providerRules: gw.providerPatterns.length, findings: findings.length, unmatchedProviderRules: unmatchedRules.length }, findings, unmatchedRules };
}

function arg(name) { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; }
const readJson = (f, what) => { if (!f) throw new InputError(`missing --${what}`); try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { throw new InputError(`${what}: ${e.message}`); } };

async function main() {
  let result;
  try {
    const routeMapFile = arg('route-map') ?? new URL('../../apps/api/boundaries/service-route-map.json', import.meta.url).pathname;
    const scan = arg('scan-json'); // tests only: a prepared scan instead of the controller scan
    const marketplaceRoutes = scan ? readJson(scan, 'scan-json') : (await import(new URL('../../apps/api/scripts/gen-service-route-map.mjs', import.meta.url))).routes();
    result = verify({ routeMap: readJson(routeMapFile, 'route-map'), providerDoc: readJson(arg('provider'), 'provider'), marketplaceRoutes });
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    console.error(`contract-route-ownership: INVALID INPUT: ${e.message}`);
    process.exit(2);
  }
  const pin = arg('pin') ?? 'unknown';
  const lines = [`### Route-ownership contract (provider.ref ${pin.slice(0, 12)})`, '',
    `provider operations ${result.counts.providerOperations}, marketplace scanned routes ${result.counts.marketplaceRoutes}, provider gateway rules ${result.counts.providerRules}, **findings ${result.counts.findings}**`,
    ...result.findings.slice(0, 50).map((f) => `- \`${f.code}\` ${f.op}`),
    ...(result.unmatchedRules.length ? ['', `info: provider rules with no documented provider operation: ${result.unmatchedRules.map((r) => `\`${r}\``).join(', ')}`] : [])];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  const report = arg('report'); if (report) writeFileSync(report, JSON.stringify({ schemaVersion: 1, providerRef: pin, ...result }, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
