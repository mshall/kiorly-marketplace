#!/usr/bin/env node
// Duration-balanced sharding for the api-integration CI job (replaces jest's file-count `--shard`).
// Every suite is still run exactly once: the plan is a partition of the full file list, and `--verify` proves it.
//   node .github/ci/shard-integration.mjs <shard> <count>      print the test paths of one shard (relative to apps/api)
//   node .github/ci/shard-integration.mjs --verify <count>     assert the <count> shards are disjoint and their union is every suite
//   node .github/ci/shard-integration.mjs --from-log <log>...  print fresh durations JSON (mean over the logs) from CI shard logs (to refresh integration-durations.json)
// Options: --procs N --proc K (print only process K of N inside the shard; default whole shard), --exclude <file> (suites owned by another job, one path per line).
// Suites missing from integration-durations.json (new files) get the median duration, so the plan stays valid with no refresh.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const apiDir = join(here, "..", "..", "apps", "api");

function listSuites() {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      if (e === "node_modules") continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (e.endsWith(".int.spec.ts")) out.push(relative(apiDir, p).split(sep).join("/")); // jest testMatch: <rootDir>/test/**/*.int.spec.ts
    }
  };
  walk(join(apiDir, "test"));
  return out.sort();
}

// plan(count, procs, exclude): the suites (minus `exclude`) are dealt longest-first into count*procs equal-duration BINS. Bin b runs on shard (b % count)+1 as process floor(b / count)+1,
// so every jest process of every runner gets the same load (the old plan balanced shards only, and dealt each shard's list alternately to its two processes).
function plan(count, procs = 1, exclude = new Set()) {
  const suites = listSuites().filter((f) => !exclude.has(f));
  const known = JSON.parse(readFileSync(join(here, "integration-durations.json"), "utf8")).seconds;
  const vals = Object.values(known).sort((a, b) => a - b);
  const median = vals.length ? vals[Math.floor(vals.length / 2)] : 40;
  const weighted = suites.map((f) => ({ f, s: known[f] ?? median })).sort((a, b) => b.s - a.s || (a.f < b.f ? -1 : 1));
  const bins = Array.from({ length: count * procs }, () => ({ s: 0, files: [] }));
  for (const w of weighted) { // longest-processing-time-first; ties resolved by index so every runner computes the same plan
    let t = bins[0];
    for (const c of bins) if (c.s < t.s) t = c;
    t.files.push(w.f);
    t.s += w.s;
  }
  const shards = Array.from({ length: count }, (_, i) => ({ s: 0, files: [], procs: [] }));
  bins.forEach((b, i) => { const sh = shards[i % count]; sh.s += b.s; sh.files.push(...b.files); sh.procs.push(b); });
  return { suites, shards, bins };
}

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); if (i < 0) return dflt; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const procs = Number(opt("--procs", "1"));
const proc = Number(opt("--proc", "0"));
const excludeFile = opt("--exclude", "");
const exclude = new Set(excludeFile ? readFileSync(excludeFile, "utf8").split("\n").map((x) => x.trim()).filter(Boolean) : []);
const [a, b] = argv;
if (a === "--verify") {
  const count = Number(b);
  const { suites, shards } = plan(count, procs, exclude);
  const all = shards.flatMap((s) => s.files);
  const dup = all.filter((f, i) => all.indexOf(f) !== i);
  const missing = suites.filter((f) => !all.includes(f));
  if (dup.length || missing.length || all.length !== suites.length || shards.some((s) => !s.files.length)) {
    console.error(`shard plan invalid: duplicates=${dup} missing=${missing}`);
    process.exit(1);
  }
  console.log(`shard plan ok: ${suites.length} suites (${exclude.size} excluded) over ${count} shards x ${procs} processes, planned seconds per shard ${shards.map((s) => Math.round(s.s)).join("/")}, per process ${shards.flatMap((s) => s.procs.map((p) => Math.round(p.s))).join("/")}`);
} else if (a === "--from-log") {
  // durations from CI shard logs: the mean over every log that has the suite; suites no log mentions keep their previous value
  const prev = JSON.parse(readFileSync(join(here, "integration-durations.json"), "utf8")).seconds;
  const sum = {}, n = {};
  for (const p of argv.slice(1)) {
    for (const m of readFileSync(p, "utf8").matchAll(/(?:PASS|FAIL) integration (\S+\.int\.spec\.ts) \(([\d.]+) s\)/g)) { sum[m[1]] = (sum[m[1]] ?? 0) + Number(m[2]); n[m[1]] = (n[m[1]] ?? 0) + 1; }
  }
  const seconds = {};
  for (const f of listSuites()) seconds[f] = f in sum ? Math.round((sum[f] / n[f]) * 10) / 10 : prev[f] ?? undefined;
  for (const k of Object.keys(seconds)) if (seconds[k] === undefined) delete seconds[k];
  console.log(JSON.stringify({ note: "seconds per suite (mean over CI shard logs, measured with two jest processes per runner); refresh with --from-log <log>... Missing suites default to the median.", seconds }, null, 1));
} else {
  const shard = Number(a), count = Number(b);
  if (!(shard >= 1 && shard <= count)) { console.error("usage: shard-integration.mjs <shard 1..count> <count> [--procs N --proc K] [--exclude file]"); process.exit(2); }
  const sh = plan(count, procs, exclude).shards[shard - 1];
  console.log((proc ? sh.procs[proc - 1].files : sh.files).join("\n"));
}
