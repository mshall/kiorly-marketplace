#!/usr/bin/env node
// Static size baseline and budget check for the patient app. Usage (from apps/mobile):
//   node perf/measure.mjs [--platform android|ios|both] [--no-export <dir-android> <dir-ios>] [--json]
// Runs `expo export` (test variant, output outside the repo), measures the Hermes bytecode bundle and asset bytes, compares with perf/budget.json.
// Exit 1 when a budget is exceeded. It does NOT measure start time, memory or network: those need a device (see budget.json deviceMetrics).
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = new URL(".", import.meta.url).pathname;
const root = join(here, "..");
const budget = JSON.parse(readFileSync(join(here, "budget.json"), "utf8"));
const args = process.argv.slice(2);
const pi = args.indexOf("--platform");
const platforms = pi >= 0 && args[pi + 1] !== "both" ? [args[pi + 1]] : ["android", "ios"];
const json = args.includes("--json");

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) { const p = join(dir, n); const s = statSync(p); if (s.isDirectory()) walk(p, out); else out.push({ p, size: s.size }); }
  return out;
}

function measure(platform) {
  const out = mkdtempSync(join(tmpdir(), `kx-perf-${platform}-`));
  const r = spawnSync("node", ["scripts/with-env.mjs", "test", "--", "npx", "expo", "export", "--platform", platform, "--output-dir", out], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`expo export ${platform} failed:\n${r.stderr || r.stdout}`);
  const modules = Number(/\((\d+) modules\)/.exec(`${r.stdout}\n${r.stderr}`)?.[1] ?? NaN);
  const files = walk(out);
  const hbc = files.filter((f) => f.p.endsWith(".hbc"));
  const assets = files.filter((f) => f.p.includes(`${join(out, "assets")}/`));
  return { hermesBytes: hbc.reduce((a, f) => a + f.size, 0), assetBytes: assets.reduce((a, f) => a + f.size, 0), assetFiles: assets.length, modules: Number.isNaN(modules) ? null : modules };
}

const pct = (now, base) => (base ? ((now - base) / base) * 100 : 0);
let failed = false;
const report = {};
for (const p of platforms) {
  const m = measure(p);
  const b = budget.baseline[p];
  const checks = [
    ["hermesBytes", budget.budget.hermesBytesGrowthPct],
    ["assetBytes", budget.budget.assetBytesGrowthPct],
    ["modules", budget.budget.modulesGrowthPct],
  ].map(([k, limit]) => {
    const growth = m[k] == null || b[k] == null ? null : pct(m[k], b[k]);
    const ok = growth === null || growth <= limit;
    if (!ok) failed = true;
    return { metric: k, now: m[k], baseline: b[k], growthPct: growth === null ? null : Number(growth.toFixed(2)), limitPct: limit, ok };
  });
  report[p] = { measured: m, checks };
}
if (json) console.log(JSON.stringify(report, null, 2));
else for (const [p, r] of Object.entries(report)) { console.log(`== ${p}`); for (const c of r.checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.metric}: ${c.now} (baseline ${c.baseline}, ${c.growthPct ?? "n/a"}% / limit ${c.limitPct}%)`); }
process.exit(failed ? 1 : 0);
