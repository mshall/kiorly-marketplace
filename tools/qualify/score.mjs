#!/usr/bin/env node
// Independent scoring sheet + release gate evaluation. There is NO overall average: any unmet mandatory gate blocks the release verdict.
// Inputs: gates.json, manifest, ledger, deployment record, optional Docs/recovery/evidence/gate-evidence.json and dimension-scores.json
//   gate-evidence.json:     { "RG-22": { "status": "MET", "build": "<sha>", "ref": "link or file", "by": "who" } }   (build must equal deployed build)
//   dimension-scores.json:  { "security": { "score": 6, "ref": "..." } }   (0-10 assessor score, recorded as given, never averaged)
// Usage: node score.mjs [--write]   (writes scoring-sheet.json/.md and release-gates.md)
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { arg, readJson, writeJson } from './lib/util.mjs';
import { summarize, rank, STATUSES } from './lib/model.mjs';

const R = 'Docs/recovery';
const gates = readJson('tools/qualify/gates.json');
const m = readJson(arg('manifest', `${R}/acceptance-manifest.json`));
const ledger = readJson(`${R}/evidence/ledger.json`, { entries: [] });
const dep = readJson(`${R}/evidence/deployment-latest.json`, null);
const ge = readJson(`${R}/evidence/gate-evidence.json`, {});
const ds = readJson(`${R}/evidence/dimension-scores.json`, {});
const matrix = readJson(`${R}/feature-qualification-matrix.json`, null);
const all = [...m.cases, ...m.preservedRegressions, ...m.supplementaryStrategic.cases];
const sum = summarize(all, ledger.entries, dep); const row = (id) => sum.rows.find((r) => r.id === id);
const suitePass = (s) => { const x = sum.rows.filter((r) => r.suite === s); return { met: x.length > 0 && x.every((r) => r.pass), detail: `${x.filter((r) => r.pass).length}/${x.length} PASS` }; };

function defectsOpen() {
  const d = `${R}/defects`; if (!existsSync(d)) return 0; let n = 0;
  for (const f of readdirSync(d)) for (const l of readFileSync(`${d}/${f}`, 'utf8').split('\n')) if (/\|\s*(P0|P1)\s*\|\s*OPEN\s*\|/.test(l)) n++;
  return n;
}
const auto = {
  'deployment-match': () => ({ met: dep?.releaseCheck?.verdict === 'MATCH', detail: dep ? `${dep.releaseCheck.verdict}; deployed ${dep.buildId?.slice(0, 8)} vs release ${dep.releaseCheck.releaseSha?.slice(0, 8)}` : 'no deployment record' }),
  'deployment-recorded': () => ({ met: !!dep?.buildId, detail: dep ? `record ${dep.id}` : 'none' }),
  'tls-valid': () => { const t = [['admin', dep?.admin?.tls], ['canonical-api', dep?.api?.canonical?.tls]]; const bad = t.filter(([, x]) => !x || !x.authorized || x.daysLeft < 14).map(([n]) => n);
    return { met: bad.length === 0, detail: bad.length ? `not valid/absent: ${bad.join(', ')}` : 'all valid' }; },
  'manifest-integrity': () => { const c = m.cases.filter((x) => x.tier === 'CANONICAL'); const bad = c.filter((x) => createHash('sha256').update(x.definition).digest('hex') !== x.definitionHash);
    return { met: c.length === 150 && bad.length === 0, detail: `${c.length} canonical, ${bad.length} hash mismatches` }; },
  'ledger-integrity': () => { const bad = ledger.entries.filter((e) => e.result === 'PASS' && rank(e.status) >= rank('DEPLOYED_TEST') && !(e.testedBuild && e.deploymentId && e.evidenceDigest));
    return { met: bad.length === 0, detail: `${ledger.entries.length} entries, ${bad.length} unbound PASS` }; },
  strategic: () => { const s = m.supplementaryStrategic; const ok = s.cases.length === 43 && s.cases.every((c) => row(c.id)?.pass); return { met: ok, detail: `${s.cases.length}/43 loaded (${s.sourceStatus})` }; },
  regressions: () => { const x = m.preservedRegressions.map((r) => row(r.id)); return { met: x.length === 7 && x.every((r) => r.pass), detail: `${x.filter((r) => r.pass).length}/7 PASS (historic fixture evidence is not release evidence)` }; },
  'defects-clear': () => { const n = defectsOpen(); return { met: n === 0, detail: `${n} open P0/P1 lines in defects/*.md` }; },
  'matrix-coverage': () => ({ met: !!matrix && matrix.inventory.present && matrix.summary.notStarted === 0, detail: matrix ? (matrix.inventory.present ? `${matrix.summary.total} features, ${matrix.summary.notStarted} NOT_STARTED` : 'feature inventory not available') : 'matrix not generated' }),
  'no-blocked': () => { const b = sum.rows.filter((r) => r.status.startsWith('BLOCKED_')).length; return { met: b === 0, detail: `${b} blocked cases` }; },
  pilot: () => { const n = sum.rows.filter((r) => rank(r.status) >= rank('PILOT_VERIFIED')).length; return { met: n === all.length, detail: `${n}/${all.length} at PILOT_VERIFIED or above` }; },
};
function evalGate(g) {
  const [k, arg2] = g.check.split(':');
  if (k === 'manual') { const e = ge[g.id]; if (!e) return { met: false, detail: 'UNVERIFIED: no evidence recorded' };
    if (e.status !== 'MET') return { met: false, detail: `evidence status ${e.status}` };
    if (dep && e.build !== dep.buildId) return { met: false, detail: `stale: evidence for ${String(e.build).slice(0, 8)}, deployed ${dep.buildId?.slice(0, 8)}` };
    return { met: true, detail: `evidence ${e.ref}` }; }
  if (k === 'case') { const r = row(arg2); return { met: !!r?.pass, detail: r ? `${arg2}: ${r.status}` : `${arg2} missing` }; }
  if (k === 'cases') { const rs = arg2.split(',').map(row); return { met: rs.every((r) => r?.pass), detail: rs.map((r, i) => `${arg2.split(',')[i]}: ${r?.status}`).join('; ') }; }
  if (k === 'suite') return suitePass(arg2);
  return auto[k]();
}
const results = gates.gates.map((g) => ({ ...g, ...evalGate(g) }));
const dims = gates.dimensions.map((d) => {
  const gs = results.filter((g) => g.dimension === d); const failed = gs.filter((g) => g.mandatory && !g.met); const s = ds[d];
  return { dimension: d, assessorScore: s?.score ?? null, scoreRef: s?.ref ?? null, gates: gs.length, gatesMet: gs.length - failed.length, state: failed.length ? 'BLOCKED' : (gs.length ? 'GATES_MET' : 'NO_GATES'),
    effective: failed.length ? 'NOT QUALIFIED' : (s?.score ?? 'UNSCORED'), blockers: failed.map((g) => g.id) };
});
const unmet = results.filter((g) => !g.met);
const verdict = unmet.length ? 'NOT_QUALIFIED' : 'ALL_MANDATORY_GATES_MET';
const sheet = { generatedAt: new Date().toISOString(), verdict, rule: 'No overall score exists. A failed mandatory gate blocks the verdict regardless of any dimension score.', deployment: dep ? { id: dep.id, buildId: dep.buildId, release: dep.releaseCheck.releaseSha, releaseVerdict: dep.releaseCheck.verdict } : null,
  gates: { total: results.length, met: results.length - unmet.length, unmet: unmet.length }, cases: { total: sum.total, pass: sum.pass, byStatus: sum.byStatus }, dimensions: dims, gateResults: results.map(({ id, dimension, title, mandatory, check, met, detail }) => ({ id, dimension, title, mandatory, check, met, detail })) };
