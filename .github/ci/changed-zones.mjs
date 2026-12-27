#!/usr/bin/env node
// Zone-aware change selection for pull_request CI (service-separation programme, Docs/SERVICE_SEPARATION_DESIGN.md section 10).
//   printf '%s\n' <changed files> | node .github/ci/changed-zones.mjs [--github-output <file>] [--json]
// Decides which expensive jobs a PR needs. It only ever REMOVES work from pull_request runs; push to main and any doubt run everything.
// Never skipped by this script (not even a path in a zone): gitleaks, api (lint, typecheck, unit incl. naming/flag/MFA gate specs, contract, flag-OFF, OpenAPI),
// security + edge-case specs, workspaces lint/typecheck. Only these are filtered: api-integration suites, mobile, web-apps, playwright-hermetic, site-audit.
//
// two-service selection (W149, AH-V11 recommendation 2): on a pull_request the ten two-service shards run only where the provider contract or the paths they cover change:
//   apps/api/test-two-service/** (specs, provider.ref), apps/api/scripts/two-service-*, tools/two-service-shard-check/, any PROVIDER-zone module, any controller/module/dto (route and OpenAPI surface read by
//   the openapi-contract suite), any module that a two-service suite imports (transitively through importers), and everything global (workflows, prisma, openapi, route map, vendor, libs, lockfiles, unknown paths).
//   Docs, unit specs, boundary registries (read by scripts and unit specs only), mobile-only and web-only changes do not select it. Push to main, release and deploy paths never reach this script: they run everything.
//
// Integration selection (sound for the static import graph, a heuristic beyond it, hence "main runs everything"):
//   * partial selection only when EVERY changed file is a MARKETPLACE or PROVIDER module source/unit-spec file, an integration suite, or under apps/mobile/;
//   * affected modules = changed modules plus every module that imports them, transitively (module import graph of apps/api/src);
//   * repo scanners always run: a suite that reads the file system (readFileSync, readdirSync, existsSync, globSync) or whose name says route, openapi, inventory, naming, flag,
//     boundar or roles checks something repo-wide, so no module-level label can prove it unaffected;
//   * a suite is skipped only when its label (modules it imports from ../src plus the longest module name that prefixes its file name) is non-empty and
//     disjoint from the affected set, and the suite itself did not change. Suites with no label always run.
import { readFileSync, readdirSync, statSync, appendFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan, loadJson, makeZoneOf } from '../../apps/api/scripts/module-dependency-map.mjs';
import { classifyFiles, classifyFile } from './phase-c/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const apiDir = resolve(here, '..', '..', 'apps', 'api');

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

export function suiteLabels(moduleNames) {
  const byLen = [...moduleNames].sort((a, b) => b.length - a.length);
  const labels = {};
  for (const p of walk(join(apiDir, 'test')).filter((f) => f.endsWith('.int.spec.ts'))) {
    const rel = relative(apiDir, p).split(sep).join('/');
    const set = new Set();
    const text = readFileSync(p, 'utf8');
    for (const m of text.matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]*)['"]/g)) {
      const t = relative(join(apiDir, 'src'), resolve(dirname(p), m[1]));
      if (t.startsWith('..')) continue;
      const mod = t.split(sep)[0];
      if (moduleNames.has(mod)) set.add(mod);
    }
    const base = rel.split('/').pop().replace(/\.int\.spec\.ts$/, '');
    const pref = byLen.find((n) => base === n || base.startsWith(`${n}-`) || base.startsWith(`${n}.`));
    if (pref) set.add(pref);
    const scanner = /readdirSync|readFileSync|globSync|existsSync/.test(text) || /route|openapi|inventory|naming|flag|boundar|roles|well-known/.test(base);
    labels[rel] = scanner ? [] : [...set].sort(); // empty label = always runs
  }
  return labels;
}

// Modules that a two-service suite imports from ../src (static imports only; the suites mostly drive HTTP, which is why controller/module/dto changes and PROVIDER-zone modules select it separately).
export function twoServiceModules(moduleNames) {
  const dir = join(apiDir, 'test-two-service');
  const out = new Set();
  const byLen = [...moduleNames].sort((a, b) => b.length - a.length);
  for (const p of walk(dir).filter((f) => f.endsWith('.ts'))) {
    // a suite named after a module (marketplace-search.int.spec.ts, growth-referral...) exercises that module through HTTP even with no import
    const base = p.split(sep).pop().replace(/\.(int\.spec|contract\.cases|cases)?\.?ts$/, '').replace(/\.int\.spec$/, '');
    const pref = byLen.find((n) => base === n || base.startsWith(`${n}-`) || base.startsWith(`${n}.`));
    if (pref) out.add(pref);
    for (const m of readFileSync(p, 'utf8').matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]*)['"]/g)) {
      const t = relative(join(apiDir, 'src'), resolve(dirname(p), m[1]));
      if (t.startsWith('..')) continue;
      const mod = t.split(sep)[0];
      if (moduleNames.has(mod)) out.add(mod);
    }
  }
  return out;
}

