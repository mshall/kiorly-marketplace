#!/usr/bin/env node
/**
 * RECOVERY D feature-flag inventory generator (read-only, no network, no database).
 *
 *   node tools/flag-inventory/generate.mjs [--out Docs/recovery]
 *
 * Reads the code catalogue (apps/api/src/control-plane/flag-catalogue.ts, which already merges the @kiorly/contracts catalogue), the Control Center
 * enablement env flags, the committed environment template and the seed, and computes the EFFECTIVE value each flag has under each environment SCENARIO by running the
 * same rules the evaluator uses (ADR-024 launch lock, any-OFF-wins, dependencies). It does NOT read any environment's database, so a runtime OFF row or
 * recorded gate in a real environment is UNVERIFIED here: the report says so per column. It never records a gate and never writes a flag value.
 *
 * Needs Node >= 22.18 (native TypeScript type stripping) because it imports the catalogue source directly.
 */
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platformSrcDir } from '../../scripts/platform-src.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const outDir = (() => { const i = process.argv.indexOf('--out'); return join(root, i > 0 ? process.argv[i + 1] : 'Docs/recovery'); })();
const api = join(root, 'apps', 'api');

const cjs = (m) => m.default ?? m; // built CommonJS: named exports arrive under default
const { FLAG_CATALOGUE, FLAG_ALIASES, canonicalFlagKey } = cjs(await import('@kiorly/platform/control-plane/flag-catalogue')); // moved to @kiorly/platform (built JS)
const roles = cjs(await import('@kiorly/platform/auth/internal-roles'));

// ---- scenarios (what the code does with NO database overrides) -------------------------------------------------------------------------------------------------
// local-dev: the seed records labelled DEV gates (apps/api/prisma/seed.ts) when NODE_ENV != production and SEED_DEV_GATES != false.
const DEV_SEED_GATES = new Map([
  ['market.eg.live', null], // any gate row satisfies
  ['clinic.home_visits', ['GHV1', 'GHV2']], ['kiorly.home_visits', ['GHV1', 'GHV2']], ['kiorly.category.physiotherapy', ['GPR1']],
  ['kiorly.pharmacy_orders', null], ['kiorly.lab_bookings', null], ['kiorly.telemedicine', null],
]);
const SCENARIOS = {
  'code-default (no DB rows, no gate evidence)': () => false,
  'local-dev (seed DEV gates)': (key) => DEV_SEED_GATES.has(key),
};
const byKey = new Map(FLAG_CATALOGUE.map((f) => [f.key, f]));

function effective(key, gateOf, stack = []) {
  const f = byKey.get(canonicalFlagKey(key));
  if (!f) return { on: true, why: 'UNKNOWN_FLAG (evaluator default ON; the code catalogue does not know this key)' };
  if (stack.includes(f.key)) return { on: false, why: `DEPENDENCY_CYCLE ${[...stack, f.key].join(' > ')}` };
  if (f.launchLocked && !gateOf(f.key)) return { on: false, why: 'AWAITING_GATE' };
  for (const d of f.dependsOn ?? []) {
    const r = effective(d, gateOf, [...stack, f.key]);
    if (!r.on) return { on: false, why: `DEPENDENCY_OFF:${canonicalFlagKey(d)}${r.why.startsWith('AWAITING') ? ' (awaiting gate)' : ''}` };
  }
  return { on: true, why: 'ON' };
}

// ---- evidence of qualification: how many test files mention the key ------------------------------------------------------------------------------------------
function walk(dir, acc = []) {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === 'generated' || n.startsWith('.')) continue;
    const p = join(dir, n); const s = statSync(p);
    if (s.isDirectory()) walk(p, acc); else if (/\.spec\.ts$/.test(n)) acc.push(p);
  }
  return acc;
}
const specs = [...walk(join(api, 'test')), ...walk(join(api, 'src')), ...walk(platformSrcDir())].map((p) => ({ p: relative(root, p), t: readFileSync(p, 'utf8') }));
const legacyOf = (k) => Object.keys(FLAG_ALIASES).find((o) => FLAG_ALIASES[o] === k);
const testRefs = (key) => {
  const names = [key, legacyOf(key)].filter(Boolean);
  const hits = specs.filter((s) => names.some((n) => s.t.includes(`'${n}'`) || s.t.includes(`"${n}"`) || s.t.includes(`\`${n}\``)));
  return hits.map((h) => h.p);
};

