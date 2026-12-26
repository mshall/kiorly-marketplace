// Module dependency map for apps/api/src (service-separation programme, Docs/SERVICE_SEPARATION_DESIGN.md).
// Pure static scan: relative imports between top-level src/<module> folders, plus Prisma delegate access per module.
// Usage:  node scripts/module-dependency-map.mjs [--json] [--md] [--metrics]     (run from apps/api)
// It is also imported by lint-boundaries.mjs (export `scan`). No runtime effect; read-only.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative, sep, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_PREFIX, PACKAGE_ONLY_DIRS, platformSrcFiles } from '../../../scripts/platform-src.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const API_ROOT = resolve(HERE, '..');
const SRC = join(API_ROOT, 'src');
export const DELEGATE_OPS = 'findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy';

// src/prisma/generated is the gitignored Prisma client (present after `prisma generate`, as in CI and the unit suite): it is not source and must not be scanned
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'generated' && d.endsWith('prisma') ? [] : walk(p)) : [p]; });

export function loadModels() {
  const s = readFileSync(join(API_ROOT, 'prisma', 'schema.prisma'), 'utf8');
  return [...s.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);
}

// The SHARED zone lives in @kiorly/platform (its non-spec sources ship under src/). The scan covers the virtual union of apps/api/src and the package sources under their former
// relative paths, and resolves `@kiorly/platform/<module>/...` specifiers like the relative imports they replaced, so the zone rules R1-R6 keep binding the moved code.
const skipFile = (f) => !f.endsWith('.ts') || f.endsWith('.spec.ts') || f.endsWith('.d.ts');
export function virtualFiles() {
  const own = walk(SRC).filter((f) => !skipFile(f)).map((f) => ({ rel: relative(SRC, f).split(sep).join('/'), abs: f }));
  const have = new Set(own.map((f) => f.rel));
  const pkg = platformSrcFiles().filter((f) => !skipFile(f.rel) && !have.has(f.rel) && !PACKAGE_ONLY_DIRS.some((d) => f.rel.startsWith(d)) && !/(^|\/)prisma\/generated\//.test(f.rel));
  return [...own, ...pkg];
}

export function scan() {
  const files = virtualFiles();
  const models = loadModels();
  const delegateToModel = new Map(models.map((m) => [m[0].toLowerCase() + m.slice(1), m]));
  const modules = {}; // name -> { files, loc }
  const edges = []; // { from, to, file, spec, viaPublic }
  const access = []; // { module, file, model }
  const rootFiles = [];
  for (const { rel, abs } of files) {
    const parts = rel.split('/');
    const text = readFileSync(abs, 'utf8');
    if (parts.length === 1) { rootFiles.push(rel); continue; }
    const mod = parts[0];
    modules[mod] ??= { files: 0, loc: 0 };
    modules[mod].files++; modules[mod].loc += text.split('\n').length;
    for (const m of text.matchAll(/(?:from|import)\s+['"]((?:\.|@kiorly\/platform\/)[^'"]*)['"]/g)) {
      const spec = m[1];
      const target = spec.startsWith(PLATFORM_PREFIX) ? spec.slice(PLATFORM_PREFIX.length) : posix.normalize(posix.join(posix.dirname(rel), spec));
      if (target.startsWith('..')) continue;
      const tmod = target.split('/')[0];
      if (tmod === mod || !tmod) continue;
      edges.push({ from: mod, to: tmod, file: rel, spec, viaPublic: /-public$/.test(target.split('/').pop()) });
    }
    const seen = new Set();
    for (const m of text.matchAll(new RegExp(`\\b(?:prisma|tx|db|client|trx)\\.(\\w+)\\.(?:${DELEGATE_OPS})\\b`, 'g'))) {
      const model = delegateToModel.get(m[1]);
      if (model && !seen.has(model)) { seen.add(model); access.push({ module: mod, file: rel, model }); }
    }
  }
  return { modules, edges, access, rootFiles, models };
}

export function loadJson(name) {
  const p = join(API_ROOT, 'boundaries', name);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

export function makeZoneOf(classification) {
  const rules = [...(classification?.prefixRules ?? [])].sort((a, b) => b.prefix.length - a.prefix.length);
  return (m) => classification?.modules?.[m]?.zone ?? rules.find((r) => m.startsWith(r.prefix))?.zone ?? 'UNCLASSIFIED';
}

/** Boundary violations used by lint-boundaries.mjs. Keys are stable: RULE|file|target (R5/R6: RULE|target). */
export function violations(scanResult, classification, ownership) {
  const zoneOf = makeZoneOf(classification);
  const decided = ownership?.decisions ?? {};
  const { edges, access, modules } = scanResult;
  const zonesByModel = {};
  for (const a of access) (zonesByModel[a.model] ??= new Set()).add(zoneOf(a.module));
  const ownerOf = (model) => {
    if (decided[model]) return decided[model].owner;
    const z = zonesByModel[model] ?? new Set();
    const non = ['MARKETPLACE', 'PROVIDER'].filter((k) => z.has(k));
    return non.length === 1 ? non[0] : 'SHARED';
  };
  const out = new Map();
  const add = (rule, key, msg) => { const k = `${rule}|${key}`; if (!out.has(k)) out.set(k, { rule, key: k, msg }); };
  const isZone = (z) => z === 'MARKETPLACE' || z === 'PROVIDER';
  for (const e of edges) {
    const zf = zoneOf(e.from), zt = zoneOf(e.to);
    if (isZone(zf) && isZone(zt) && zf !== zt) add('R1', `${e.file}|${e.to}`, `${e.file} (${zf}) imports ${e.to} (${zt}); cross the boundary through a port or an event`);
    if (zf === 'SHARED' && isZone(zt)) add('R3', `${e.file}|${e.to}`, `${e.file} (SHARED) imports ${e.to} (${zt}); shared platform code must not depend on a zone`);
  }
  for (const a of access) {
    const zf = zoneOf(a.module), owner = ownerOf(a.model);
    if (isZone(zf) && isZone(owner) && zf !== owner) add('R2', `${a.file}|${a.model}`, `${a.file} (${zf}) reads or writes ${a.model} owned by ${owner}; use the owner's API/port`);
    if (zf === 'SHARED' && isZone(owner)) add('R4', `${a.file}|${a.model}`, `${a.file} (SHARED) touches ${a.model} owned by ${owner}`);
  }
  for (const [model, z] of Object.entries(zonesByModel)) if (z.has('MARKETPLACE') && z.has('PROVIDER') && !decided[model]) add('R5', model, `${model} is touched by MARKETPLACE and PROVIDER code and has no declared owner in boundaries/table-ownership.json`);
  for (const m of Object.keys(modules)) if (zoneOf(m) === 'UNCLASSIFIED') add('R6', m, `module ${m} is not classified in boundaries/classification.json`);
  return { list: [...out.values()], ownerOf, zoneOf };
}

function summarize(scanResult, classification) {
  const zoneOf = makeZoneOf(classification);
  const { modules, edges, access } = scanResult;
  const pair = {};
  for (const e of edges) { const k = `${e.from}->${e.to}`; pair[k] ??= { from: e.from, to: e.to, files: new Set(), imports: 0, deep: 0 }; pair[k].files.add(e.file); pair[k].imports++; if (!e.viaPublic) pair[k].deep++; }
  const pairs = Object.values(pair).map((p) => ({ ...p, files: p.files.size }));
  const fanOut = {}; const fanIn = {};
  for (const p of pairs) { (fanOut[p.from] ??= new Set()).add(p.to); (fanIn[p.to] ??= new Set()).add(p.from); }
  const crossZone = pairs.filter((p) => zoneOf(p.from) !== zoneOf(p.to) && !(zoneOf(p.to) === 'SHARED' && zoneOf(p.from) !== 'SHARED'));
  const zoneMatrix = {};
  for (const p of pairs) { const k = `${zoneOf(p.from)}->${zoneOf(p.to)}`; zoneMatrix[k] ??= { modulePairs: 0, imports: 0 }; zoneMatrix[k].modulePairs++; zoneMatrix[k].imports += p.imports; }
  const modelZones = {};
  for (const a of access) { (modelZones[a.model] ??= {}); (modelZones[a.model][zoneOf(a.module)] ??= new Set()).add(a.module); }
  const contested = Object.entries(modelZones).filter(([, z]) => ['MARKETPLACE', 'PROVIDER'].every((k) => z[k]) ).map(([m, z]) => ({ model: m, zones: Object.fromEntries(Object.entries(z).map(([k, v]) => [k, [...v].sort()])) }));
  const modelsAccessed = new Set(access.map((a) => a.model));
  return { pairs, fanOut, fanIn, crossZone, zoneMatrix, contested, zoneOf, modelsAccessed, modelZones };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sc = scan();
  const classification = loadJson('classification.json');
  const s = summarize(sc, classification);
  const mods = Object.keys(sc.modules).sort();
  const out = {
    generatedBy: 'apps/api/scripts/module-dependency-map.mjs',
    moduleCount: mods.length,
    modulePairs: s.pairs.length,
    importEdges: sc.edges.length,
    deepImportEdges: sc.edges.filter((e) => !e.viaPublic).length,
    deepImportEdgesExcludingKernel: sc.edges.filter((e) => !e.viaPublic && !['common', 'prisma'].includes(e.to)).length,
    rootFiles: sc.rootFiles.length,
    modelCount: sc.models.length,
    modelsAccessedByModules: s.modelsAccessed.size,
    zoneMatrix: s.zoneMatrix,
    crossZoneModulePairs: s.crossZone.length,
    crossZoneImports: s.crossZone.reduce((a, p) => a + p.imports, 0),
    contestedModels: s.contested.length,
    unclassified: mods.filter((m) => s.zoneOf(m) === 'UNCLASSIFIED'),
    topFanOut: mods.map((m) => ({ module: m, zone: s.zoneOf(m), fanOut: s.fanOut[m]?.size ?? 0 })).sort((a, b) => b.fanOut - a.fanOut).slice(0, 15),
    topFanIn: mods.map((m) => ({ module: m, zone: s.zoneOf(m), fanIn: s.fanIn[m]?.size ?? 0 })).sort((a, b) => b.fanIn - a.fanIn).slice(0, 15),
    topPairs: s.pairs.filter((p) => !['common', 'prisma'].includes(p.to)).sort((a, b) => b.imports - a.imports).slice(0, 20),
    crossZonePairs: [...s.crossZone].sort((a, b) => b.imports - a.imports),
    contested: s.contested,
  };
  if (process.argv.includes('--metrics')) {
    // The "ready for full separation" scoreboard (Docs/SERVICE_SEPARATION_DESIGN.md section 12). Every number must reach 0 (R-rules) before cutover.
    const v = violations(sc, classification, loadJson('table-ownership.json')).list;
    const n = (r) => v.filter((x) => x.rule === r).length;
    console.log(JSON.stringify({
      R1_marketplace_provider_direct_import_files: n('R1'),
      R2_cross_owner_table_access_files: n('R2'),
      R3_shared_imports_zone_files: n('R3'),
      R4_shared_touches_zone_table_files: n('R4'),
      R5_undeclared_contested_tables: n('R5'),
      R6_unclassified_modules: n('R6'),
      marketplace_provider_module_pairs: s.pairs.filter((p) => ['MARKETPLACE->PROVIDER', 'PROVIDER->MARKETPLACE'].includes(`${s.zoneOf(p.from)}->${s.zoneOf(p.to)}`)).length,
      models_total: sc.models.length,
      models_declared_owner: Object.keys(loadJson('table-ownership.json')?.decisions ?? {}).length,
      models_touched_by_both_zones: s.contested.length,
      modules_by_zone: Object.fromEntries(['MARKETPLACE', 'PROVIDER', 'SHARED', 'UNCLASSIFIED'].map((z) => [z, mods.filter((m) => s.zoneOf(m) === z).length])),
      loc_by_zone: Object.fromEntries(['MARKETPLACE', 'PROVIDER', 'SHARED', 'UNCLASSIFIED'].map((z) => [z, mods.filter((m) => s.zoneOf(m) === z).reduce((a, m) => a + sc.modules[m].loc, 0)])),
    }, null, 2));
    process.exit(0);
  }
  if (process.argv.includes('--md')) {
    const L = [];
    L.push(`modules ${out.moduleCount}, module pairs ${out.modulePairs}, import edges ${out.importEdges} (non-façade: ${out.deepImportEdges}, excluding the common/prisma kernel: ${out.deepImportEdgesExcludingKernel}), models ${out.modelCount}, accessed by module code ${out.modelsAccessedByModules}`);
    L.push('', '| zone edge | module pairs | imports |', '|---|---|---|');
    for (const [k, v] of Object.entries(out.zoneMatrix).sort()) L.push(`| ${k} | ${v.modulePairs} | ${v.imports} |`);
    L.push('', '| top fan-out (modules imported) | zone | n |', '|---|---|---|');
    for (const r of out.topFanOut) L.push(`| ${r.module} | ${r.zone} | ${r.fanOut} |`);
    L.push('', '| top fan-in (importers) | zone | n |', '|---|---|---|');
    for (const r of out.topFanIn) L.push(`| ${r.module} | ${r.zone} | ${r.fanIn} |`);
    L.push('', '| top coupled pairs | imports | files |', '|---|---|---|');
    for (const r of out.topPairs) L.push(`| ${r.from} -> ${r.to} | ${r.imports} | ${r.files} |`);
    console.log(L.join('\n'));
  } else console.log(JSON.stringify(out, null, 2));
}