// Test-helper impact (W149): which suites import a changed helper under apps/api/test/ (static relative imports, transitive through other helpers).
// Returns { global: true } when the helper reaches a jest setup/teardown file, a non-TypeScript fixture is involved, or the helper reaches no suite at all (unknown use => run everything).
const SETUP_FILES = new Set(['test/env-setup.ts', 'test/global-setup.ts', 'test/global-teardown.ts']);
export function helperImpact(changedHelpers) {
  const files = [...walk(join(apiDir, 'test')), ...walk(join(apiDir, 'test-two-service'))].filter((f) => f.endsWith('.ts'));
  const rel = (p) => relative(apiDir, p).split(sep).join('/');
  const known = new Set(files.map(rel));
  const importers = new Map();
  for (const p of files) {
    for (const m of readFileSync(p, 'utf8').matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]*)['"]/g)) {
      const base = rel(resolve(dirname(p), m[1]));
      const t = [base, `${base}.ts`, `${base}/index.ts`].find((c) => known.has(c));
      if (t) (importers.get(t) ?? importers.set(t, new Set()).get(t)).add(rel(p));
    }
  }
  const integration = new Set(); const two = new Set();
  const seen = new Set(changedHelpers);
  for (const q = [...changedHelpers]; q.length;) {
    const f = q.pop();
    if (SETUP_FILES.has(f)) return { global: true, why: `${f} is a jest setup file` };
    for (const i of importers.get(f) ?? []) { if (!seen.has(i)) { seen.add(i); q.push(i); } }
  }
  for (const f of seen) {
    if (changedHelpers.has(f) && !/\.int\.spec\.ts$/.test(f) && ![...importers.keys()].includes(f)) return { global: true, why: `${f} is imported by no suite (unknown use)` };
    if (/^test\/.+\.int\.spec\.ts$/.test(f)) integration.add(f);
    else if (/^test-two-service\/.+\.int\.spec\.ts$/.test(f)) two.add(f);
  }
  if (!integration.size && !two.size) return { global: true, why: 'the helper reaches no suite (unknown use)' };
  return { global: false, integration, two };
}

