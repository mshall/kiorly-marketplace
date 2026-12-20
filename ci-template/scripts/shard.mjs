#!/usr/bin/env node
// Duration-balanced test sharding (replaces jest's count-based --shard, which gave 28/31/33/38 minute shards).
//   node shard.mjs --list suites.txt --durations durations.json --count 4 --procs 2 --shard 1 [--proc 1] [--exclude owned.txt]   print the files of one shard (or one process of it)
//   node shard.mjs --list suites.txt --durations durations.json --count 4 --procs 2 --verify                                       prove: disjoint, complete, no empty shard
//   node shard.mjs --list suites.txt --durations durations.json --from-log shard1.log shard2.log ...                               write fresh durations (mean over logs) to stdout
// suites.txt = one test path per line (e.g. `jest --listTests | sed "s#^$PWD/##" | sort`). durations.json = { "seconds": { "<path>": <s> } }; unknown suites get the median.
// Suites are dealt longest-first into count*procs bins; bin b runs on shard (b % count)+1 as process floor(b / count)+1, so EVERY process of EVERY runner has the same load.
// --from-log reads jest "PASS|FAIL <project> <path> (<n> s)" lines.
import { readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const count = Number(opt("--count", "4")), procs = Number(opt("--procs", "1")), shard = Number(opt("--shard", "0")), proc = Number(opt("--proc", "0"));
const lines = (p) => readFileSync(p, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
const all = lines(opt("--list")).sort();
const exclude = new Set(opt("--exclude") ? lines(opt("--exclude")) : []);
const durPath = opt("--durations");
const known = durPath ? JSON.parse(readFileSync(durPath, "utf8")).seconds ?? {} : {};

if (argv.includes("--from-log")) {
  const sum = {}, n = {};
  for (const p of argv.slice(argv.indexOf("--from-log") + 1)) for (const m of readFileSync(p, "utf8").matchAll(/(?:PASS|FAIL) \S+ (\S+\.spec\.\w+) \(([\d.]+) s\)/g)) { sum[m[1]] = (sum[m[1]] ?? 0) + Number(m[2]); n[m[1]] = (n[m[1]] ?? 0) + 1; }
  const seconds = { ...known };
  for (const f of Object.keys(sum)) seconds[f] = Math.round((sum[f] / n[f]) * 10) / 10;
  console.log(JSON.stringify({ seconds }, null, 1));
  process.exit(0);
}
const suites = all.filter((f) => !exclude.has(f));
const vals = Object.values(known).sort((a, b) => a - b);
const median = vals.length ? vals[Math.floor(vals.length / 2)] : 30;
const bins = Array.from({ length: count * procs }, () => ({ s: 0, files: [] }));
for (const f of suites.map((f) => ({ f, s: known[f] ?? median })).sort((a, b) => b.s - a.s || (a.f < b.f ? -1 : 1))) {
  let t = bins[0]; for (const c of bins) if (c.s < t.s) t = c; t.files.push(f.f); t.s += f.s;
}
const shards = Array.from({ length: count }, () => ({ files: [], procs: [] }));
bins.forEach((b, i) => { const sh = shards[i % count]; sh.files.push(...b.files); sh.procs.push(b); });
if (argv.includes("--verify")) {
  const flat = shards.flatMap((s) => s.files);
  const bad = flat.length !== suites.length || new Set(flat).size !== flat.length || suites.some((f) => !flat.includes(f)) || shards.some((s) => !s.files.length);
  if (bad) { console.error("shard plan invalid"); process.exit(1); }
  console.log(`shard plan ok: ${suites.length} suites over ${count} shards x ${procs} processes; seconds per process ${bins.map((b) => Math.round(b.s)).join("/")}`);
} else {
  const sh = shards[shard - 1]; if (!sh) { console.error("--shard 1..count required"); process.exit(2); }
  console.log((proc ? sh.procs[proc - 1].files : sh.files).join("\n"));
}
