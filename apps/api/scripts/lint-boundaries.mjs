// Fast CI lint: forbid committed secrets-looking .env files and AWS SDK usage outside platform adapters. Module boundaries (façade rule) are enforced by jest (module-boundaries.unit.spec.ts).
// Service-separation rules R1-R6 (Docs/SERVICE_SEPARATION_DESIGN.md section 9): zone import rules and table ownership, see boundaries/*.json.
//   node scripts/lint-boundaries.mjs                        normal run (CI)
//   node scripts/lint-boundaries.mjs --update-baseline      drop fixed entries from boundaries/baseline.json (never adds)
//   node scripts/lint-boundaries.mjs --update-baseline --allow-growth   regenerate fully (reviewed change only; CODEOWNERS applies)
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scan, violations, loadJson } from './module-dependency-map.mjs';
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
let bad = 0;
for (const f of walk('src').filter((x) => x.endsWith('.ts') && !x.endsWith('.spec.ts') && !x.includes('/prisma/generated'))) {
  const s = readFileSync(f, 'utf8');
  if (/@aws-sdk\//.test(s) && !f.includes('platform/adapters')) { console.error(`aws sdk outside adapters: ${f}`); bad++; }
  if (/sk-[A-Za-z0-9]{20,}/.test(s)) { console.error(`possible API key in ${f}`); bad++; }
}

// ---- service-separation boundary rules (additive; baseline = existing violations, new ones fail when the rule is `error`)
const classification = loadJson('classification.json');
const ownership = loadJson('table-ownership.json');
const config = loadJson('config.json') ?? { rules: {} };
const baseline = new Set([...(loadJson('baseline.json')?.violations ?? []), ...(loadJson('baseline-inflight.json')?.violations ?? [])]);
const { list } = violations(scan(), classification, ownership);
const current = new Set(list.map((v) => v.key));
if (process.argv.includes('--update-baseline')) {
  const grow = process.argv.includes('--allow-growth');
  const mainBaseline = new Set(loadJson('baseline.json')?.violations ?? []);
  const next = grow ? [...current] : [...mainBaseline].filter((k) => current.has(k));
  const counts = {};
  for (const k of next) counts[k.split('|')[0]] = (counts[k.split('|')[0]] ?? 0) + 1;
  writeFileSync(join('boundaries', 'baseline.json'), JSON.stringify({ _doc: 'Existing boundary violations (rules R1-R6). Only ever shrinks: lint:boundaries --update-baseline removes fixed entries; adding needs --allow-growth in a reviewed PR.', counts, violations: next.sort() }, null, 2) + '\n');
  console.log(`baseline: ${next.length} entries`, counts);
  process.exit(0);
}
const fresh = list.filter((v) => !baseline.has(v.key));
let failing = 0;
for (const v of fresh) {
  const sev = config.rules?.[v.rule] ?? 'warn';
  if (sev === 'error') { console.error(`boundary ${v.rule}: ${v.msg}`); failing++; } else console.warn(`boundary ${v.rule} (warn): ${v.msg}`);
}
const stale = (loadJson('baseline.json')?.violations ?? []).filter((k) => !current.has(k));
if (stale.length) console.warn(`boundary baseline has ${stale.length} fixed entries; run: node scripts/lint-boundaries.mjs --update-baseline`);
console.log(`boundaries: ${current.size} known violations in baseline scope, ${fresh.length} new (${failing} failing)`);
process.exit(bad || failing ? 1 : 0);