function risk(f) {
  const tags = [];
  if (f.moneyPath) tags.push('MONEY');
  if (f.class === 'AI' || /(^|\.)ai_|_ai\b|ocr|scribe/.test(f.key)) tags.push('AI');
  if (/(telemedicine|erx|rx_|clinical|diagnostic|lab_orders|home_visits|surgical|continuity|nurse\.(assessments|wound_care|visit_verification|telehealth|procedure_checklists|replacement|payroll|private_duty|digital_forms|data_requests))/.test(f.key)) tags.push('CLINICAL');
  if (/(identity|merge|migration|consent)/.test(f.key)) tags.push('IDENTITY_DATA');
  if (/(comms|whatsapp|push|messag|otp)/.test(f.key)) tags.push('OUTBOUND_MESSAGING');
  if (f.class === 'INTEGRATION') tags.push('EXTERNAL_PROVIDER');
  if (f.launchLocked) tags.push('LAUNCH_LOCKED');
  const level = tags.some((t) => ['MONEY', 'AI', 'CLINICAL', 'IDENTITY_DATA'].includes(t)) ? 'HIGH' : tags.length ? 'MEDIUM' : 'LOW';
  return { level, tags };
}

function awsTestRecommendation(f, r, eff) {
  if (f.launchLocked) return 'FOUNDER_GATE_REQUIRED: needs a human-recorded gate (MFA step-up). Isolated qualification only; do not enable in AWS Test by default.';
  if (r.level === 'HIGH') return 'ISOLATED_QUALIFICATION_ONLY: sensitive (money / AI / clinical / identity). Qualify in the isolated stack with synthetic data first.';
  if (!eff.on) return `BLOCKED_BY_DEPENDENCY: ${eff.why}`;
  if (r.level === 'MEDIUM') return 'AWS_TEST_OK_WITH_MOCK_PROVIDERS: enable only while providers stay MOCK (INTEGRATION_MODES), synthetic recipients.';
  return 'AWS_TEST_SAFE: default ON already in code; no gate; low risk.';
}

const rows = FLAG_CATALOGUE.filter((f) => !f.key.includes('<')).map((f) => {
  const r = risk(f);
  const scen = {};
  for (const [name, gateOf] of Object.entries(SCENARIOS)) scen[name] = effective(f.key, gateOf);
  const cd = scen['code-default (no DB rows, no gate evidence)'];
  const refs = testRefs(f.key);
  const owner = roles.flagOwner(f.product);
  return {
    key: f.key,
    legacyAlias: legacyOf(f.key) ?? '',
    product: f.product,
    owner: `${owner} console (${owner === 'business' ? 'business_super_admin' : 'marketplace_super_admin'} / platform_owner)`,
    class: f.class,
    scopes: f.scopes.join('|'),
    market: f.scopes.includes('MARKET') ? 'per-market value (EG seeded live; other markets need market.<cc>.live)' : 'not per-market',
    dependsOn: (f.dependsOn ?? []).map(canonicalFlagKey).join('|'),
    codeDefault: f.launchLocked ? 'OFF until gate evidence (launch-locked)' : 'ON',
    effective_codeDefault: cd.on ? 'ON' : 'OFF',
    effective_codeDefault_reason: cd.why,
    effective_localDevSeed: scen['local-dev (seed DEV gates)'].on ? 'ON' : 'OFF',
    effective_localDevSeed_reason: scen['local-dev (seed DEV gates)'].why,
    effective_awsTest_pilot_prod: 'UNVERIFIED (needs GET admin/flags on that environment; DB OFF rows and recorded gates are not in git)',
    risk: r.level, riskTags: r.tags.join('|'),
    activationPrerequisite: [
      f.gateIds?.length ? `gates ${f.gateIds.join('+')}` : f.launchLocked ? 'one recorded gate' : '',
      f.gateHint ?? '', (f.dependsOn ?? []).length ? `dependencies ON: ${(f.dependsOn).map(canonicalFlagKey).join(', ')}` : '',
    ].filter(Boolean).join('; ') || 'none',
    requiredApproval: [
      'change needs SuperAdminOnly + fresh MFA step-up (PUT admin/flags/:key/values)',
      f.moneyPath ? 'money path: global/market OFF needs two-person approval (KXM-OP-10)' : '',
      f.launchLocked ? 'gate evidence recorded by a human (PUT admin/flags/:key/gate, step-up); never by code or migration' : '',
    ].filter(Boolean).join('; '),
    qualification: refs.length ? `TEST_REFERENCED (${refs.length} spec files)` : 'NO_TEST_REFERENCE',
    qualificationFiles: refs.slice(0, 5).join('|'),
    legacyCompatibility: legacyOf(f.key) ? `alias ${legacyOf(f.key)} accepted for one release; wire name stays legacy until FLAG_WIRE_KEY_NAMES=kiorly` : 'none (no legacy alias)',
    userVisibleWhenOff: f.whenOff,
    awsTestRecommendation: awsTestRecommendation(f, r, cd),
  };
});

