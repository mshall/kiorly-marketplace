#!/usr/bin/env node
// Summarises the route-fallback evidence the two-service harness recorded (TWO_SERVICE_FALLBACK_LOG files, one JSON object per line).
// Every line printed is a route the service-route-map.json does not classify correctly: add it to the map, then the fallback is removed (see apps/api/test/two-service.ts).
import { readFileSync, existsSync } from 'node:fs';
const norm = (p) => p.split('/').map((s) => (/^[0-9a-f-]{8,}$/i.test(s) || /\d/.test(s) && s.length > 6 || /^(c[a-z0-9]{20,}|[a-z]{2,6}_[A-Za-z0-9]{6,})$/.test(s) ? ':id' : s)).join('/');
const counts = new Map(); const bodies = new Map(); const writes = new Map(); // writes: fixture writes the harness had to send to the provider's copy of a row (not routes)
for (const f of process.argv.slice(2)) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    try { const r = JSON.parse(line); if (r.via === 'fixture-write-fallback') { const w = `${r.path}  -> ${r.answeredBy}`; writes.set(w, (writes.get(w) ?? 0) + 1); continue; } const k = `${r.method} ${norm(r.path)}  answered by ${r.answeredBy}  [${r.via}]`; counts.set(k, (counts.get(k) ?? 0) + 1); if (r.first !== undefined && !bodies.has(k)) bodies.set(k, `first: ${r.first} | second: ${r.second}`); } catch { /* skip */ }
  }
}
const rows = [...counts].sort(([a], [b]) => a.localeCompare(b));
console.log(`route fallback used on ${rows.length} distinct routes (each must become a service-route-map.json entry before merge):`);
for (const [k, n] of rows) console.log(`  ${k}  x${n}${bodies.has(k) ? `  {${bodies.get(k)}}` : ''}`);
if (writes.size) { console.log(`fixture writes that fell back to the provider's copy of a row on ${writes.size} model.operation pairs (a service-owned write here is a cross-service read/write to fix, not to hide):`); for (const [k, n] of [...writes].sort(([a], [b]) => a.localeCompare(b))) console.log(`  ${k}  x${n}`); }
