// Canonical ownership registry (V20.1 section 02, section 08): ONE generated file, apps/api/boundaries/ownership-registry.json, that says for every top-level API module
// directory (marketplace src plus the @kiorly/platform sources) who owns it, which repo and runtime carry it, the data it touches, its allowed cross-zone dependencies, its
// extraction status, its deploy owner and its migration status. Everything is DISCOVERED from the code and the existing boundary inputs; nothing is hand-listed except the
// bridge metadata and the shared-module class, which live in boundaries/classification.json (the one place an owner edits).
//
// `discover(inputs)` and `reconcile(inputs, committed, opts)` are pure (no file or clock access) so the gate can be tested with synthetic inputs, including negative cases.
// Failure codes (the gate fails on any): EMPTY_SCAN, UNCLASSIFIED, UNCLASSIFIED_SHARED, ORPHAN, MULTI_OWNER, EXCLUDED_PROVIDER, UNAUTHORIZED_DEP, EXPIRED_BRIDGE,
// RENAME_HIDES_COVERAGE, GENERATED_MISMATCH, PROVIDER_IN_MARKETPLACE (after the separation: zero provider-owned directories may exist in the marketplace src),
// UNREACHED_UNOWNED and UNREACHED_OWNER_MISMATCH (W783, AH-C2 R1: a model no scanned code reaches must still have exactly one owner row, shown in `unreached`).

export const SHARED_CLASSES = ['library', 'contract', 'service', 'product-owned', 'dev-only', 'build-config', 'temp-adapter'];
/** Package-authored top-level folders that are not API modules; they are classified here, never silently skipped. */
export const PACKAGE_ONLY = { 'pay-owner-port': 'contract', entry: 'build-config', 'test-kit': 'dev-only', observability: 'library', 'flag-snapshot': 'library', 'media-purge': 'library', 'share-token': 'library', 'sync-contract': 'library', 'accounting-period': 'library', 'country-policy': 'library', 'wallet-issuance': 'library', 'canonical-json': 'library', 'comms-owner-port': 'contract', 'admin-runtime': 'service', 'audit-outbox': 'service', 'jit-grant-port': 'contract', 'product-key-owner-port': 'contract', 'pay-admin-owner-port': 'contract', 'pay-ingress-owner': 'contract', ai: 'library' };
export const PRODUCT = { MARKETPLACE: 'kiorly-marketplace', PROVIDER: 'kiorly-provider-services', SHARED: 'kiorly-platform' };
export const REPO = { MARKETPLACE: 'mshall/kiorly-marketplace', PROVIDER: 'mshall/kiorly-provider-services', SHARED: 'mshall/kiorly-backend-components' };
const RUNTIME = { MARKETPLACE: ['marketplace'], PROVIDER: ['provider'], SHARED: ['marketplace', 'provider'] };
const DEPLOY = { MARKETPLACE: 'marketplace service', PROVIDER: 'provider service', SHARED: 'embedded in both services (package)' };
/** Bridge metadata (V20.1 section 06): every cross-zone dependency has an owner, a reason, a removal condition, an expiry, monitoring and a cleanup task. */
export const BRIDGE_DEFAULTS = {
  owner: 'marketplace-agent', addedOn: '2026-12-21', expiresOn: '2027-02-28',
  removalCondition: 'the provider-owned module is removed from the marketplace (stage 4) and the call goes through a service handle or an intent',
  monitoring: 'apps/api/scripts/gen-service-dependencies.ts regenerates boundaries/generated/service-dependencies.json; this gate fails on a new or expired entry',
  cleanupTask: 'provider removal stage 3 and 4',
};

const dirOfRoot = (zones) => Object.fromEntries(Object.entries(zones).map(([root, v]) => [root, v.dir]));
const uniq = (a) => [...new Set(a)].sort();