// ---- environment-variable flags -------------------------------------------------------------------------------------------------------------------------------
const tpl = readFileSync(join(api, 'env/kx-test.env.template'), 'utf8');
const tplVal = Object.fromEntries([...tpl.matchAll(/^([A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1], m[2]]));
const srcFiles = (function walkSrc(d, acc = []) { for (const n of readdirSync(d)) { if (n === 'generated' || n === 'node_modules') continue; const p = join(d, n); const s = statSync(p); if (s.isDirectory()) walkSrc(p, acc); else if (/\.ts$/.test(n) && !/\.spec\.ts$/.test(n)) acc.push(p); } return acc; })(join(api, 'src')).concat((function walkSrc(d, acc = []) { for (const n of readdirSync(d)) { if (n === 'generated' || n === 'node_modules') continue; const p = join(d, n); const s = statSync(p); if (s.isDirectory()) walkSrc(p, acc); else if (/\.ts$/.test(n) && !/\.spec\.ts$/.test(n)) acc.push(p); } return acc; })(platformSrcDir()));
const envHits = new Map();
for (const p of srcFiles) {
  const t = readFileSync(p, 'utf8');
  for (const m of t.matchAll(/\b((?:CONTROL_CENTER|GROWTH|PROVIDERS|KX|PASSPORT)_[A-Z0-9_]*(?:ENABLED|ENFORCE|ENFORCED|MODE)|PAYMENT_ENABLED|SWAGGER_ENABLED|SANDBOX_PAYMENTS_ALLOWED|PSP_MODE|INTEGRATION_MODES[A-Z_]*)\b/g)) {
    const k = m[1]; const e = envHits.get(k) ?? new Set(); e.add(relative(root, p)); envHits.set(k, e);
  }
}
// code default of the Control Center emergency/enablement switches: unset => ON (envFlagOn); every other env flag: read the nearest default literal
const CC_DEFAULT_ON = new Set(['CONTROL_CENTER_ENABLED', 'CONTROL_CENTER_ADMIN_WRITES_ENABLED', 'CONTROL_CENTER_ELEVATION_ENABLED', 'CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED']);
const envRows = [...envHits.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, files]) => {
  let codeDefault = CC_DEFAULT_ON.has(k) ? 'ON (unset = ON)' : '';
  if (!codeDefault) {
    for (const f of files) {
      const lines = readFileSync(join(root, f), 'utf8').split('\n').filter((l) => l.includes(k) && !l.trim().startsWith('//') && !l.trim().startsWith('*'));
      const l = lines.find((x) => /(===|==)\s*['"](true|1|on)['"]|\.toLowerCase\(\)\s*===\s*['"]true/.test(x));
      const on = lines.find((x) => /!==?\s*['"](false|0|off)['"]|\?\?\s*['"](true|1)['"]/.test(x));
      const lit = lines.map((x) => x.match(new RegExp(`${k}\\s*(?:\\?\\?|\\|\\|)\\s*['"]([^'"]*)['"]`))).find(Boolean);
      if (lit) { codeDefault = `literal default '${lit[1]}' (${f})`; break; }
      if (on) { codeDefault = `ON unless explicitly false (${f})`; break; }
      if (l) { codeDefault = `OFF unless explicitly true (${f})`; break; }
    }
  }
  return { envVar: k, kxTestTemplate: tplVal[k] ?? '(not in template: code default applies)', codeDefault: codeDefault || 'see source (no simple literal default found)', files: [...files].slice(0, 4).join('|') };
});

// ---- catalogue findings (read-only; nothing here changes a flag) -------------------------------------------------------------------------------------------------
const known = new Set(FLAG_CATALOGUE.map((f) => f.key));
const findings = {
  lockedWithoutGateText: FLAG_CATALOGUE.filter((f) => f.launchLocked && !f.gateHint && !f.gateIds?.length).map((f) => f.key),
  moneyPathDefaultOn: FLAG_CATALOGUE.filter((f) => f.moneyPath && !f.launchLocked).map((f) => f.key),
  unknownDependencies: FLAG_CATALOGUE.flatMap((f) => (f.dependsOn ?? []).filter((d) => !known.has(canonicalFlagKey(d))).map((d) => `${f.key} -> ${d}`)),
  lockedClassWithoutLaunchLockedBit: FLAG_CATALOGUE.filter((f) => f.class === 'LAUNCH_LOCKED' && !f.launchLocked).map((f) => f.key),
  aiFlagsNotLocked: FLAG_CATALOGUE.filter((f) => f.class === 'AI' && !f.launchLocked).map((f) => f.key),
  businessProductsOwnedByMarketplace: [...new Set(FLAG_CATALOGUE.filter((f) => f.product === 'kiorly-migration-hub').map((f) => `${f.product} (owner: ${roles.flagOwner(f.product)})`))],
};
mkdirSync(outDir, { recursive: true });
const gen = { generatedBy: 'tools/flag-inventory/generate.mjs', sourceCatalogue: 'apps/api/src/control-plane/flag-catalogue.ts (merged with @kiorly/contracts FLAG_CATALOGUE)', counts: {}, findings, rows, envRows };
const cnt = (pred) => rows.filter(pred).length;
gen.counts = {
  catalogueFlags: rows.length, launchLocked: cnt((r) => r.codeDefault.startsWith('OFF')),
  effectiveOn_codeDefault: cnt((r) => r.effective_codeDefault === 'ON'), effectiveOff_codeDefault: cnt((r) => r.effective_codeDefault === 'OFF'),
  effectiveOn_localDevSeed: cnt((r) => r.effective_localDevSeed === 'ON'),
  riskHigh: cnt((r) => r.risk === 'HIGH'), riskMedium: cnt((r) => r.risk === 'MEDIUM'), riskLow: cnt((r) => r.risk === 'LOW'),
  noTestReference: cnt((r) => r.qualification === 'NO_TEST_REFERENCE'),
  awsTestSafe: cnt((r) => r.awsTestRecommendation.startsWith('AWS_TEST_SAFE')), awsTestWithMocks: cnt((r) => r.awsTestRecommendation.startsWith('AWS_TEST_OK_WITH_MOCK')),
  isolatedOnly: cnt((r) => r.awsTestRecommendation.startsWith('ISOLATED')), founderGate: cnt((r) => r.awsTestRecommendation.startsWith('FOUNDER_GATE')), blockedByDependency: cnt((r) => r.awsTestRecommendation.startsWith('BLOCKED')),
  envFlags: envRows.length,
};
writeFileSync(join(outDir, 'D_FLAG_INVENTORY.json'), JSON.stringify(gen, null, 1));
const cols = Object.keys(rows[0]);
const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
writeFileSync(join(outDir, 'D_FLAG_INVENTORY.csv'), [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n');
writeFileSync(join(outDir, 'D_ENV_FLAGS.csv'), ['envVar,kxTestTemplate,codeDefault,files', ...envRows.map((r) => [r.envVar, r.kxTestTemplate, r.codeDefault, r.files].map(esc).join(','))].join('\n') + '\n');
// ---- human summary ----------------------------------------------------------------------------------------------------------------------------------------------------
const group = (pred) => rows.filter(pred);
const list = (rs) => rs.map((r) => `\`${r.key}\``).join(', ') || '(none)';
const byProd = (rs) => Object.entries(rs.reduce((a, r) => ((a[r.product] ??= []).push(r), a), {})).sort(([a], [b]) => a.localeCompare(b)).map(([p, v]) => `- **${p}** (${v.length}): ${list(v)}`).join('\n');
const md = `# Recovery D: feature-flag inventory (computed, not the historical report)

Generated by \`node tools/flag-inventory/generate.mjs\` from the code catalogue (\`apps/api/src/control-plane/flag-catalogue.ts\`, merged with the \`@kiorly/contracts\` catalogue),
the evaluator rules (ADR-024 launch lock, any-OFF-wins, dependencies), the seed (\`apps/api/prisma/seed.ts\`) and the kx-test env template. Full per-flag data (canonical key, legacy alias, owner,
product, scopes, market, default, effective values per scenario, dependencies, risk, activation prerequisite, required approval, qualification evidence, legacy compatibility,
user-visible behavior when OFF, AWS Test recommendation): \`D_FLAG_INVENTORY.csv\` / \`.json\`. Environment-variable flags: \`D_ENV_FLAGS.csv\`.

## What "effective" means here, and what is UNVERIFIED
Flags in this platform default **ON** unless launch-locked; only OFF values are stored (\`FlagValue\`, scope GLOBAL/MARKET/ORG/COHORT) and launch-locked flags need human-recorded gate evidence
(\`FlagGateEvidence\`). The two effective columns are therefore **code-level scenarios with no database rows**:
- \`code-default\`: no OFF rows, no gate evidence (what a freshly migrated, NODE_ENV=production database does; kx-test runs NODE_ENV=production so the seed does not record dev gates).
- \`local-dev seed\`: the seed's labelled DEV gates are present (market.eg.live, home visits, physiotherapy category, pharmacy orders, lab bookings, telemedicine); never in production.
**The real effective value in kx-test / pilot / prod is UNVERIFIED**: it needs \`GET /api/v1/admin/flags\` on that environment (OFF rows and recorded gates live in its database, not in git).
The historical "163 ON / 112 KEEP_OFF" figure is not reproduced: the catalogue now has ${gen.counts.catalogueFlags} flags.

## Counts
${Object.entries(gen.counts).map(([k, v]) => `- ${k}: ${v}`).join('\n')}

## Catalogue findings
- Money-path flags that are default ON in code (effective ON wherever no OFF row exists; confirm the OFF rows per environment): ${findings.moneyPathDefaultOn.map((k) => `\`${k}\``).join(', ')}.
- Launch-locked flags without gate text: ${findings.lockedWithoutGateText.length}. Unknown dependencies: ${findings.unknownDependencies.length}. AI flags not launch-locked: ${findings.aiFlagsNotLocked.length}.
- Ownership question: ${findings.businessProductsOwnedByMarketplace.join('; ')}. Product \`kiorly-migration-hub\` is not in BUSINESS_FLAG_PRODUCTS, so only the Marketplace console / platform_owner can change it. Founder decision; not changed here.
- Flags blocked only by a launch-locked dependency (OFF until that dependency's gate is recorded): ${list(group((r) => r.awsTestRecommendation.startsWith('BLOCKED')))}.

## Launch-locked i18n flags (NOT bypassed, NOT flipped)
\`platform.i18n_fr\` and \`platform.i18n_es\` are LAUNCH_LOCKED, default OFF, effective OFF in both scenarios (reason AWAITING_GATE). Enabling needs a founder-recorded gate through the control plane
(\`PUT /admin/flags/:key/gate\`, SuperAdminOnly + fresh MFA step-up) and then a value. This workstream wrote no gate, no migration and no value; the regression test
\`recovery-authz/security-regression.int.spec.ts\` proves that a super admin's ON value does not open the lock without gate evidence.

## Recommendation (NOT applied): AWS Test scope
- **AWS_TEST_SAFE** (${gen.counts.awsTestSafe}): not launch-locked, no money / AI / clinical / identity-data tag. Already ON by default in code; nothing to enable, only to confirm no OFF row hides them.
${byProd(group((r) => r.awsTestRecommendation.startsWith('AWS_TEST_SAFE')))}
- **AWS_TEST_OK_WITH_MOCK_PROVIDERS** (${gen.counts.awsTestWithMocks}): external-provider or outbound flags; keep INTEGRATION_MODES mock and synthetic recipients.
${byProd(group((r) => r.awsTestRecommendation.startsWith('AWS_TEST_OK_WITH_MOCK')))}
- **ISOLATED_QUALIFICATION_ONLY** (${gen.counts.isolatedOnly}): money / AI / clinical / identity-data. Qualify only in the isolated stack with synthetic data.
${byProd(group((r) => r.awsTestRecommendation.startsWith('ISOLATED')))}
- **FOUNDER_GATE_REQUIRED** (${gen.counts.founderGate}): launch-locked. Never enabled by an agent; needs the named gate evidence recorded by a human with MFA step-up. See \`activationPrerequisite\` per flag.
- **BLOCKED_BY_DEPENDENCY** (${gen.counts.blockedByDependency}): see above.

## Qualification evidence
${gen.counts.noTestReference} of ${gen.counts.catalogueFlags} flags are not named by any spec file (\`qualification = NO_TEST_REFERENCE\` in the CSV). A mention is not a proof of behaviour; it only shows where to look.
`;
writeFileSync(join(outDir, 'D_FLAG_INVENTORY.md'), md);
console.log(JSON.stringify(gen.counts, null, 1));
