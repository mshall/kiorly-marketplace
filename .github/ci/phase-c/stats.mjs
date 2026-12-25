#!/usr/bin/env node
// Counters and triage for the Phase C ledger.
//   node stats.mjs --ledger-dir <dir> [--json]                       running totals, days elapsed, PRs sampled
//   node stats.mjs --ledger-dir <dir> triage <pr> <confirmed_miss|flake|unrelated_drift> "<note>"   append a triage verdict (append-only)
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJsonl, computeStats, renderTable } from './lib.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const dir = arg('--ledger-dir');
const ledger = join(dir, 'ledger.jsonl'); const clockP = join(dir, 'clock.json');
const events = existsSync(ledger) ? parseJsonl(readFileSync(ledger, 'utf8')) : [];
const clock = existsSync(clockP) ? JSON.parse(readFileSync(clockP, 'utf8')) : null;
const pos = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && all[i - 1].startsWith('--')));
if (pos[0] === 'triage') {
  const [, pr, verdict, ...note] = pos;
  if (!['confirmed_miss', 'flake', 'unrelated_drift'].includes(verdict) || !Number(pr)) { console.error('usage: triage <pr> <confirmed_miss|flake|unrelated_drift> "<note>"'); process.exit(2); }
  if (!events.some((e) => e.type === 'comparison' && e.pr === Number(pr))) { console.error(`PR ${pr} has no comparison event`); process.exit(2); }
  appendFileSync(ledger, JSON.stringify({ v: 1, type: 'triage', ts: new Date().toISOString(), pr: Number(pr), verdict, note: note.join(' ').slice(0, 500) }) + '\n');
  console.error(`triage recorded for PR ${pr}: ${verdict}`);
  process.exit(0);
}
const s = computeStats({ events, clock });
console.log(process.argv.includes('--json') ? JSON.stringify(s, null, 2) : renderTable(s));
