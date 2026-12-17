#!/usr/bin/env node
// Computes effective status per case from manifest + ledger + latest deployment. Writes Docs/recovery/evidence/status-summary.json.
import { arg, readJson, writeJson } from './lib/util.mjs';
import { summarize } from './lib/model.mjs';
const m = readJson(arg('manifest', 'Docs/recovery/acceptance-manifest.json'));
const l = readJson(arg('ledger', 'Docs/recovery/evidence/ledger.json'), { entries: [] });
const d = readJson(arg('deployment', 'Docs/recovery/evidence/deployment-latest.json'), null);
const all = [...m.cases, ...m.preservedRegressions, ...m.supplementaryStrategic.cases];
const s = summarize(all, l.entries, d);
const canonical = summarize(m.cases.filter((c) => c.tier === 'CANONICAL'), l.entries, d);
const out = { generatedFrom: { manifest: m.manifestVersion, ledgerEntries: l.entries.length, deployment: d?.id ?? null, deployedBuild: d?.buildId ?? null, releaseVerdict: d?.releaseCheck?.verdict ?? null },
  all: { total: s.total, pass: s.pass, byStatus: s.byStatus }, canonical: { total: canonical.total, pass: canonical.pass, byStatus: canonical.byStatus, bySuite: canonical.bySuite },
  supplementary: Object.fromEntries(['BRAND-AT', 'GUIDE-AT'].map((k) => { const x = s.rows.filter((r) => r.suite === k); return [k, { total: x.length, pass: x.filter((r) => r.pass).length, byStatus: x.reduce((a, r) => (a[r.status] = (a[r.status] ?? 0) + 1, a), {}) }]; })),
  strategic: { expected: m.supplementaryStrategic.expected, loaded: m.supplementaryStrategic.cases.length, sourceStatus: m.supplementaryStrategic.sourceStatus }, rows: s.rows };
writeJson(arg('out', 'Docs/recovery/evidence/status-summary.json'), out);
console.log(JSON.stringify({ ...out, rows: undefined }, null, 2));
