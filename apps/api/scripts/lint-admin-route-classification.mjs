#!/usr/bin/env node
/**
 * Fitness gate + machine-readable inventory for Control Center admin routes.
 *
 * 1. Every OpenAPI path under /api/v1/admin/* or /api/v1/identity/* (excluding
 *    PUBLIC prefixes) must classify as GLOBAL | MARKETPLACE | BUSINESS | SHARED.
 * 2. Ops SPA OPS_PATH_WORKSPACE must match the API OPS_PATH_WORKSPACE table
 *    (frontend/backend nav authority drift → fail CI).
 * 3. Writes Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json from the committed
 *    OpenAPI document (authoritative routing registry for CI lint; live Nest
 *    metadata is covered by test/admin-route-classification.int.spec.ts).
 * 4. SEC-02: runs sec02-enrich-inventory.ts to attach `operations[]` (admin op
 *    inventory + domain coverage fitness; deny rather than silently drop).
 *
 * Run: node apps/api/scripts/lint-admin-route-classification.mjs
 * Wired into: apps/api `npm run lint`
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { platformSrcDir } from '../../../scripts/platform-src.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(here, '..');
const repoRoot = path.resolve(apiRoot, '../..');
const openapiPath = path.join(apiRoot, 'openapi/kiorly-api.v1.openapi.json');
const inventoryOut = path.join(repoRoot, 'Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json');
// src/auth moved to @kiorly/platform (ships its sources): read it from there when the repository no longer holds it
const apiWsLocal = path.join(apiRoot, 'src/auth/control-center-workspaces.ts');
const apiWsSrc = fs.existsSync(apiWsLocal) ? apiWsLocal : path.join(platformSrcDir(), 'auth/control-center-workspaces.ts');
const opsWsSrc = path.join(repoRoot, 'apps/ops/src/lib/workspaces.ts');

const PUBLIC_PREFIXES = [
  'auth/', 'auth/me', 'health', 'ready', 'live', 'markets', 'search', 'providers/public',
  'bookings/holds', 'patient', 'patients', 'webhooks/', 'widget', 'public', 'growth/public', 'site',
  'identity/me', 'identity/claims', 'identity/contexts', 'identity/notices', 'identity/relationships',
  'identity/credentials', 'identity/account-disputes', 'identity/authorize',
];
// Keep in sync with SHARED_PREFIXES in src/auth/admin-route-classification.ts
const SHARED_PREFIXES = [
  ['admin/actors/resolve', 'read-only display names for audit actors; ops-only, internal staff display name only'],
  ['admin/approvals', 'internal approval tickets for launch gates; flagOwner console ownership per flag, super admin + MFA step-up to create or revoke'],
  ['admin/organisations/options', 'read-only organisation picker for flag scope selects; ops-only, no contacts or registration numbers'],
  ['admin/internal/help', 'Help Center: read, feedback, governance; visibility computed from effective seats per request (src/help)'],
  ['admin/flags', 'flagOwner console (marketplace vs business product families)'],
  ['admin/gates', 'flagOwner / launch-gate console'],
  ['admin/feature-flags', 'flagOwner console'],
  ['admin/content-translations', 'fr/es translation review workflow (maker-checker); no PHI, text only'],
  ['admin/internal/me', 'shell bootstrap for every Control Center seat'],
  ['admin/internal/dashboards', 'shell dashboard catalogue; filtered by role allow-lists'],
  ['admin/internal/control-center/support-tickets', 'support tickets: SHARED shell; productScope+market ABAC on each row'],
  ['admin/support', 'guest support queue + support policy; OpsOnly; no PHI clinical history'],
  ['admin/internal/support/lookup', 'masked support lookup; product family via roles/allow-list; no PHI'],
  ['admin/commissions/policy', 'finance governance read (COM-3 policy); writes break-glass maker-checker + FinanceScopeGuard'],
  ['admin/commissions/rates', 'finance governance read (COM-2 rates); writes break-glass maker-checker + FinanceScopeGuard'],
  ['admin/commissions/capabilities', "caller's own commission capability flags; @Roles / allow-lists decide"],
  ['admin/internal/control-center/audit-events', 'Audit Center search; scoped by product/country; allow-list redaction'],
  ['admin/internal/control-center/admin-search', 'permission-aware admin search; categories gated by role; ticketScope ABAC; no PHI'],
  ['admin/internal/control-center/reporting', 'Unified Reporting Center + Secure Export; domain ABAC; flag OFF by default; no warehouse'],
  ['admin/internal/control-center/calendar', 'R11-21 Unified Business Calendar; live aggregation; assignment-preserving ABAC; flag OFF by default; no second calendar SoR'],
  ['admin/internal/control-center/enterprise-ops', 'WS4 enterprise operations (CLOSE-028..036); per-domain env flags + service ABAC; governed-action maker-checker'],  ['admin/internal/control-center/cms', 'Enterprise CMS content hub; SHARED shell; marketplace/business/shared surface ABAC; flag OFF by default; not a second CMS'],
  ['admin/internal/control-center/exceptions', 'Executive exception feed; SHARED shell so marketplace/business leadership seats reach their own feed; per-feed role, queue visibility (canSeeQueue incl. workspace) and market seats are enforced in the service; read-only; flag control_center.exception_feed_v1 OFF by default'],
];

function parsePrefixTable(src, exportName) {
  // API_PREFIX is file-private (`const`); OPS_PATH_WORKSPACE is exported.
  const markers = [`export const ${exportName}`, `const ${exportName}`];
  let start = -1;
  for (const marker of markers) {
    start = src.indexOf(marker);
    if (start >= 0) break;
  }
  if (start < 0) throw new Error(`missing ${exportName} in source`);
  const slice = src.slice(start);
  const end = slice.indexOf('];');
  if (end < 0) throw new Error(`unclosed ${exportName}`);
  const block = slice.slice(0, end);
  // API uses single quotes; ops SPA uses double quotes.
  const re = /\[(['"])([^'"\]]+)\1,\s*(['"])(global|marketplace|business)\3\]/g;
  const rows = [];
  let m;
  while ((m = re.exec(block)) !== null) rows.push([m[2], m[4]]);
  return rows;
}

const wsSrc = fs.readFileSync(apiWsSrc, 'utf8');
const API_PREFIX = parsePrefixTable(wsSrc, 'API_PREFIX');
const API_OPS = parsePrefixTable(wsSrc, 'OPS_PATH_WORKSPACE');
const opsSrc = fs.readFileSync(opsWsSrc, 'utf8');
const OPS_OPS = parsePrefixTable(opsSrc, 'OPS_PATH_WORKSPACE');

function bareOf(p) {
  return p.replace(/^\/api\/v1\/?/, '').replace(/^\//, '');
}
function starts(bare, prefix) {
  const pref = prefix.replace(/\/$/, '');
  return bare === pref || bare.startsWith(`${pref}/`) || bare.startsWith(pref);
}
function classify(bare) {
  if (PUBLIC_PREFIXES.some((p) => starts(bare, p))) {
    return { class: 'PUBLIC', policy: 'non-admin surface' };
  }
  for (const [prefix, policy] of SHARED_PREFIXES) {
    if (starts(bare, prefix)) return { class: 'SHARED', policy };
  }
  if (!(bare.startsWith('admin/') || bare.startsWith('identity/'))) {
    return { class: 'PUBLIC', policy: 'non-admin surface' };
  }
  let best;
  let bestLen = -1;
  for (const [prefix, ws] of API_PREFIX) {
    const pref = prefix.replace(/\/$/, '');
    if (bare === pref || bare.startsWith(`${pref}/`) || (prefix.endsWith('/') && bare.startsWith(pref))) {
      if (pref.length > bestLen) {
        best = ws;
        bestLen = pref.length;
      }
    }
  }
  if (!best) return null;
  const cls = best === 'global' ? 'GLOBAL' : best === 'marketplace' ? 'MARKETPLACE' : 'BUSINESS';
  return { class: cls, workspace: best };
}

function sensitivityOf(bare, cls) {
  if (/payment|refund|settlement|reconcil|ledger|invoice|commission|finance|pay-/i.test(bare)) return 'FINANCIAL';
  if (/patient|clinical|encounter|prescription|radiolog|lab-result|phi/i.test(bare)) return 'CLINICAL';
  if (/identity|workforce|staff|holder|seat|mfa|jit|break/i.test(bare)) return 'IDENTITY';
  if (cls === 'SHARED') return 'CONFIG';
  return 'OPERATIONAL';
}

function auditOf(method, bare, cls) {
  const mutating = method !== 'get' && method !== 'head' && method !== 'options';
  if (!mutating) return { required: cls !== 'PUBLIC', level: 'read' };
  if (sensitivityOf(bare, cls) === 'FINANCIAL') return { required: true, level: 'financial_mutation' };
  return { required: true, level: 'mutation' };
}

// --- SPA / API OPS path drift ---
function keyRows(rows) {
  return rows.map(([p, w]) => `${p}|${w}`).sort();
}
const apiKeys = keyRows(API_OPS);
const opsKeys = keyRows(OPS_OPS);
const onlyApi = apiKeys.filter((k) => !opsKeys.includes(k));
const onlyOps = opsKeys.filter((k) => !apiKeys.includes(k));
if (onlyApi.length || onlyOps.length) {
  console.error('OPS_PATH_WORKSPACE drift between API and ops SPA:');
  for (const k of onlyApi) console.error(`  API-only: ${k}`);
  for (const k of onlyOps) console.error(`  ops-only: ${k}`);
  process.exit(1);
}

// --- OpenAPI classification + inventory ---
const spec = JSON.parse(fs.readFileSync(openapiPath, 'utf8'));
const missing = [];
const counts = { GLOBAL: 0, MARKETPLACE: 0, BUSINESS: 0, SHARED: 0, PUBLIC: 0 };
/** @type {Array<Record<string, unknown>>} */
const inventory = [];
for (const [p, item] of Object.entries(spec.paths || {})) {
  const bare = bareOf(p);
  if (!(bare.startsWith('admin/') || bare.startsWith('identity/'))) continue;
  const c = classify(bare);
  if (!c) {
    missing.push(p);
    continue;
  }
  if (counts[c.class] !== undefined) counts[c.class]++;
  else counts[c.class] = (counts[c.class] || 0) + 1;

  for (const method of Object.keys(item || {})) {
    if (!['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(method)) continue;
    const op = item[method] || {};
    const cls = c.class;
    inventory.push({
      method: method.toUpperCase(),
      route: bare,
      openapiPath: p,
      operationId: op.operationId || null,
      tags: op.tags || [],
      summary: op.summary || null,
      controllerHint: (op.tags && op.tags[0]) || null,
      class: cls,
      workspace: c.workspace || null,
      policy: c.policy || null,
      productScope: cls === 'MARKETPLACE' ? 'marketplace' : cls === 'BUSINESS' ? 'business' : cls === 'GLOBAL' ? 'global' : cls === 'SHARED' ? 'shared' : 'public',
      dataSensitivity: sensitivityOf(bare, cls),
      audit: auditOf(method, bare, cls),
      mfaStepUpHint: /payment|refund|settle|flag|gate|jit|role|holder|seat|export/i.test(bare) ? 'review' : null,
      approvalHint: /propose|decide|approve|publish|settle|refund|jit/i.test(bare) ? 'review' : null,
      source: 'openapi',
    });
  }
}

if (missing.length) {
  console.error(`admin-route-classification: ${missing.length} unclassified administrative OpenAPI path(s):`);
  for (const p of missing.slice(0, 50)) console.error(`  ${p}`);
  if (missing.length > 50) console.error(`  … +${missing.length - 50} more`);
  process.exit(1);
}

inventory.sort((a, b) => String(a.route).localeCompare(String(b.route)) || String(a.method).localeCompare(String(b.method)));

const doc = {
  schemaVersion: 2,
  // Deterministic: regenerated by lint; do not stamp wall-clock time (CI cleanliness).
  evidence: 'BUILT',
  notes: [
    'Generated from committed OpenAPI (apps/api/openapi/kiorly-api.v1.openapi.json) + control-center-workspaces / admin-route-classification rules.',
    'Live Nest controller metadata is enforced separately by apps/api/test/admin-route-classification.int.spec.ts.',
    'Field values for MFA/approval are hints for operators — runtime enforcement lives in jwt-auth.guard + domain maker-checker.',
    'SEC-01 / SEC-02: ScopeDimension catalog = query[product,country,organization,tenant,vertical,legalEntity,facility,branch,resourceType,resourceId] + obligation[dataClassification,sessionAssurance,approvalRequired] + meta[effectivity]. Source: apps/api/src/common/abac-dimensions.ts. Route dataSensitivity / mfaStepUpHint / approvalHint align with obligation plane; full per-route dimension binding is a follow-up — do not invent a second generated inventory here.',
    'SEC-02 enrichment runs next (operations[] + domain coverage).',
  ],
  // SEC-01 catalog mirror (SEC-02 inventory touch). Keep in sync with apps/api/src/common/abac-dimensions.ts.
  scopeDimensions: {
    query: ['product', 'country', 'organization', 'tenant', 'vertical', 'legalEntity', 'facility', 'branch', 'resourceType', 'resourceId'],
    obligation: ['dataClassification', 'sessionAssurance', 'approvalRequired'],
    meta: ['effectivity'],
    source: 'apps/api/src/common/abac-dimensions.ts',
  },
  counts,
  apiPrefixEntries: API_PREFIX.length,
  opsPathEntries: API_OPS.length,
  routes: inventory,
};

fs.mkdirSync(path.dirname(inventoryOut), { recursive: true });
fs.writeFileSync(inventoryOut, `${JSON.stringify(doc, null, 2)}\n`);

const tsNodeRegister = path.join(apiRoot, 'node_modules/ts-node/register/transpile-only.js');
const tsNodeRegisterAlt = path.join(repoRoot, 'node_modules/ts-node/register/transpile-only.js');
const registerPath = fs.existsSync(tsNodeRegister) ? tsNodeRegister : tsNodeRegisterAlt;
const enrich = spawnSync(
  process.execPath,
  ['--require', registerPath, path.join(here, 'sec02-enrich-inventory.ts')],
  { cwd: apiRoot, encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: '1' } },
);
if (enrich.status !== 0) {
  console.error(enrich.stdout || '');
  console.error(enrich.stderr || '');
  console.error('SEC-02 enrich-admin-operation-inventory failed');
  process.exit(enrich.status || 1);
}
if (enrich.stdout) process.stdout.write(enrich.stdout);
if (enrich.stderr) process.stderr.write(enrich.stderr);

console.log(
  `admin-route-classification OK (${JSON.stringify(counts)}; API_PREFIX=${API_PREFIX.length}; OPS_PATH=${API_OPS.length}; inventory=${inventory.length} → ${path.relative(repoRoot, inventoryOut)})`,
);
