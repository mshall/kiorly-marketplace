#!/usr/bin/env node
// AH-V10b: the two-service shard plan must have exactly EXPECTED_SHARDS shards and must partition the jest `two-service` project:
// every suite appears in exactly one shard. Static part reads .github/workflows/ci.yml; dynamic part (default) runs the real planner
// (apps/api/scripts/two-service-shards.mjs) for every shard and compares with `jest --listTests`. Use --static to skip the dynamic part.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXPECTED_SHARDS = 10;

/** Problems with the two-service-shard job in the workflow text (matrix size, planner argument, display name). */
export function checkWorkflow(text, expected = EXPECTED_SHARDS) {
  const problems = [];
  const start = text.search(/^ {2}two-service-shard:/m);
  if (start < 0) return ["job two-service-shard not found in ci.yml"];
  const rest = text.slice(start + 1);
  const next = rest.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
  const job = next < 0 ? rest : rest.slice(0, next);
  const m = job.match(/matrix:\s*\n\s*shard:\s*\[([^\]]*)\]/);
  if (!m) problems.push("matrix.shard list not found");
  else {
    const list = m[1].split(",").map((s) => s.trim()).filter(Boolean);
    const want = Array.from({ length: expected }, (_, i) => String(i + 1));
    if (list.join(",") !== want.join(",")) problems.push(`matrix.shard is [${list.join(", ")}], expected exactly [${want.join(", ")}] (${expected} shards)`);
  }
  const counts = [...job.matchAll(/two-service-shards\.mjs\s+"?\$\{\{\s*matrix\.shard\s*\}\}"?\s+(\d+)/g)].map((x) => Number(x[1]));
  if (counts.length === 0) problems.push("planner call (two-service-shards.mjs <shard> <N>) not found");
  for (const c of counts) if (c !== expected) problems.push(`planner called with N=${c}, expected ${expected}`);
  const names = [...job.matchAll(/name:\s*two-service shard \$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/g)].map((x) => Number(x[1]));
  for (const c of names) if (c !== expected) problems.push(`job name says /${c}, expected /${expected}`);
  return problems;
}

/** shards: array of arrays of suite paths; listed: every suite of the project. Returns problems (empty = exact partition). */
export function checkPartition(shards, listed, expected = EXPECTED_SHARDS) {
  const problems = [];
  if (shards.length !== expected) problems.push(`${shards.length} shards, expected ${expected}`);
  const seen = new Map();
  shards.forEach((s, i) => s.forEach((p) => { (seen.get(p) ?? seen.set(p, []).get(p)).push(i + 1); }));
  const all = new Set(listed);
  for (const p of all) if (!seen.has(p)) problems.push(`suite in no shard: ${p}`);
  for (const [p, where] of seen) {
    if (!all.has(p)) problems.push(`shard suite not in the project: ${p}`);
    else if (where.length > 1) problems.push(`suite in ${where.length} shards (${where.join(",")}): ${p}`);
  }
  return problems;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const repo = resolve(here, "../..");
  const problems = checkWorkflow(readFileSync(resolve(repo, ".github/workflows/ci.yml"), "utf8"));
  if (!process.argv.includes("--static") && problems.length === 0) {
    const api = resolve(repo, "apps/api");
    const env = { ...process.env, NODE_OPTIONS: "--experimental-vm-modules" };
    const listed = execFileSync("npx", ["jest", "--selectProjects", "two-service", "--listTests"], { cwd: api, encoding: "utf8", env })
      .split("\n").map((s) => s.trim()).filter((s) => s.startsWith("/")).map((p) => relative(api, p)).sort();
    const run = (i) => new Promise((res, rej) => {
      const c = spawn("node", ["scripts/two-service-shards.mjs", String(i), String(EXPECTED_SHARDS)], { cwd: api, env });
      let out = ""; c.stdout.on("data", (d) => (out += d)); c.on("error", rej);
      c.on("close", (code) => (code === 0 ? res(out.split("\n").filter(Boolean)) : rej(new Error(`planner failed for shard ${i}`))));
    });
    const shards = await Promise.all(Array.from({ length: EXPECTED_SHARDS }, (_, i) => run(i + 1)));
    problems.push(...checkPartition(shards, listed));
    console.log(`two-service shards: ${shards.length} shards, ${listed.length} suites`);
  }
  if (problems.length) { for (const p of problems) console.error(`::error::${p}`); process.exit(1); }
  console.log("two-service shard plan OK");
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