let scanCache;
export function decide(files) {
  const reasons = [];
  const all = { scope: 'full', integration: true, twoService: true, mobile: true, web: true, playwright: true, siteAudit: true, skipSuites: [], affectedModules: [], reasons };
  if (!files.length || files.length >= 3000) { reasons.push('no file list or 3000+ files: run everything'); return all; }
  // Rollback to conservative (Decision 12 Phase C, W495): CI_FORCE_FULL=true runs everything on every pull request; CI_FORCE_FULL_CLASSES=<class,class> restores the full suite for PRs touching those classes
  // (docs/CI_PHASE_C_RECORDER.md section 5). Both are repository variables read by the `changes` job, so flipping one needs no code change.
  if (process.env.CI_FORCE_FULL === 'true') { reasons.push('CI_FORCE_FULL=true: rollback switch, run everything'); return all; }
  const forceClasses = (process.env.CI_FORCE_FULL_CLASSES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (forceClasses.length) { const hit = classifyFiles(files, 'partial').classes.filter((c) => forceClasses.includes(c)); if (hit.length) { reasons.push(`CI_FORCE_FULL_CLASSES: ${hit.join(',')} restored to the full suite, run everything`); return all; } }
  // An ambiguous classification (a changed path that matches no known class) never narrows: run everything (V22.4 Phase C; the sampler already treats ambiguous as global).
  const ambiguousFiles = files.filter((f) => classifyFile(f).has('ambiguous'));
  if (ambiguousFiles.length) { reasons.push(`ambiguous classification (${ambiguousFiles.slice(0, 3).join(', ')}${ambiguousFiles.length > 3 ? ', ...' : ''}): run everything`); return all; }

  // Decided BEFORE the module scan on purpose: the `changes` job has no `npm ci`, and scan() needs the installed @kiorly/platform sources (it throws without them, which made every
  // pull_request fall back to scope=full since #457). Web-only needs no scan. (W68, founder directive 24 Dec 2026): every changed file is under apps/web/ or apps/ops/ (sources, i18n, static assets, scripts) and none is a package.json or lockfile.
  // No integration suite or two-service suite imports or reads these trees (checked: the only mentions in apps/api are comments and unit specs, which the always-on `api` job runs), so API integration
  // and the ten two-service shards cannot be affected. Anything else in the change set (api, prisma, contracts, vendor, provider.ref, workflows, libs, lockfiles, unknown paths) is not web-only => full path below.
  const isWebOnly = (f) => !f.includes('..') && /^apps\/(web|ops)\//.test(f) && !/(^|\/)package(-lock)?\.json$/.test(f);
  if (files.every(isWebOnly)) {
    return { ...all, scope: 'web-only', integration: false, twoService: false, mobile: false, web: true, playwright: true, siteAudit: true, reasons: [`web-only change (${files.length} files under apps/web, apps/ops): api-integration and two-service not selected`] };
  }
  // Everything below needs the module scan; if it throws (no install) the caller falls back to the full run, the safe side.
  const classification = loadJson('classification.json');
  const zoneOf = makeZoneOf(classification);
  const sc = (scanCache ??= scan());
  const moduleNames = new Set(Object.keys(sc.modules));


  // Path classes that cannot change what an api-integration suite or a provider-flow suite observes at run time (each checked against apps/api/jest.config.js: the integration project is test/**/*.int.spec.ts,
  // the two-service project is test-two-service/**/*.int.spec.ts; unit specs run in the always-on `api` job):
  const isUnitSpec = (f) => /^apps\/api\/src\/.+\.unit\.spec\.ts$/.test(f);
  const isRegistry = (f) => /^apps\/api\/boundaries\/(ownership-registry|data-split|data-split-access|table-ownership|table-database-map|baseline|baseline-inflight|config)\.json$/.test(f); // read by scripts and unit specs; service-route-map.json and classification.json are NOT here (runtime / harness)
  const isTwoOnly = (f) => /^apps\/api\/(test-two-service\/|scripts\/two-service-)/.test(f) || /^tools\/two-service-shard-check\//.test(f);
  const isDurations = (f) => f === '.github/ci/integration-durations.json'; // shard balance only: the shard plan job re-verifies the partition
  // Workflows other than ci.yml (deploy, release, cross-browser, drift, ...), Dependabot and the OpenAPI-compat allow-list are not part of this workflow's jobs; no integration or provider-flow suite reads .github (grep checked).
  const isOtherWorkflow = (f) => (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(f) && f !== '.github/workflows/ci.yml') || f === '.github/dependabot.yml' || f === '.github/ci/openapi-compat-accepted.json';
  const neutral = (f) => isOtherWorkflow(f) || isDoc(f) || /^(Docs|requests)\/.+\.md$/.test(f) || isUnitSpec(f) || isRegistry(f);
  let twoService = false;
  const twoReasons = [];
  const mobileOnly = files.every((f) => f.startsWith('apps/mobile/'));
  const mobile = files.some((f) => /^(apps\/mobile\/|\.github\/|tools\/|apps\/api\/openapi\/)/.test(f) && !isDurations(f) && !isOtherWorkflow(f) && !/^tools\/two-service-shard-check\//.test(f));
  const web = files.some((f) => !/^(apps\/api\/(src|test|test-two-service|prisma|scripts|boundaries)\/|apps\/mobile\/|Docs\/|requests\/|tools\/two-service-shard-check\/)/.test(f) && !/\.md$/.test(f) && !isDurations(f) && !isOtherWorkflow(f));

  // Docs-only: every changed file is a markdown document under Docs/ or requests/ or at the repo root. No src module reads Docs/ at run time (checked: only names of runbook files appear in
  // src), so a suite that does not itself read the file system cannot be affected. Scanner suites (empty label: they read files or are named route / naming / flag / roles ...) still run in full,
  // and api (unit incl. the doc-reading specs), security-edge, workspaces and gitleaks always run. Mobile, web, Playwright and site audit are not selected.
  const isDoc = (f) => /^(Docs|requests)\/.+\.md$/.test(f) || /^[^/]+\.md$/.test(f);
  if (files.every(isDoc)) {
    const labels = suiteLabels(moduleNames);
    const skipSuites = Object.entries(labels).filter(([, l]) => l.length).map(([f]) => f).sort();
    return { ...all, scope: 'docs-only', integration: true, twoService: false, mobile: false, web: false, playwright: false, siteAudit: false, skipSuites, reasons: [`docs-only change (${files.length} markdown files): ${skipSuites.length} of ${Object.keys(labels).length} suites skipped, scanner suites run`] };
  }
  const changedModules = new Set();
  const changedSuites = new Set();
  let globalApi = false;
  let durations = false;
  const changedHelpers = new Set();
  for (const f of files) {
    if (f.startsWith('apps/mobile/')) continue;
    if (neutral(f) || isWebOnly(f)) continue; // web and ops sources never reach an integration or provider-flow suite (see the web-only note above)
    if (isDurations(f)) { durations = true; continue; }
    if (isTwoOnly(f)) { twoService = true; twoReasons.push(`${f}: two-service path`); continue; }
    let m;
    if ((m = /^apps\/api\/src\/([^/]+)\/(.+)$/.exec(f))) {
      const z = zoneOf(m[1]);
      if (z === 'MARKETPLACE' || z === 'PROVIDER') {
        changedModules.add(m[1]);
        if (z === 'PROVIDER') { twoService = true; twoReasons.push(`${f}: PROVIDER zone module`); }
        if (/\.(controller|module|dto)\.ts$/.test(f) || /(^|\/)(dto|controllers)\//.test(m[2])) { twoService = true; twoReasons.push(`${f}: route / OpenAPI surface`); }
      } else { globalApi = true; reasons.push(`${f}: ${z} module, runs everything`); }
    } else if (/^apps\/api\/test\/.+\.int\.spec\.ts$/.test(f)) {
      changedSuites.add(f.replace(/^apps\/api\//, ''));
    } else if (/^apps\/api\/test\/.+\.ts$/.test(f) && !/(^|\/)fixtures\//.test(f)) {
      changedHelpers.add(f.replace(/^apps\/api\//, ''));
    } else { globalApi = true; reasons.push(`${f}: global path, runs everything`); }
  }
  if (changedHelpers.size) {
    const imp = helperImpact(changedHelpers);
    if (imp.global) { globalApi = true; reasons.push(`${[...changedHelpers][0]}: ${imp.why}, runs everything`); }
    else {
      for (const x of imp.integration) changedSuites.add(x);
      if (imp.two.size) { twoService = true; twoReasons.push(`test helper imported by ${imp.two.size} two-service suite(s)`); }
      reasons.push(`test helper(s) ${[...changedHelpers].join(', ')} reach ${imp.integration.size} integration and ${imp.two.size} two-service suite(s)`);
    }
  }
  if (mobileOnly) {
    return { ...all, scope: 'mobile-only', integration: false, twoService: false, mobile: true, web: false, playwright: false, siteAudit: false, reasons: ['all changed files under apps/mobile/'] };
  }
  if (globalApi) return { ...all, mobile, web, reasons: reasons.slice(0, 8) };

  // reverse transitive closure over the module import graph
  const importers = {};
  for (const e of sc.edges) (importers[e.to] ??= new Set()).add(e.from);
  const affected = new Set(changedModules);
  for (const q = [...changedModules]; q.length;) for (const i of importers[q.pop()] ?? []) if (!affected.has(i)) { affected.add(i); q.push(i); }

  const labels = suiteLabels(moduleNames);
  const skipSuites = durations ? [] : Object.entries(labels)
    .filter(([f, l]) => l.length && !changedSuites.has(f) && !l.some((x) => affected.has(x)))
    .map(([f]) => f).sort();
  const twoMods = twoServiceModules(moduleNames);
  const twoHit = [...affected].filter((x) => twoMods.has(x));
  if (twoHit.length) { twoService = true; twoReasons.push(`affected modules imported by two-service suites: ${twoHit.sort().join(', ')}`); }
  reasons.push(twoService ? `two-service selected: ${twoReasons.slice(0, 3).join('; ')}` : 'two-service not selected (no provider contract, two-service path or imported module changed)');
  const hit = (set) => [...set].some((x) => affected.has(x));
  reasons.push(`changed modules: ${[...changedModules].sort().join(', ') || '(none)'}; affected (with importers): ${affected.size}; skipped suites: ${skipSuites.length} of ${Object.keys(labels).length}`);
  return {
    scope: 'partial',
    integration: true,
    twoService,
    mobile,
    web,
    playwright: web || hit(new Set(['widget', 'public-site', 'booking'])),
    siteAudit: web || hit(new Set(['public-site', 'seo-settings', 'catalog', 'provider-site-seo', 'growth', 'content-i18n', 'reference-catalogue', 'market'])),
    skipSuites,
    affectedModules: [...affected].sort(),
    reasons,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = readFileSync(0, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  const r = decide(files);
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  const i = process.argv.indexOf('--github-output');
  if (i > 0) {
    const out = process.argv[i + 1];
    const kv = { scope: r.scope, integration: r.integration, mobile: r.mobile, web: r.web, playwright: r.playwright, site_audit: r.siteAudit, two_service: r.twoService };
    for (const [k, v] of Object.entries(kv)) appendFileSync(out, `${k}=${v}\n`);
    appendFileSync(out, `skip_suites<<__SKIP__\n${r.skipSuites.join('\n')}\n__SKIP__\n`);
  }
  console.error(`scope=${r.scope} integration=${r.integration} mobile=${r.mobile} web=${r.web} playwright=${r.playwright} siteAudit=${r.siteAudit} twoService=${r.twoService} skippedSuites=${r.skipSuites.length}`);
  for (const x of r.reasons) console.error(`  ${x}`);
}
