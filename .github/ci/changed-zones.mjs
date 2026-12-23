#!/usr/bin/env node
// Zone-aware change selection for pull_request CI (service-separation programme, Docs/SERVICE_SEPARATION_DESIGN.md section 10).
//   printf '%s\n' <changed files> | node .github/ci/changed-zones.mjs [--github-output <file>] [--json]
// Decides which expensive jobs a PR needs. It only ever REMOVES work from pull_request runs; push to main and any doubt run everything.
// Never skipped by this script (not even a path in a zone): gitleaks, api (lint, typecheck, unit incl. naming/flag/MFA gate specs, contract, flag-OFF, OpenAPI),
// security + edge-case specs, workspaces lint/typecheck. Only these are filtered: api-integration suites, mobile, web-apps, playwright-hermetic, site-audit.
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

export function decide(files) {
  const reasons = [];
  const all = { scope: 'full', integration: true, twoService: true, mobile: true, web: true, playwright: true, siteAudit: true, skipSuites: [], affectedModules: [], reasons };
  if (!files.length || files.length >= 3000) { reasons.push('no file list or 3000+ files: run everything'); return all; }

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
  const sc = scan();
  const moduleNames = new Set(Object.keys(sc.modules));


  const mobileOnly = files.every((f) => f.startsWith('apps/mobile/'));
  const mobile = files.some((f) => /^(apps\/mobile\/|\.github\/|tools\/|apps\/api\/openapi\/)/.test(f));
  const web = files.some((f) => !/^(apps\/api\/(src|test|prisma|scripts|boundaries)\/|apps\/mobile\/|Docs\/|requests\/)/.test(f) && !/\.md$/.test(f));

  // Docs-only: every changed file is a markdown document under Docs/ or requests/ or at the repo root. No src module reads Docs/ at run time (checked: only names of runbook files appear in
  // src), so a suite that does not itself read the file system cannot be affected. Scanner suites (empty label: they read files or are named route / naming / flag / roles ...) still run in full,
  // and api (unit incl. the doc-reading specs), security-edge, workspaces and gitleaks always run. Mobile, web, Playwright and site audit are not selected.
  const isDoc = (f) => /^(Docs|requests)\/.+\.md$/.test(f) || /^[^/]+\.md$/.test(f);
  if (files.every(isDoc)) {
    const labels = suiteLabels(moduleNames);
    const skipSuites = Object.entries(labels).filter(([, l]) => l.length).map(([f]) => f).sort();
    return { ...all, scope: 'docs-only', integration: true, mobile: false, web: false, playwright: false, siteAudit: false, skipSuites, reasons: [`docs-only change (${files.length} markdown files): ${skipSuites.length} of ${Object.keys(labels).length} suites skipped, scanner suites run`] };
  }
  const changedModules = new Set();
  const changedSuites = new Set();
  let globalApi = false;
  for (const f of files) {
    if (f.startsWith('apps/mobile/')) continue;
    let m;
    if ((m = /^apps\/api\/src\/([^/]+)\/(.+)$/.exec(f))) {
      const z = zoneOf(m[1]);
      if (z === 'MARKETPLACE' || z === 'PROVIDER') changedModules.add(m[1]);
      else { globalApi = true; reasons.push(`${f}: ${z} module, runs everything`); }
    } else if (/^apps\/api\/test\/.+\.int\.spec\.ts$/.test(f)) {
      changedSuites.add(f.replace(/^apps\/api\//, ''));
    } else { globalApi = true; reasons.push(`${f}: global path, runs everything`); }
  }
  if (mobileOnly) {
    return { ...all, scope: 'mobile-only', integration: false, mobile: true, web: false, playwright: false, siteAudit: false, reasons: ['all changed files under apps/mobile/'] };
  }
  if (globalApi) return { ...all, mobile, web, reasons: reasons.slice(0, 8) };

  // reverse transitive closure over the module import graph
  const importers = {};
  for (const e of sc.edges) (importers[e.to] ??= new Set()).add(e.from);
  const affected = new Set(changedModules);
  for (const q = [...changedModules]; q.length;) for (const i of importers[q.pop()] ?? []) if (!affected.has(i)) { affected.add(i); q.push(i); }

  const labels = suiteLabels(moduleNames);
  const skipSuites = Object.entries(labels)
    .filter(([f, l]) => l.length && !changedSuites.has(f) && !l.some((x) => affected.has(x)))
    .map(([f]) => f).sort();
  const hit = (set) => [...set].some((x) => affected.has(x));
  reasons.push(`changed modules: ${[...changedModules].sort().join(', ') || '(none)'}; affected (with importers): ${affected.size}; skipped suites: ${skipSuites.length} of ${Object.keys(labels).length}`);
  return {
    scope: 'partial',
    integration: true,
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
