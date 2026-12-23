#!/usr/bin/env node
// Splits the two-service jest project into N timing-balanced shards (longest-processing-time first on the recorded per-suite seconds in
// test-two-service/shard-times.json; a suite without a recorded time gets the median). Usage: node scripts/two-service-shards.mjs <index 1..N> <N>
// Prints the suites of shard <index> (paths relative to apps/api), one per line, and ASSERTS that the union of all shards equals the full project (no suite dropped, none twice).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [idx, n] = [Number(process.argv[2]), Number(process.argv[3])];
if (!Number.isInteger(idx) || !Number.isInteger(n) || idx < 1 || idx > n) { console.error('usage: two-service-shards.mjs <index 1..N> <N>'); process.exit(2); }
const listed = execFileSync('npx', ['jest', '--selectProjects', 'two-service', '--listTests'], { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '--experimental-vm-modules' } })
  .split('\n').map((s) => s.trim()).filter((s) => s.startsWith('/')).map((p) => relative(root, p)).sort();
const { times } = JSON.parse(readFileSync(resolve(root, 'test-two-service/shard-times.json'), 'utf8'));
const known = Object.values(times).sort((a, b) => a - b); const median = known[Math.floor(known.length / 2)] ?? 30;
const cost = (p) => times[p] ?? median;
const shards = Array.from({ length: n }, () => ({ load: 0, suites: [] }));
for (const p of [...listed].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) { const s = shards.reduce((m, x) => (x.load < m.load ? x : m)); s.suites.push(p); s.load += cost(p); }
const union = shards.flatMap((s) => s.suites);
if (union.length !== listed.length || new Set(union).size !== listed.length || listed.some((p) => !union.includes(p))) { console.error(`SHARD UNION MISMATCH: ${union.length} assigned, ${listed.length} in the project`); process.exit(1); }
console.error(`two-service shards: ${listed.length} suites in the project; per shard ${shards.map((s, i) => `#${i + 1}=${s.suites.length} suites ~${s.load}s`).join(', ')}; union equals the project (${union.length})`);
console.log(shards[idx - 1].suites.join('\n'));
