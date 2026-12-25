#!/usr/bin/env node
// Writes the per-PR Phase C selection record (one JSON object) from the changed file list (stdin) and the `changes` step outputs.
//   printf '%s\n' <files> | node record-selection.mjs --outputs-file <GITHUB_OUTPUT of the step> --out <file>
// Env: PR, HEAD_SHA, BASE_REF, RUN_ID, REPO, CI_FORCE_FULL, CI_FORCE_FULL_CLASSES, PHASE_C_RATES (json, optional).
// Report-only: the caller runs it with continue-on-error; it must never change what CI runs.
import { readFileSync, writeFileSync } from 'node:fs';
import { SCHEMA, SELECTION_GROUPS, classifyFiles, sampleDecision, touchedDomains, DEFAULT_RATES } from './lib.mjs';

export function parseOutputs(text) {
  const o = {};
  for (const l of text.split('\n')) { const m = /^([a-z_]+)=(.*)$/.exec(l); if (m) o[m[1]] = m[2]; }
  const sk = /skip_suites<<(\S+)\n([\s\S]*?)\n\1/.exec(text);
  o.skip_suites = sk ? sk[2].split('\n').filter(Boolean) : [];
  return o;
}

export function buildSelection({ files, outputs, env, now = new Date().toISOString() }) {
  const selected = {};
  for (const k of Object.keys(SELECTION_GROUPS)) selected[k] = outputs[k] === 'true' ? true : outputs[k] === 'false' ? false : true; // unknown = treated as run (fail closed)
  const scope = outputs.scope ?? 'unknown';
  const { classes, primary } = classifyFiles(files, scope);
  const forced = env.CI_FORCE_FULL === 'true' || (env.CI_FORCE_FULL_CLASSES ?? '').split(',').map((s) => s.trim()).filter(Boolean).some((c) => classes.includes(c));
  let rates = DEFAULT_RATES; try { if (env.PHASE_C_RATES) rates = { ...DEFAULT_RATES, ...JSON.parse(env.PHASE_C_RATES) }; } catch { /* keep defaults */ }
  const pr = Number(env.PR);
  const sample = sampleDecision({ pr, classes, selected, rates, forced });
  return {
    v: 1, schema: SCHEMA, type: 'selection', ts: now, repo: env.REPO, pr, head_sha: env.HEAD_SHA, base_ref: env.BASE_REF, run_id: Number(env.RUN_ID),
    files_count: files.length, touched: touchedDomains(files), classes, primary_class: primary, scope,
    selected, skipped_groups: Object.entries(selected).filter(([, v]) => !v).map(([k]) => SELECTION_GROUPS[k]), selected_groups: Object.entries(selected).filter(([, v]) => v).map(([k]) => SELECTION_GROUPS[k]),
    skip_suites_count: outputs.skip_suites.length, forced_full: forced, narrowed: sample.narrowed, sampled: sample.sampled, sample_reason: sample.reason,
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const files = readFileSync(0, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  const outputs = parseOutputs(readFileSync(arg('--outputs-file'), 'utf8'));
  const rec = buildSelection({ files, outputs, env: process.env });
  writeFileSync(arg('--out'), JSON.stringify(rec) + '\n');
  console.error(`phase-c selection: pr=${rec.pr} classes=${rec.classes.join(',')} scope=${rec.scope} narrowed=${rec.narrowed} sampled=${rec.sampled} (${rec.sample_reason})`);
}