console.log(`verdict ${verdict}; gates met ${sheet.gates.met}/${sheet.gates.total}; cases PASS ${sum.pass}/${sum.total}`);
if (process.argv.includes('--write')) {
  writeJson(`${R}/scoring-sheet.json`, sheet);
  const mk = (s) => String(s).replace(/\|/g, '/');
  let md = `# Scoring sheet (generated)\n\nGenerated by \`tools/qualify/score.mjs\`. **Verdict: ${verdict}.** ${sheet.rule}\n\nDeployment: ${dep ? `build \`${dep.buildId.slice(0, 8)}\`, release \`${dep.releaseCheck.releaseSha.slice(0, 8)}\`, ${dep.releaseCheck.verdict}` : 'none'}. Gates met ${sheet.gates.met}/${sheet.gates.total}. Cases PASS ${sum.pass}/${sum.total}.\n\n## Dimensions (scored separately, never averaged)\n\n| Dimension | Assessor score | Gates met | State | Blocking gates |\n|---|---|---|---|---|\n`;
  for (const d of dims) md += `| ${d.dimension} | ${d.assessorScore ?? 'UNSCORED'} | ${d.gatesMet}/${d.gates} | ${d.state} | ${d.blockers.join(', ') || '-'} |\n`;
  writeFileSync(`${R}/scoring-sheet.md`, md);
  let rg = `# Release gates\n\nGenerated from \`tools/qualify/gates.json\` by \`score.mjs --write\`. Every gate is mandatory. A gate is MET only with evidence bound to the deployed build; absent evidence is UNVERIFIED and counts as not met. Averages never override a failed gate.\n\n> **Preserved 60 gates:** the previously preserved set of 60 release gates was **not found** in kiorly-marketplace, kiorly-workspace or sibling worktrees (searched 17 Dec 2026). The ${results.length} gates below are a Workstream G replacement set; merge with the originals when the source is located. Nothing was dropped on purpose.\n\n> **Evidence labels:** ${STATUSES.join(', ')}.\n\n**Current verdict: ${verdict}** (${sheet.gates.met}/${sheet.gates.total} met).\n\n| Gate | Dimension | Requirement | Check | Now | Detail |\n|---|---|---|---|---|---|\n`;
  for (const g of results) rg += `| ${g.id} | ${g.dimension} | ${mk(g.title)} | ${g.check} | ${g.met ? 'MET' : 'NOT MET'} | ${mk(g.detail)} |\n`;
  writeFileSync(`${R}/release-gates.md`, rg);
}
