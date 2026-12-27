#!/usr/bin/env node
// AH-C2 Phase B, task T2: the wave manifest and its acceptance checker.
//
//   node scripts/ah-c2/phase-b-wave-check.mjs                          validate manifest + probe set against the live static reach (needs npm ci + bootstrap, no docker)
//   node scripts/ah-c2/phase-b-wave-check.mjs --reach <report.json>    use staticReach.models of a T-A8 report instead of scanning the source
//   node scripts/ah-c2/phase-b-wave-check.mjs --gate W0 --measured <m.json>   also evaluate the numeric threshold of one wave (or --gate final)
//   node scripts/ah-c2/phase-b-wave-check.mjs --per-role <report.json>  also fail on any relation of the report's missingRelations union (runs[].missingRelations) with no wave entry
//   options: --manifest <path> --probes <path> --out <report.json> (counts only)
//
// Offline: no network, no database, no TEST/LIVE/AWS. Reads committed JSON and, without --reach, the source tree.
// Exit codes: 0 all checks pass, 1 a check failed (printed), 2 bad usage or unreadable input.
// Fails on: a reached non-owned model that is not classified, a model classified twice, a model unknown to the owner map, a wave count or "remaining" number that differs
// from the plan, a manifest row without owner or shape, a probe set below 40 probes or with a stored credential, a gate measurement that is missing or over its threshold.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROUTES, API_ROOT, ownerManifest, staticReach } from './boot-on-owned-only-db.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST = join(API_ROOT, 'boundaries', 'phase-b-waves.json');
export const DEFAULT_PROBES = join(HERE, 'probe-set.json');
export const WAVE_IDS = ['W0', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6'];
const SHAPES = new Set(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
const CLASSES = new Set(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const AUTH_CLASSES = new Set(['none', 'patient', 'ops_admin', 'product_hmac']);
export const MIN_PROBES = 40;
export const MIN_ADDED_AUTHENTICATED = 21;

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

// ------------------------------------------------------------------ manifest
/**
 * @param {object} manifest parsed phase-b-waves.json
 * @param {{ reachModels: string[], nonOwned?: Record<string,string>, unmanagedTables?: string[] }} ctx static reach (model names), when known the non-owned map of the owner manifest, and the raw-SQL tables of table-database-map.json `unmanagedTables` (no Prisma model, so the static reach never lists them; every one must be classified in the manifest `unmanaged` section)
 * @returns {{ errors: string[], warnings: string[], perWave: Record<string, number>, remaining: Record<string, number> }}
 */
export function validateManifest(manifest, { reachModels, nonOwned, unmanagedTables }) {
  const errors = []; const warnings = [];
  const rows = Array.isArray(manifest?.models) ? manifest.models : [];
  if (!rows.length) errors.push('manifest has no models array');
  const seen = new Map();
  for (const [i, r] of rows.entries()) {
    const at = `row ${i} (${r?.model ?? '?'})`;
    if (typeof r?.model !== 'string' || !r.model) { errors.push(`${at}: model name missing`); continue; }
    if (!WAVE_IDS.includes(r.wave)) errors.push(`${at}: wave "${r.wave}" is not one of ${WAVE_IDS.join(', ')}`);
    if (typeof r.owner !== 'string' || !r.owner.trim()) errors.push(`${at}: owner missing`);
    if (!SHAPES.has(r.shape)) errors.push(`${at}: shape "${r.shape}" is not S1 to S6`);
    if (!CLASSES.has(r.class)) errors.push(`${at}: class "${r.class}" is not A to G`);
    if (typeof r.status !== 'string' || !r.status.trim()) errors.push(`${at}: status missing`);
    if (seen.has(r.model)) errors.push(`${r.model}: classified twice (rows ${seen.get(r.model)} and ${i})`); else seen.set(r.model, i);
  }
  const un = Array.isArray(manifest?.unmanaged) ? manifest.unmanaged : [];
  const seenUn = new Set();
  for (const [i, r] of un.entries()) {
    const at = `unmanaged row ${i} (${r?.table ?? '?'})`;
    if (typeof r?.table !== 'string' || !r.table) { errors.push(`${at}: table name missing`); continue; }
    if (!WAVE_IDS.includes(r.wave)) errors.push(`${at}: wave "${r.wave}" is not one of ${WAVE_IDS.join(', ')}`);
    if (typeof r.owner !== 'string' || !r.owner.trim()) errors.push(`${at}: owner missing`);
    if (!SHAPES.has(r.shape)) errors.push(`${at}: shape "${r.shape}" is not S1 to S6`);
    if (!CLASSES.has(r.class)) errors.push(`${at}: class "${r.class}" is not A to G`);
    if (typeof r.status !== 'string' || !r.status.trim()) errors.push(`${at}: status missing`);
    if (seenUn.has(r.table) || seen.has(r.table)) errors.push(`${r.table}: classified twice (unmanaged section)`); else seenUn.add(r.table);
  }
  if (Array.isArray(unmanagedTables)) {
    for (const t of [...new Set(unmanagedTables)].sort()) if (!seenUn.has(t)) errors.push(`${t}: unmanaged raw-SQL table of table-database-map.json but not classified in any wave`);
    for (const t of [...seenUn].sort()) if (!unmanagedTables.includes(t)) errors.push(`${t}: classified as unmanaged but not an unmanagedTables entry of table-database-map.json`);
  }
  const inManifest = new Set(seen.keys());
  for (const m of [...new Set(reachModels)].sort()) if (!inManifest.has(m)) errors.push(`${m}: reached by Marketplace code but not classified in any wave`);
  const reach = new Set(reachModels);
  for (const m of [...inManifest].sort()) {
    if (nonOwned && !(m in nonOwned)) errors.push(`${m}: classified but not a non-owned model of table-database-map.json`);
    else if (!reach.has(m)) warnings.push(`${m}: classified but no longer named by the static reach (stale row; remove it in the same PR that removes the last use)`);
  }
  const perWave = Object.fromEntries(WAVE_IDS.map((w) => [w, rows.filter((r) => r.wave === w).length + un.filter((r) => r.wave === w).length]));
  const exp = manifest?.expected;
  if (exp) {
    for (const w of WAVE_IDS) if (perWave[w] !== exp.perWave?.[w]) errors.push(`${w}: ${perWave[w]} models, plan says ${exp.perWave?.[w]}`);
    if (rows.length + un.length !== exp.total) errors.push(`total: ${rows.length + un.length} models and unmanaged tables, plan says ${exp.total}`);
  } else errors.push('manifest has no "expected" block (per wave counts and remaining)');
  const remaining = remainingAfter(perWave, rows.length + un.length);
  if (exp?.remainingAfter) for (const w of WAVE_IDS) if (remaining[w] !== exp.remainingAfter[w]) errors.push(`${w}: remaining after the wave is ${remaining[w]}, plan says ${exp.remainingAfter[w]}`);
  for (const w of manifest?.waves ?? []) if (w.expectedModels !== perWave[w.id]) errors.push(`${w.id}: waves[] says ${w.expectedModels} models, rows give ${perWave[w.id]}`);
  return { errors, warnings, perWave, remaining };
}

/**
 * Every relation of a measured union (a T-A8 report, or manifest.measuredPerRole.added) must have a wave: a Prisma model row or an unmanaged table row.
 * @param {object} manifest parsed phase-b-waves.json
 * @param {string[]} relations measured relation names
 * @returns {string[]} errors, one per relation with no wave entry
 */
export function validateMeasuredRelations(manifest, relations) {
  const known = new Set([...(manifest?.models ?? []).map((r) => r.model), ...(manifest?.unmanaged ?? []).map((r) => r.table)]);
  return [...new Set(relations ?? [])].sort().filter((n) => !known.has(n)).map((n) => `${n}: measured missing relation with no wave entry (unclassified)`);
}

/** Non-owned models still reachable after each wave, in the order W0 to W6, from the number of models per wave. */
export function remainingAfter(perWave, total) {
  const out = {}; let left = total;
  for (const w of WAVE_IDS) { left -= perWave[w] ?? 0; out[w] = left; }
  return out;
}

// ------------------------------------------------------------------ probe set
/** The probe set: at least 40 probes, the 19 T-A8 routes first and unchanged, at least 21 added authenticated probes, per wave minimums, no stored credential. */
export function validateProbeSet(set, { routes = ROUTES, manifest } = {}) {
  const errors = [];
  const probes = Array.isArray(set?.probes) ? set.probes : [];
  if (probes.length < MIN_PROBES) errors.push(`probe set has ${probes.length} probes, needs at least ${MIN_PROBES}`);
  const ids = new Set();
  for (const [i, p] of probes.entries()) {
    const at = `probe ${i} (${p?.id ?? '?'})`;
    if (typeof p?.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(p.id)) errors.push(`${at}: id must be lower-case words and dashes`);
    else if (ids.has(p.id)) errors.push(`${at}: duplicate id`); else ids.add(p.id);
    if (!METHODS.has(p?.method)) errors.push(`${at}: method ${p?.method}`);
    if (typeof p?.path !== 'string' || !p.path.startsWith('/api/v1/')) errors.push(`${at}: path must start with /api/v1/`);
    if (!AUTH_CLASSES.has(p?.auth)) errors.push(`${at}: auth class ${p?.auth}`);
    if (typeof p?.module !== 'string' || !p.module) errors.push(`${at}: module missing`);
    if (p?.wave !== undefined && !WAVE_IDS.includes(p.wave)) errors.push(`${at}: wave ${p.wave}`);
    if (p?.kind !== 'existing' && p?.kind !== 'added') errors.push(`${at}: kind must be existing or added`);
    for (const k of Object.keys(p ?? {})) if (!['id', 'module', 'method', 'path', 'auth', 'kind', 'wave'].includes(k)) errors.push(`${at}: field "${k}" is not allowed (names and paths only, no credentials, bodies or headers)`);
  }
  const text = JSON.stringify(set ?? {});
  if (/bearer\s+[a-z0-9._~+/=-]{8,}|eyJ[A-Za-z0-9_-]{10,}|-----BEGIN|AKIA[0-9A-Z]{12,}/i.test(text)) errors.push('probe set looks like it stores a credential (token, key or JWT shape)');
  const existing = probes.filter((p) => p.kind === 'existing');
  if (existing.length !== routes.length || existing.some((p, i) => p.method !== 'GET' || p.path !== routes[i])) errors.push(`the existing probes must equal the ${routes.length} routes of boot-on-owned-only-db.mjs, in order`);
  const added = probes.filter((p) => p.kind === 'added' && p.auth !== 'none');
  if (added.length < MIN_ADDED_AUTHENTICATED) errors.push(`${added.length} added authenticated probes, needs at least ${MIN_ADDED_AUTHENTICATED}`);
  if (new Set(added.map((p) => p.module)).size < MIN_ADDED_AUTHENTICATED) errors.push(`added authenticated probes cover ${new Set(added.map((p) => p.module)).size} modules, needs at least ${MIN_ADDED_AUTHENTICATED}`);
  const gate = manifest?.gates?.perWave ?? {};
  for (const [w, g] of Object.entries(gate)) {
    const spec = g.probes5xx; if (!spec) continue;
    if (spec.ids) for (const id of spec.ids) if (!ids.has(id)) errors.push(`${w}: gate probe "${id}" is not in the probe set`);
    if (spec.minProbes !== undefined) {
      const n = probes.filter((p) => p.kind === 'added' && p.wave === w).length;
      if (n < spec.minProbes) errors.push(`${w}: ${n} added probes tagged ${w}, gate needs at least ${spec.minProbes}`);
    }
  }
  return { errors, total: probes.length, authenticated: probes.filter((p) => p.auth !== 'none').length, addedAuthenticated: added.length };
}

// ------------------------------------------------------------------ gates
/** Union of the missing relations over the runs (one run proves nothing: W655 measured 3, 7, 8, 8, 8 on one commit). */
export function unionMissingRelations(runs, { minRuns = 3 } = {}) {
  const errors = [];
  if (!Array.isArray(runs) || runs.length < minRuns) errors.push(`${Array.isArray(runs) ? runs.length : 0} runs, the gate needs ${minRuns} consecutive runs`);
  const union = new Set();
  for (const r of Array.isArray(runs) ? runs : []) for (const n of r?.missingRelations ?? []) union.add(n);
  return { union: [...union].sort(), runs: Array.isArray(runs) ? runs.length : 0, errors };
}

function evalCheck(c, measures) {
  const v = measures?.[c.key];
  if (v === undefined || v === null) return { key: c.key, ok: false, value: null, threshold: c.value ?? true, reason: 'UNVERIFIED (not measured)' };
  const ok = c.op === 'eq' ? v === c.value : c.op === 'gte' ? typeof v === 'number' && v >= c.value : c.op === 'true' ? v === true : false;
  return { key: c.key, ok, value: v, threshold: c.op === 'true' ? true : c.value, op: c.op };
}

/**
 * One wave's numeric threshold. measured = { runs: [{ missingRelations: string[] }, x3], probes: [{ id, status }], measures: { key: number|boolean } }.
 * Common checks (union of missing relations over 3 runs, the wave's own relations) always apply; wave checks come from manifest.gates.perWave.
 */
export function evaluateWave(manifest, waveId, measured) {
  const gate = manifest?.gates?.perWave?.[waveId];
  if (!gate) return { wave: waveId, met: false, checks: [{ key: 'gate', ok: false, reason: 'no gate defined' }] };
  const common = manifest.gates.common ?? {};
  const checks = [];
  const u = unionMissingRelations(measured?.runs, { minRuns: common.runs ?? 3 });
  checks.push({ key: 'runs', ok: u.errors.length === 0, value: u.runs, threshold: common.runs ?? 3, ...(u.errors[0] ? { reason: u.errors[0] } : {}) });
  const own = new Set(gate.relations ?? []);
  const missingOwn = u.union.filter((n) => own.has(n));
  checks.push({ key: `${waveId} relations missing (union of ${u.runs} runs)`, ok: u.errors.length === 0 && missingOwn.length === 0, value: missingOwn.length, threshold: 0, of: own.size, names: missingOwn });
  const spec = gate.probes5xx;
  if (spec) {
    const probes = Array.isArray(measured?.probes) ? measured.probes : [];
    const byId = new Map(probes.map((p) => [p.id, p.status]));
    const wanted = spec.ids ?? probes.filter((p) => p.wave === waveId).map((p) => p.id);
    const unanswered = wanted.filter((id) => typeof byId.get(id) !== 'number');
    const fiveXx = wanted.filter((id) => typeof byId.get(id) === 'number' && byId.get(id) >= 500);
    checks.push({ key: `${waveId} probes answering 5xx`, ok: unanswered.length === 0 && fiveXx.length <= (spec.max ?? 0) && (spec.minProbes === undefined || wanted.length >= spec.minProbes), value: fiveXx.length, threshold: spec.max ?? 0, of: wanted.length, ...(unanswered.length ? { reason: `UNVERIFIED (no status for ${unanswered.join(', ')})` } : {}), names: fiveXx });
  }
  for (const c of gate.checks ?? []) checks.push(evalCheck(c, measured?.measures));
  return { wave: waveId, met: checks.every((c) => c.ok), checks };
}

/** Final gate of Phase B on this subject: union of missing relations 0, probed 5xx 0 of N >= 40 authenticated probes, static remaining 0. */
export function evaluateFinal(manifest, measured, { staticRemaining }) {
  const f = manifest?.gates?.final ?? {};
  const common = manifest?.gates?.common ?? {};
  const u = unionMissingRelations(measured?.runs, { minRuns: common.runs ?? 3 });
  const probes = Array.isArray(measured?.probes) ? measured.probes : [];
  const auth = probes.filter((p) => p.auth && p.auth !== 'none');
  const fiveXx = probes.filter((p) => typeof p.status === 'number' && p.status >= 500);
  const checks = [
    { key: `runs`, ok: u.errors.length === 0, value: u.runs, threshold: common.runs ?? 3 },
    { key: 'missingRelationsUnion', ok: u.errors.length === 0 && u.union.length === (f.missingRelationsUnion ?? 0), value: u.union.length, threshold: f.missingRelationsUnion ?? 0, names: u.union },
    { key: 'authenticatedProbes', ok: auth.length >= (f.minAuthenticatedProbes ?? 40), value: auth.length, threshold: f.minAuthenticatedProbes ?? 40, op: 'gte' },
    { key: 'probed5xx', ok: probes.length > 0 && probes.every((p) => typeof p.status === 'number') && fiveXx.length === (f.probed5xx ?? 0), value: fiveXx.length, threshold: f.probed5xx ?? 0, of: probes.length },
    { key: 'staticRemaining', ok: staticRemaining === (f.staticRemaining ?? 0), value: staticRemaining, threshold: f.staticRemaining ?? 0 },
  ];
  return { wave: 'final', met: checks.every((c) => c.ok), checks };
}

// ------------------------------------------------------------------ report
export function waveTable(manifest, perWave, remaining) {
  const byId = new Map((manifest.waves ?? []).map((w) => [w.id, w]));
  return WAVE_IDS.map((id) => ({ wave: id, title: byId.get(id)?.title ?? '', models: perWave[id], remainingAfter: remaining[id] }));
}

function parseArgs(argv) {
  const o = { manifest: DEFAULT_MANIFEST, probes: DEFAULT_PROBES, reach: undefined, gate: undefined, measured: undefined, perRole: undefined, out: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--manifest') o.manifest = resolve(argv[++i]); else if (a === '--probes') o.probes = resolve(argv[++i]); else if (a === '--reach') o.reach = resolve(argv[++i]);
    else if (a === '--gate') o.gate = argv[++i]; else if (a === '--measured') o.measured = resolve(argv[++i]); else if (a === '--per-role') o.perRole = resolve(argv[++i]); else if (a === '--out') o.out = resolve(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  let o; let manifest; let probeSet;
  try { o = parseArgs(argv); manifest = readJson(o.manifest); probeSet = readJson(o.probes); } catch (e) { log(`usage/input error: ${String(e.message).slice(0, 200)}`); return 2; }
  let reachModels; let nonOwned; let reachSource;
  try {
    if (o.reach) { reachModels = readJson(o.reach).staticReach.models.map((m) => m.model); reachSource = `report ${o.reach}`; } else {
      const map = readJson(join(API_ROOT, 'boundaries', 'table-database-map.json'));
      nonOwned = ownerManifest(map).nonOwned;
      const r = await staticReach(nonOwned);
      if (r.label !== 'CODE-READ') throw new Error(r.error ?? 'static reach unavailable');
      reachModels = r.models.map((m) => m.model); reachSource = 'source scan (CODE-READ)';
    }
  } catch (e) { log(`static reach unavailable: ${String(e.message).slice(0, 200)} (run npm ci and node scripts/bootstrap.mjs, or pass --reach <T-A8 report.json>)`); return 2; }
  let unmanagedTables;
  try { unmanagedTables = readJson(join(API_ROOT, 'boundaries', 'table-database-map.json')).unmanagedTables?.tables ?? []; } catch (e) { log(`table-database-map.json unreadable: ${String(e.message).slice(0, 200)}`); return 2; }
  const m = validateManifest(manifest, { reachModels, nonOwned, unmanagedTables });
  const p = validateProbeSet(probeSet, { manifest });
  const errors = [...m.errors.map((e) => `manifest: ${e}`), ...p.errors.map((e) => `probes: ${e}`)];
  errors.push(...validateMeasuredRelations(manifest, manifest?.measuredPerRole?.added).map((e) => `measured: ${e}`));
  if (o.perRole) {
    try { errors.push(...validateMeasuredRelations(manifest, unionMissingRelations(readJson(o.perRole).runs, { minRuns: 1 }).union).map((e) => `per-role report: ${e}`)); } catch (e) { log(`per-role report unreadable: ${String(e.message).slice(0, 200)}`); return 2; }
  }
  let gate;
  if (o.gate) {
    try {
      const measured = readJson(o.measured);
      gate = o.gate === 'final' ? evaluateFinal(manifest, measured, { staticRemaining: reachModels.length + (manifest.unmanaged?.length ?? 0) }) : evaluateWave(manifest, o.gate, measured);
      if (!gate.met) for (const c of gate.checks.filter((x) => !x.ok)) errors.push(`gate ${gate.wave}: ${c.key} value ${JSON.stringify(c.value)} threshold ${JSON.stringify(c.threshold)}${c.reason ? ` (${c.reason})` : ''}`);
    } catch (e) { log(`gate input error: ${String(e.message).slice(0, 200)}`); return 2; }
  }
  const table = waveTable(manifest, m.perWave, m.remaining);
  log(`phase-b-wave-check: reach from ${reachSource}; ${reachModels.length} non-owned models reached, ${manifest.models?.length ?? 0} classified, ${manifest.unmanaged?.length ?? 0} unmanaged tables classified`);
  log('wave  models  remaining-after');
  for (const r of table) log(`${r.wave.padEnd(5)} ${String(r.models).padStart(6)}  ${String(r.remainingAfter).padStart(15)}  ${r.title}`);
  log(`probes: ${p.total} total, ${p.authenticated} authenticated, ${p.addedAuthenticated} added authenticated (thresholds: ${MIN_PROBES} / ${MIN_ADDED_AUTHENTICATED})`);
  for (const w of m.warnings) log(`warning: ${w}`);
  for (const e of errors) log(`FAIL: ${e}`);
  log(errors.length ? `result: FAIL (${errors.length})` : 'result: PASS');
  if (o.out) writeFileSync(o.out, `${JSON.stringify({ schema: 'ah-c2-phase-b-wave-check/1', labels: ['CODE-READ'], reachSource, reached: reachModels.length, classified: manifest.models?.length ?? 0, unmanaged: manifest.unmanaged?.length ?? 0, waves: table, probes: { total: p.total, authenticated: p.authenticated, addedAuthenticated: p.addedAuthenticated }, ...(gate ? { gate } : {}), errors, warnings: m.warnings }, null, 2)}\n`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(String(e.message ?? e)); process.exitCode = 2; });
}
