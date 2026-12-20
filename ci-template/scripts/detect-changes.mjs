#!/usr/bin/env node
// Generic change detection for pull_request CI. It only ever REMOVES work from a PR run; main, workflow_dispatch and any doubt run everything.
//   git diff --name-only origin/main...HEAD | node detect-changes.mjs ci-paths.json [--github-output "$GITHUB_OUTPUT"]
//   (or the GitHub API: gh api --paginate repos/OWNER/REPO/pulls/N/files --jq '.[].filename')
// ci-paths.json:
//   { "full":  ["^\\.github/", "^package-lock\\.json$"],          any match = run every job (CI, lockfile and tooling changes can affect anything)
//     "docs":  ["^Docs/.*\\.md$", "^[^/]+\\.md$"],               a change set made ONLY of these files is "docs-only"
//     "docsJobs": ["lint"],                                       jobs that still run for a docs-only change
//     "jobs":  { "web": ["^apps/web/"], "api": ["^apps/api/"] }  job flag = true when any changed file matches one of its patterns }
// Output: scope=full|docs-only|partial and one <job>=true|false line per job. The aggregate job (aggregate.sh) treats a job whose flag is false as "must be skipped" and a job whose flag
// is true as "must be success", so a skip caused by a broken upstream job is never mistaken for "not needed".
import { readFileSync, appendFileSync } from "node:fs";

const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
const files = readFileSync(0, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
const re = (list) => list.map((p) => new RegExp(p));
const any = (list, f) => re(list).some((r) => r.test(f));
const jobs = Object.keys(cfg.jobs);
const flags = (v) => Object.fromEntries(jobs.map((j) => [j, v]));

let scope = "partial", out;
if (!files.length || files.length >= 3000 || files.some((f) => any(cfg.full ?? [], f))) { scope = "full"; out = flags(true); }
else if (files.every((f) => any(cfg.docs ?? [], f))) { scope = "docs-only"; out = Object.fromEntries(jobs.map((j) => [j, (cfg.docsJobs ?? []).includes(j)])); }
else out = Object.fromEntries(jobs.map((j) => [j, files.some((f) => any(cfg.jobs[j], f))]));

const lines = [`scope=${scope}`, ...Object.entries(out).map(([k, v]) => `${k}=${v}`)];
const i = process.argv.indexOf("--github-output");
if (i > 0) appendFileSync(process.argv[i + 1], lines.join("\n") + "\n");
console.log(lines.join("\n"));