/** Raw-text duplicate keys inside classification.modules (JSON.parse keeps the last one silently, which would hide a second owner). */
export function duplicateClassificationKeys(rawText) {
  const start = rawText.indexOf('"modules"');
  const body = start < 0 ? '' : rawText.slice(start);
  const seen = new Map();
  for (const m of body.matchAll(/^\s{4}"([^"]+)":\s*\{/gm)) seen.set(m[1], (seen.get(m[1]) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([k]) => k).sort();
}

/**
 * inputs: {
 *   srcDirs[]            top-level directories of apps/api/src
 *   packageDirs[]        dirs of the package (moved.json `dirs`), packageOnly[] its own non-module folders (entry, test-kit, observability)
 *   classification       parsed boundaries/classification.json, classificationRaw its text
 *   moduleZones          generated/module-zones.json
 *   serviceDeps          generated/service-dependencies.json
 *   scan                 { modules:{dir:{files,loc}}, edges:[{from,to,file}], access:[{module,model}] } from module-dependency-map.mjs
 *   modelDatabases       generated/model-databases.json
 *   movedPaths[]         moved.json `moved` (paths relative to src), srcFiles[] marketplace files relative to src
 *   routeMap             boundaries/service-route-map.json
 *   modelOwners          boundaries/table-database-map.json `models` ({ Model: { db, zone, basis } }); optional, an absent input lists nothing
 * }
 */
