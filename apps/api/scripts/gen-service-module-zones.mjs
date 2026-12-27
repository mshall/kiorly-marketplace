// Generates boundaries/generated/module-zones.json: for every Nest module class that app.module.ts imports, the top-level directory and its zone
// (boundaries/classification.json). The two service entrypoints (SERVICE_ROLE=marketplace|provider) pick their roots from this table.
//   node scripts/gen-service-module-zones.mjs           write the file
//   node scripts/gen-service-module-zones.mjs --check   exit 1 when the committed file is stale (also run by the unit suite)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadJson, makeZoneOf } from './module-dependency-map.mjs';

const API = join(dirname(fileURLToPath(import.meta.url)), '..');
// consumer-provided input of @kiorly/platform (KIORLY_CONSUMER_INPUTS_DIR, default boundaries/generated)
const OUT = join(API, 'boundaries', 'generated', 'module-zones.json');

const DYNAMIC_CARRIERS = { PrismaRegisteredModule: 'prisma' };

export function generate() {
  const src = readFileSync(join(API, 'src', 'app.module.ts'), 'utf8');
  const zoneOf = makeZoneOf(loadJson('classification.json'));
  const rows = [];
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*'(?:\.\/|@kiorly\/platform\/)([^/']+)\/[^']+';/g)) {
    const dir = m[2];
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop();
      if (/Module$/.test(name)) rows.push({ name, dir, zone: zoneOf(dir) });
    }
  }
  // dynamic-module carriers whose class is not imported by app.module.ts (PrismaModule.register returns { module: PrismaRegisteredModule }, P12-19 PR C)
  for (const [name, dir] of Object.entries(DYNAMIC_CARRIERS)) rows.push({ name, dir, zone: zoneOf(dir) });
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return JSON.stringify(Object.fromEntries(rows.map((r) => [r.name, { dir: r.dir, zone: r.zone }])), null, 1) + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = generate();
  if (process.argv.includes('--check')) {
    if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== text) { console.error('boundaries/generated/module-zones.json is stale: run node scripts/gen-service-module-zones.mjs'); process.exit(1); }
    console.log('module-zones.json is current');
  } else { mkdirSync(dirname(OUT), { recursive: true }); writeFileSync(OUT, text); console.log(`wrote ${OUT}`); }
}
