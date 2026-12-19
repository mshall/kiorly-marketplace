#!/usr/bin/env node
// Duration-balanced sharding for the api-integration CI job (replaces jest's file-count `--shard`).
// Every suite is still run exactly once: the plan is a partition of the full file list, and `--verify` proves it.
//   node .github/ci/shard-integration.mjs <shard> <count>      print the test paths of one shard (relative to apps/api)
//   node .github/ci/shard-integration.mjs --verify <count>     assert the <count> shards are disjoint and their union is every suite
//   node .github/ci/shard-integration.mjs --from-log <log>...  print fresh durations JSON from CI shard logs (to refresh integration-durations.json)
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

function plan(count) {
  const suites = listSuites();
  const known = JSON.parse(readFileSync(join(here, "integration-durations.json"), "utf8")).seconds;
  const vals = Object.values(known).sort((a, b) => a - b);
  const median = vals.length ? vals[Math.floor(vals.length / 2)] : 40;
  const weighted = suites.map((f) => ({ f, s: known[f] ?? median })).sort((a, b) => b.s - a.s || (a.f < b.f ? -1 : 1));
  const shards = Array.from({ length: count }, () => ({ s: 0, files: [] }));
  for (const w of weighted) { // longest-processing-time-first; ties resolved by index so every runner computes the same plan
    let t = shards[0];
    for (const c of shards) if (c.s < t.s) t = c;
    t.files.push(w.f);
    t.s += w.s;
  }
  return { suites, shards };
}

const [a, b] = process.argv.slice(2);
if (a === "--verify") {
  const count = Number(b);
  const { suites, shards } = plan(count);
  const all = shards.flatMap((s) => s.files);
  const dup = all.filter((f, i) => all.indexOf(f) !== i);
  const missing = suites.filter((f) => !all.includes(f));
  if (dup.length || missing.length || all.length !== suites.length || shards.some((s) => !s.files.length)) {
    console.error(`shard plan invalid: duplicates=${dup} missing=${missing}`);
    process.exit(1);
  }
  console.log(`shard plan ok: ${suites.length} suites over ${count} shards, planned seconds ${shards.map((s) => Math.round(s.s)).join("/")}`);
} else if (a === "--from-log") {
  const seconds = {};
  for (const p of process.argv.slice(3)) {
    for (const m of readFileSync(p, "utf8").matchAll(/(?:PASS|FAIL) integration (\S+\.int\.spec\.ts) \(([\d.]+) s\)/g)) seconds[m[1]] = Number(m[2]);
  }
  console.log(JSON.stringify({ note: "seconds per suite from CI shard logs; refresh with --from-log. Missing suites default to the median.", seconds }, null, 1));
} else {
  const shard = Number(a), count = Number(b);
  if (!(shard >= 1 && shard <= count)) { console.error("usage: shard-integration.mjs <shard 1..count> <count>"); process.exit(2); }
  console.log(plan(count).shards[shard - 1].files.join("\n"));
}