export function discover(inputs) {
  const { srcDirs, packageDirs, packageOnly = [], classification, moduleZones, serviceDeps, scan, modelDatabases, routeMap, modelOwners = {} } = inputs;
  const mods = classification.modules ?? {};
  const rules = [...(classification.prefixRules ?? [])].sort((a, b) => b.prefix.length - a.prefix.length);
  const rootsByDir = {};
  for (const [root, v] of Object.entries(moduleZones)) (rootsByDir[v.dir] ??= []).push(root);
  const providerPrefixes = {};
  for (const r of routeMap?.providerRules ?? []) for (const d of r.dirs ?? []) (providerPrefixes[d] ??= []).push(r.pattern);
  const modelsByDir = {};
  for (const a of scan.access) (modelsByDir[a.module] ??= new Set()).add(a.model);
  const crossEdges = {};
  const zoneOf = (d) => mods[d]?.zone ?? rules.find((r) => d.startsWith(r.prefix))?.zone ?? 'UNCLASSIFIED';
  for (const e of scan.edges) {
    const zf = zoneOf(e.from), zt = zoneOf(e.to);
    if (zf !== zt && zf !== 'SHARED' && zt !== 'SHARED') (crossEdges[e.from] ??= new Set()).add(`${e.to}`);
  }
  const dirs = uniq([...srcDirs, ...packageDirs, ...packageOnly]);
  const entries = dirs.map((dir) => {
    const isPkgOnly = packageOnly.includes(dir);
    const explicit = mods[dir]?.zone;
    const zone = isPkgOnly ? 'SHARED' : explicit ?? rules.find((r) => dir.startsWith(r.prefix))?.zone ?? 'UNCLASSIFIED';
    const classifiedBy = isPkgOnly ? 'package-only' : explicit ? 'explicit' : zone === 'UNCLASSIFIED' ? 'none' : 'prefix';
    const inSrc = srcDirs.includes(dir), inPkg = packageDirs.includes(dir) || isPkgOnly;
    const models = uniq([...(modelsByDir[dir] ?? [])]);
    const dbs = uniq(models.map((m) => modelDatabases[m] ?? 'UNMAPPED'));
    const ownDb = zone === 'MARKETPLACE' || zone === 'PROVIDER' ? zone : null;
    const sharedClass = zone === 'SHARED' ? (isPkgOnly ? PACKAGE_ONLY[dir] : mods[dir]?.sharedClass ?? null) : null;
    const extraction = zone === 'PROVIDER'
      ? { status: inSrc ? 'DUPLICATED_PENDING_REMOVAL' : 'EXTRACTED', target: 'kiorly-provider-services' }
      : zone === 'SHARED' ? { status: inPkg ? (inSrc ? 'DUPLICATED_PENDING_REMOVAL' : 'EXTRACTED') : 'IN_MARKETPLACE', target: 'kiorly-backend-components' }
      : { status: 'STAYS', target: 'kiorly-marketplace' };
    return {
      dir, zone, classifiedBy, product: PRODUCT[zone] ?? null, repo: REPO[zone] ?? null, runtime: RUNTIME[zone] ?? [], deployOwner: DEPLOY[zone] ?? null,
      sharedClass, ...(mods[dir]?.package ? { package: mods[dir].package } : {}), roots: uniq(rootsByDir[dir] ?? []), presence: { marketplaceSrc: inSrc, package: inPkg },
      files: scan.modules[dir]?.files ?? 0, loc: scan.modules[dir]?.loc ?? 0,
      data: { models, databases: dbs },
      migrationStatus: !models.length ? 'NO_DATA' : ownDb && dbs.every((d) => d === ownDb || d === 'PLATFORM' || d === 'ALL') ? 'DB_OWNED' : ownDb ? 'CROSS_DB' : 'SHARED_KERNEL',
      allowedCrossZoneImports: uniq([...(crossEdges[dir] ?? [])]),
      contracts: { providerRoutePrefixes: uniq(providerPrefixes[dir] ?? []) },
      extraction,
    };
  });
  const bridges = ['marketplace', 'provider'].flatMap((side) => (serviceDeps[side] ?? []).map((d) => ({ id: `di:${side}:${d.module}`, kind: 'di-dependency', side, module: d.module, reason: d.reason, ...BRIDGE_DEFAULTS })))
    .sort((a, b) => a.id.localeCompare(b.id));
  // models no scanned code reaches never appear in an entry's data.models: list the non-PROVIDER ones with the owner row of the generated table map (PROVIDER models live in the provider repo)
  const reached = new Set(scan.access.map((a) => a.model));
  const unreached = Object.keys(modelOwners).filter((m) => !reached.has(m) && modelOwners[m].db !== 'PROVIDER').sort()
    .map((m) => ({ model: m, db: modelOwners[m].db, zone: modelOwners[m].zone, basis: modelOwners[m].basis }));
  const rootsTotal = Object.keys(moduleZones).length;
  const coverage = {
    dirsTotal: entries.length, dirsInMarketplaceSrc: srcDirs.length, dirsInPackage: uniq([...packageDirs, ...packageOnly]).length,
    dirsExplicitlyClassified: entries.filter((e) => e.classifiedBy === 'explicit' || e.classifiedBy === 'package-only').length,
    sharedDirs: entries.filter((e) => e.zone === 'SHARED').length, sharedDirsWithClass: entries.filter((e) => e.zone === 'SHARED' && SHARED_CLASSES.includes(e.sharedClass)).length,
    moduleRoots: rootsTotal, moduleRootsOwned: entries.reduce((n, e) => n + e.roots.length, 0),
    filesScanned: entries.reduce((n, e) => n + e.files, 0), modelsMapped: Object.keys(modelDatabases).length,
    crossZoneBridges: bridges.length, unreachedNonProviderModels: unreached.length,
  };
  return { schema: 1, generatedBy: 'apps/api/scripts/ownership-registry.mjs (do not edit; change classification.json and regenerate)', coverage, bridges, entries, unreached };
}

export const stable = (o) => JSON.stringify(o, null, 1) + '\n';

