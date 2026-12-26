// REPORT-ONLY (W783, AH-C2 R2-a). Lists what the alias-aware finder (delegate-access.mjs) sees and the gating scanners do not:
//   node scripts/hidden-reach-report.mjs [--write]      stdout, or boundaries/hidden-reach-report.json with --write
// It feeds NO gate: lint-boundaries, phase-b-wave-check, data-split, the ownership registry and every baseline still use the direct-only scan and are unchanged.
// The report is a snapshot, not freshness-checked in CI. Switching the gates onto the finder is a separate, reviewed (risk 3) change.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_ROOT, DELEGATE_OPS, virtualFiles, loadJson, loadModels, violations } from './module-dependency-map.mjs';
import { delegateRefs } from './delegate-access.mjs';

const uniq = (a) => [...new Set(a)].sort();

/**
 * Pure. inputs: { files:[{rel,text}], models[], classification, ownership, manifestModels[], modelDb:{Model:'MARKETPLACE'|'PLATFORM'|'PROVIDER'|'ALL'}, baseline:Set|string[], config }
 * Returns the report. `direct` is what the gating scan sees, `hidden` only what the other forms add.
 */
export function buildReport({ files, models, classification, ownership, manifestModels = [], modelDb = {}, baseline = [], config = { rules: {} } }) {
  const delegateOf = new Map(models.map((m) => [m[0].toLowerCase() + m.slice(1), m]));
  const modules = {}; const direct = []; const hidden = [];
  for (const { rel, text } of files) {
    const parts = rel.split('/');
    if (parts.length === 1) continue;
    modules[parts[0]] ??= { files: 0, loc: 0 };
    const seenDirect = new Set(); const forms = new Map();
    for (const r of delegateRefs(text, delegateOf, DELEGATE_OPS)) {
      if (r.form === 'direct') seenDirect.add(r.model); else forms.set(r.model, uniq([...(forms.get(r.model) ?? []), r.form]));
    }
    for (const model of seenDirect) direct.push({ module: parts[0], file: rel, model });
    for (const [model, f] of forms) if (!seenDirect.has(model)) hidden.push({ module: parts[0], file: rel, model, forms: f });
  }
  const base = violations({ edges: [], access: direct, modules }, classification, ownership);
  const ext = violations({ edges: [], access: [...direct, ...hidden], modules }, classification, ownership);
  const known = new Set([...(base.list.map((v) => v.key)), ...baseline]);
  const hiddenViolations = ext.list.filter((v) => !known.has(v.key)).map((v) => ({ rule: v.rule, severity: config.rules?.[v.rule] ?? 'warn', key: v.key, message: v.msg }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const owned = (m) => modelDb[m] === 'MARKETPLACE' || modelDb[m] === 'ALL';
  const inManifest = new Set(manifestModels);
  const directReach = new Set(direct.filter((a) => base.zoneOf(a.module) !== 'PROVIDER').map((a) => a.model));
  const unclassifiedReached = uniq(hidden.filter((a) => base.zoneOf(a.module) !== 'PROVIDER').map((a) => a.model)
    .filter((m) => modelDb[m] && !owned(m) && !directReach.has(m) && !inManifest.has(m)));
  return {
    label: 'REPORT-ONLY (STATIC lower bound); no gate reads this file',
    generatedBy: 'apps/api/scripts/hidden-reach-report.mjs',
    counts: { directReaches: direct.length, hiddenReaches: hidden.length, hiddenViolations: hiddenViolations.length, hiddenViolationsError: hiddenViolations.filter((v) => v.severity === 'error').length, unclassifiedReachedModels: unclassifiedReached.length },
    hiddenViolations, unclassifiedReachedModels: unclassifiedReached,
    hiddenReaches: hidden.sort((a, b) => a.file.localeCompare(b.file) || a.model.localeCompare(b.model)),
  };
}

export function gather() {
  const text = (abs) => readFileSync(abs, 'utf8');
  const wave = loadJson('phase-b-waves.json');
  const dbMap = loadJson('table-database-map.json');
  return {
    files: virtualFiles().map(({ rel, abs }) => ({ rel, text: text(abs) })), models: loadModels(),
    classification: loadJson('classification.json'), ownership: loadJson('table-ownership.json'), config: loadJson('config.json') ?? { rules: {} },
    manifestModels: (wave?.models ?? []).map((r) => r.model), modelDb: Object.fromEntries(Object.entries(dbMap.models).map(([m, v]) => [m, v.db])),
    baseline: [...(loadJson('baseline.json')?.violations ?? []), ...(loadJson('baseline-inflight.json')?.violations ?? [])],
  };
}

if (process.argv[1] && process.argv[1].endsWith('hidden-reach-report.mjs')) {
  const out = JSON.stringify(buildReport(gather()), null, 1) + '\n';
  if (process.argv.includes('--write')) { writeFileSync(join(API_ROOT, 'boundaries', 'hidden-reach-report.json'), out); console.log('hidden-reach-report.json written'); }
  else process.stdout.write(out);
}
