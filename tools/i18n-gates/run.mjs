#!/usr/bin/env node
// Usage: node tools/i18n-gates/run.mjs [--update-baseline] [--json out.json] [--strict]
// Exit 1 when an `error` finding is not in baseline.json (known, owned debt). `warn` findings never fail unless --strict.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runAll, physicalDirectionUses } from "./gates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const baselineFile = path.join(here, "baseline.json");
const baseline = new Set(existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, "utf8")).ids : []);
const findings = runAll();
const byGate = {};
for (const f of findings) { const b = (byGate[f.gate] ??= { error: 0, warn: 0 }); b[f.severity]++; }
const fresh = findings.filter((f) => f.severity === "error" && !baseline.has(f.id));
const phys = physicalDirectionUses();
console.log("i18n gates (apps/ops catalogues; fr/es MACHINE_DRAFT, T3 held)");
console.table(byGate);
console.log(`physical-direction utilities in apps/ops/src: ${phys.reduce((n, p) => n + p.n, 0)} in ${phys.length} files`);
if (args.includes("--json")) writeFileSync(args[args.indexOf("--json") + 1], JSON.stringify({ findings, phys }, null, 1));
if (args.includes("--update-baseline")) { writeFileSync(baselineFile, JSON.stringify({ note: "Known error findings (owned debt). Shrink only; never add to hide a regression.", ids: findings.filter((f) => f.severity === "error").map((f) => f.id).sort() }, null, 1)); console.log("baseline written"); process.exit(0); }
const failing = args.includes("--strict") ? findings.filter((f) => f.severity !== "info") : fresh;
for (const f of failing.slice(0, 40)) console.log(`${f.severity.toUpperCase()} ${f.gate} ${f.lang} ${f.file} ${f.key}: ${f.detail}`);
if (failing.length > 40) console.log(`... ${failing.length - 40} more`);
console.log(failing.length ? `FAIL: ${failing.length} finding(s) outside the baseline` : "PASS: no new error findings");
process.exit(failing.length ? 1 : 0);