/** Returns [{ code, subject, message }]. Empty array = the gate passes. */
export function reconcile(inputs, committed, opts = {}) {
  const now = opts.now ?? '2026-12-21';
  const out = [];
  const add = (code, subject, message) => out.push({ code, subject, message });
  const fresh = discover(inputs);
  const c = fresh.coverage;
  if (!c.dirsTotal || !c.moduleRoots || !c.filesScanned || !c.modelsMapped) add('EMPTY_SCAN', 'scan', `a zero denominator is a failed scan, not a pass: ${JSON.stringify(c)}`);
  const mods = inputs.classification.modules ?? {};
  for (const e of fresh.entries) {
    if (e.zone === 'UNCLASSIFIED') add('UNCLASSIFIED', e.dir, `${e.dir} has no zone`);
    else if (e.classifiedBy === 'prefix') add('UNCLASSIFIED', e.dir, `${e.dir} is only classified by a prefix rule; add it to boundaries/classification.json modules{} with its owner (prefix rules do not count as coverage)`);
    if (e.zone === 'SHARED' && !SHARED_CLASSES.includes(e.sharedClass)) add('UNCLASSIFIED_SHARED', e.dir, `${e.dir} is SHARED but has no sharedClass (${SHARED_CLASSES.join(' | ')})`);
  }
  // package-owned modules (V20.2 Finding A): a module may be owned by an approved package only through an explicit `package` registration (name, version range, exported symbols);
  // the registration never hides a missing module: the directory must be in the package manifest and must not also exist in the marketplace src.
  for (const e of fresh.entries) {
    if (!e.package) continue;
    const p = e.package;
    if (e.zone !== 'SHARED') add('PACKAGE_OWNERSHIP', e.dir, `${e.dir} declares package ${p.name} but is classified ${e.zone}; a package-owned module is SHARED`);
    if (!p.name || !p.versionRange || !Array.isArray(p.exports) || !p.exports.length || p.exports.some((x) => typeof x !== 'string' || !x)) add('PACKAGE_OWNERSHIP', e.dir, `${e.dir} package registration needs name, versionRange and a non-empty list of exported symbols`);
    if (!e.presence.package) add('PACKAGE_OWNERSHIP', e.dir, `${e.dir} declares package ${p.name} but the package manifest (moved.json) does not contain it: deleted or unregistered package relocation`);
    if (e.presence.marketplaceSrc) add('PACKAGE_OWNERSHIP', e.dir, `${e.dir} is registered to package ${p.name} and also exists in the marketplace src: two owners for one module`);
  }
  const known = new Set([...inputs.srcDirs, ...inputs.packageDirs, ...(inputs.packageOnly ?? [])]);
  for (const k of Object.keys(mods)) if (!known.has(k)) add('ORPHAN', k, `classification lists ${k} but no directory ${k} exists in the marketplace src or the package`);
  for (const k of duplicateClassificationKeys(inputs.classificationRaw ?? '')) add('MULTI_OWNER', k, `${k} appears twice in classification.modules`);
  const zonesByDir = {};
  for (const [root, v] of Object.entries(inputs.moduleZones)) (zonesByDir[v.dir] ??= new Map()).set(root, v.zone);
  for (const [dir, m] of Object.entries(zonesByDir)) {
    const zs = uniq([...m.values()]);
    if (zs.length > 1) add('MULTI_OWNER', dir, `module roots of ${dir} are owned by more than one zone: ${zs.join(', ')}`);
    const declared = fresh.entries.find((e) => e.dir === dir)?.zone;
    for (const [root, z] of m) if (declared && z !== declared) add('GENERATED_MISMATCH', root, `module-zones.json says ${root} is ${z} but ${dir} is classified ${declared}; regenerate with gen-service-module-zones.mjs`);
  }
  const moved = new Set(inputs.movedPaths ?? []);
  for (const f of inputs.srcFiles ?? []) if (moved.has(f)) add('MULTI_OWNER', f, `${f} exists in the marketplace and in the package manifest (two owners for one file)`);
  // R1 (W783): a mapped model that no scanned code reaches needs exactly one owner row, agreeing with the database placement
  const reachedModels = new Set((inputs.scan.access ?? []).map((a) => a.model));
  for (const m of Object.keys(inputs.modelDatabases ?? {}).sort()) {
    if (reachedModels.has(m)) continue;
    const row = (inputs.modelOwners ?? {})[m];
    if (!row) add('UNREACHED_UNOWNED', m, `${m} is mapped but no scanned code reaches it and boundaries/table-database-map.json has no owner row for it`);
    else if (row.db !== inputs.modelDatabases[m]) add('UNREACHED_OWNER_MISMATCH', m, `${m} is ${row.db} in table-database-map.json but ${inputs.modelDatabases[m]} in generated/model-databases.json`);
  }
  const exclusions = committed?.exclusions ?? [];
  for (const e of fresh.entries) if (e.zone === 'PROVIDER' && inputs.srcDirs.includes(e.dir)) add('PROVIDER_IN_MARKETPLACE', e.dir, `${e.dir} is provider-owned and still present in the marketplace src: the provider zone lives in kiorly-provider-services only`);
  for (const x of exclusions) { const e = fresh.entries.find((y) => y.dir === x); if (e?.zone === 'PROVIDER') add('EXCLUDED_PROVIDER', x, `${x} is provider-owned and listed as excluded from the provider extraction`); }
  for (const e of fresh.entries) if (e.zone === 'PROVIDER' && e.extraction.target !== 'kiorly-provider-services') add('EXCLUDED_PROVIDER', e.dir, `${e.dir} is provider-owned but has no provider extraction target`);
  const allowedBridges = new Map((committed?.bridges ?? []).map((b) => [b.id, b]));
  for (const b of fresh.bridges) if (!allowedBridges.has(b.id)) add('UNAUTHORIZED_DEP', b.id, `${b.module} needs another zone's service (${b.reason}) and is not an authorised bridge; move the call behind a handle or add the bridge with owner and expiry`);
  for (const b of committed?.bridges ?? []) if (b.expiresOn && b.expiresOn < now) add('EXPIRED_BRIDGE', b.id, `bridge ${b.id} expired on ${b.expiresOn}`);
  const allowedImports = new Map((committed?.entries ?? []).map((e) => [e.dir, new Set(e.allowedCrossZoneImports ?? [])]));
  for (const e of fresh.entries) for (const t of e.allowedCrossZoneImports) if (!allowedImports.get(e.dir)?.has(t)) add('UNAUTHORIZED_DEP', `${e.dir}->${t}`, `${e.dir} (${e.zone}) imports ${t} of another zone: not authorised in the registry`);
  const committedRootDir = {};
  for (const e of committed?.entries ?? []) for (const r of e.roots ?? []) committedRootDir[r] = e.dir;
  const freshRootDir = dirOfRoot(inputs.moduleZones);
  for (const [root, dir] of Object.entries(committedRootDir)) if (freshRootDir[root] && freshRootDir[root] !== dir) add('RENAME_HIDES_COVERAGE', root, `${root} moved from ${dir} to ${freshRootDir[root]}: the registry still lists it under ${dir}`);
  for (const e of committed?.entries ?? []) if (!known.has(e.dir) && !Object.keys(PACKAGE_ONLY).includes(e.dir)) {
    const moves = (e.roots ?? []).filter((r) => freshRootDir[r]);
    if (moves.length) add('RENAME_HIDES_COVERAGE', e.dir, `${e.dir} is gone but its roots ${moves.join(', ')} live on elsewhere`);
  }
  if (!committed) add('GENERATED_MISMATCH', 'registry', 'boundaries/ownership-registry.json is missing; run node scripts/ownership-registry.mjs --write');
  else if (stable({ ...fresh, bridges: committed.bridges ?? fresh.bridges, exclusions: committed.exclusions ?? [] }) !== stable({ ...committed })) {
    const a = new Map(fresh.entries.map((e) => [e.dir, stable(e)])), b = new Map((committed.entries ?? []).map((e) => [e.dir, stable(e)]));
    const diff = uniq([...a.keys(), ...b.keys()].filter((k) => a.get(k) !== b.get(k)));
    add('GENERATED_MISMATCH', 'registry', `ownership-registry.json differs from the code${diff.length ? ` (${diff.slice(0, 12).join(', ')}${diff.length > 12 ? ', ...' : ''})` : ' (coverage numbers)'}; run node scripts/ownership-registry.mjs --write and review the diff`);
  }
  return out;
}
