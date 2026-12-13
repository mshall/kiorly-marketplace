#!/usr/bin/env node
/**
 * Fitness gate: every OpenAPI path under /api/v1/admin/* or /api/v1/identity/*
 * (excluding PUBLIC prefixes) must classify via admin-route-classification.
 * Run: node apps/api/scripts/lint-admin-route-classification.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(here, '..');
const openapiPath = path.join(apiRoot, 'openapi/kiorex-api.v1.openapi.json');

// Compile-free: duplicate the PUBLIC / SHARED / workspace prefix rules in sync with
 // src/auth/admin-route-classification.ts + control-center-workspaces.ts (CI fails on drift via unit tests + this inventory).
const require = createRequire(import.meta.url);

async function loadTsClassifier() {
  // Prefer compiled dist if present; else dynamic import via ts-jest not available — inline mirror.
  return null;
}

const PUBLIC_PREFIXES = [
  'auth/', 'auth/me', 'health', 'ready', 'live', 'markets', 'search', 'providers/public',
  'bookings/holds', 'patient', 'patients', 'webhooks/', 'widget', 'public', 'growth/public', 'site',
  'identity/me', 'identity/claims', 'identity/contexts', 'identity/notices', 'identity/relationships',
  'identity/credentials', 'identity/account-disputes', 'identity/authorize',
];
const SHARED_PREFIXES = ['admin/flags', 'admin/gates', 'admin/feature-flags', 'admin/internal/me', 'admin/internal/dashboards', 'admin/internal/control-center/support-tickets', 'admin/internal/support/lookup'];

// Keep in sync with API_PREFIX in control-center-workspaces.ts (read source for prefixes).
const wsSrc = fs.readFileSync(path.join(apiRoot, 'src/auth/control-center-workspaces.ts'), 'utf8');
const prefixRe = /\['([^']+)',\s*'(global|marketplace|business)'\]/g;
const API_PREFIX = [];
let m;
while ((m = prefixRe.exec(wsSrc)) !== null) {
  if (wsSrc.slice(Math.max(0, m.index - 80), m.index).includes('OPS_PATH')) break;
  API_PREFIX.push([m[1], m[2]]);
}

function bareOf(p) {
  return p.replace(/^\/api\/v1\/?/, '').replace(/^\//, '');
}
function starts(bare, prefix) {
  const pref = prefix.replace(/\/$/, '');
  return bare === pref || bare.startsWith(`${pref}/`) || bare.startsWith(pref);
}
function classify(bare) {
  if (PUBLIC_PREFIXES.some((p) => starts(bare, p))) return 'PUBLIC';
  if (SHARED_PREFIXES.some((p) => starts(bare, p))) return 'SHARED';
  if (!(bare.startsWith('admin/') || bare.startsWith('identity/'))) return 'PUBLIC';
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
  if (best) return best.toUpperCase() === 'GLOBAL' ? 'GLOBAL' : best.toUpperCase() === 'MARKETPLACE' ? 'MARKETPLACE' : 'BUSINESS';
  return null;
}

const spec = JSON.parse(fs.readFileSync(openapiPath, 'utf8'));
const missing = [];
const counts = { GLOBAL: 0, MARKETPLACE: 0, BUSINESS: 0, SHARED: 0, PUBLIC: 0 };
for (const p of Object.keys(spec.paths || {})) {
  const bare = bareOf(p);
  if (!(bare.startsWith('admin/') || bare.startsWith('identity/'))) continue;
  const c = classify(bare);
  if (!c) missing.push(p);
  else if (counts[c] !== undefined) counts[c]++;
  else counts[c] = (counts[c] || 0) + 1;
}

if (missing.length) {
  console.error(`admin-route-classification: ${missing.length} unclassified administrative OpenAPI path(s):`);
  for (const p of missing.slice(0, 50)) console.error(`  ${p}`);
  if (missing.length > 50) console.error(`  … +${missing.length - 50} more`);
  process.exit(1);
}
console.log(`admin-route-classification OK (${JSON.stringify(counts)}; API_PREFIX entries=${API_PREFIX.length})`);
await loadTsClassifier();
