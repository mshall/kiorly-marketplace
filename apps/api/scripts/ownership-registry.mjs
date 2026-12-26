// Canonical ownership registry CLI. Usage (from apps/api):  node scripts/ownership-registry.mjs [--write | --check]   (default --check)
// --write regenerates boundaries/ownership-registry.json (bridges and exclusions already in the file are kept; new bridges get BRIDGE_DEFAULTS).
// --check fails (exit 1) on any reconcile finding and ALWAYS prints the coverage denominator, so an empty or shrunken scan is visible.
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { API_ROOT, scan } from './module-dependency-map.mjs';
import { platformSrcDir } from '../../../scripts/platform-src.mjs';
import { discover, reconcile, stable, PACKAGE_ONLY } from './ownership-registry-lib.mjs';

const B = join(API_ROOT, 'boundaries');
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
export function gather() {
  const src = join(API_ROOT, 'src');
  const pkgSrc = platformSrcDir();
  const manifest = json(join(pkgSrc, '..', 'moved.json'));
  const dirsOf = (d) => readdirSync(d).filter((f) => statSync(join(d, f)).isDirectory() && f !== 'generated');
  const walk = (d, base = d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === 'generated' ? [] : walk(join(d, e.name), base)) : [join(d, e.name).slice(base.length + 1)]);
  const srcDirs = dirsOf(src);
  return {
    srcDirs, packageDirs: manifest.dirs ?? [], packageOnly: Object.keys(PACKAGE_ONLY).filter((d) => existsSync(join(pkgSrc, d))),
    classification: json(join(B, 'classification.json')), classificationRaw: readFileSync(join(B, 'classification.json'), 'utf8'),
    moduleZones: json(join(B, 'generated/module-zones.json')), serviceDeps: json(join(B, 'generated/service-dependencies.json')),
    modelOwners: json(join(B, 'table-database-map.json')).models ?? {},
    scan: scan(), modelDatabases: json(join(B, 'generated/model-databases.json')), routeMap: json(join(B, 'service-route-map.json')),
    movedPaths: manifest.moved ?? [], srcFiles: srcDirs.flatMap((d) => walk(join(src, d), src)),
  };
}

if (process.argv[1] && process.argv[1].endsWith('ownership-registry.mjs')) {
  const file = join(B, 'ownership-registry.json');
  const inputs = gather();
  const committed = existsSync(file) ? json(file) : null;
  if (process.argv.includes('--write')) {
    const fresh = discover(inputs);
    const kept = new Map((committed?.bridges ?? []).map((b) => [b.id, b]));
    writeFileSync(file, stable({ ...fresh, bridges: fresh.bridges.map((b) => kept.get(b.id) ?? b), exclusions: committed?.exclusions ?? [], entries: fresh.entries }));
    console.log(`ownership-registry.json written: ${JSON.stringify(fresh.coverage)}`);
  } else {
    const found = reconcile(inputs, committed);
    const cov = discover(inputs).coverage;
    console.log(`ownership-registry coverage: ${JSON.stringify(cov)}`);
    for (const f of found) console.error(`  ${f.code} ${f.subject}: ${f.message}`);
    if (found.length) { console.error(`ownership-registry: ${found.length} finding(s)`); process.exit(1); }
    console.log('ownership-registry: OK');
  }
}
