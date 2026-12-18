/**
 * PASSPORT V3 section 07: validated, versioned remote configuration. PURE.
 * Configuration only switches ALREADY SHIPPED, ALREADY PERMITTED modules. It carries no code, no scripts and no URLs to execute: unknown fields are rejected.
 * On any uncertainty the app keeps safe core access and stops new commerce until the configuration is confirmed again.
 */
import { createHash } from 'node:crypto';
import { ENVIRONMENTS, MODULES, PLATFORMS, VISIBILITIES, type ConfigDoc, type ModuleKey, type ModuleRule, type RuleScope, type Visibility } from './visibility-core';

export const MAX_RULES = 500;
export const MAX_LIFETIME_DAYS = 30;
/** After this age without a fresh confirmation the cached configuration is still shown but new commerce stops. */
export const DEFAULT_MAX_AGE_MS = 15 * 60_000;

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const checksumOf = (d: Omit<ConfigDoc, 'checksum'> | ConfigDoc): string => {
  const { checksum: _c, ...body } = d as ConfigDoc; void _c;
  return createHash('sha256').update(canonical(body)).digest('hex');
};
export const seal = (d: Omit<ConfigDoc, 'checksum'>): ConfigDoc => ({ ...d, checksum: checksumOf(d) });

/** The configuration used when nothing trustworthy exists: core access open, every commerce module hidden. */
export const safeDefaultConfig = (env: ConfigDoc['env'], now: Date): ConfigDoc =>
  seal({ schema: 1, version: 0, env, issuedAt: now.toISOString(), effectiveAt: new Date(0).toISOString(), expiresAt: new Date(now.getTime() + 86_400_000).toISOString(), rules: [], kill: null });

const SCOPE_KEYS = ['env', 'country', 'governorate', 'city', 'district', 'vertical', 'service', 'platforms', 'minBuild', 'cohorts'];
const RULE_KEYS = ['id', 'module', 'visibility', 'scope', 'rolloutPercent', 'note'];
const DOC_KEYS = ['schema', 'version', 'env', 'issuedAt', 'effectiveAt', 'expiresAt', 'rules', 'kill', 'rollbackOf', 'checksum'];
const isIso = (s: unknown): s is string => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const lc = (v: string): string => v.trim().toLowerCase();

export type ValidationCode =
  | 'NOT_AN_OBJECT' | 'UNKNOWN_FIELD' | 'SCHEMA_UNSUPPORTED' | 'VERSION_INVALID' | 'ENV_INVALID' | 'DATE_INVALID' | 'LIFETIME_INVALID' | 'RULES_INVALID' | 'TOO_MANY_RULES'
  | 'RULE_ID_INVALID' | 'RULE_ID_DUPLICATE' | 'MODULE_INVALID' | 'VISIBILITY_INVALID' | 'ROLLOUT_INVALID' | 'SCOPE_INVALID' | 'COUNTRY_INVALID' | 'PLATFORM_INVALID' | 'BUILD_INVALID'
  | 'COHORT_INVALID' | 'KILL_INVALID' | 'CONFLICTING_RULES' | 'CHECKSUM_MISSING' | 'CHECKSUM_MISMATCH' | 'CORE_MODULE_CLOSED';
export interface Issue { code: ValidationCode; path: string }

/** Structural validation. Never throws on corrupt input. `requireChecksum` is true for anything received from outside. */
export function validateConfig(raw: unknown, opts: { requireChecksum?: boolean } = {}): { ok: boolean; issues: Issue[]; doc: ConfigDoc | null } {
  const issues: Issue[] = []; const add = (code: ValidationCode, path: string) => issues.push({ code, path });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, issues: [{ code: 'NOT_AN_OBJECT', path: '$' }], doc: null };
  const d = raw as Record<string, unknown>;
  for (const k of Object.keys(d)) if (!DOC_KEYS.includes(k)) add('UNKNOWN_FIELD', `$.${k}`);
  if (d.schema !== 1) add('SCHEMA_UNSUPPORTED', '$.schema');
  if (!Number.isInteger(d.version) || (d.version as number) < 0) add('VERSION_INVALID', '$.version');
  if (!ENVIRONMENTS.includes(d.env as never)) add('ENV_INVALID', '$.env');
  for (const k of ['issuedAt', 'effectiveAt', 'expiresAt']) if (!isIso(d[k])) add('DATE_INVALID', `$.${k}`);
  if (isIso(d.issuedAt) && isIso(d.expiresAt)) {
    const life = Date.parse(d.expiresAt) - Date.parse(d.issuedAt);
    if (life <= 0 || life > MAX_LIFETIME_DAYS * 86_400_000) add('LIFETIME_INVALID', '$.expiresAt');
  }
  if (!Array.isArray(d.rules)) add('RULES_INVALID', '$.rules');
  else {
    if (d.rules.length > MAX_RULES) add('TOO_MANY_RULES', '$.rules');
    const ids = new Set<string>();
    d.rules.slice(0, MAX_RULES).forEach((r, i) => {
      const p = `$.rules[${i}]`;
      if (!r || typeof r !== 'object') { add('RULES_INVALID', p); return; }
      const x = r as Record<string, unknown>;
      for (const k of Object.keys(x)) if (!RULE_KEYS.includes(k)) add('UNKNOWN_FIELD', `${p}.${k}`);
      if (typeof x.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(x.id)) add('RULE_ID_INVALID', `${p}.id`);
      else if (ids.has(x.id)) add('RULE_ID_DUPLICATE', `${p}.id`); else ids.add(x.id);
      if (!MODULES.includes(x.module as never)) add('MODULE_INVALID', `${p}.module`);
      if (!VISIBILITIES.includes(x.visibility as never)) add('VISIBILITY_INVALID', `${p}.visibility`);
      if (x.rolloutPercent !== undefined && !(typeof x.rolloutPercent === 'number' && x.rolloutPercent >= 0 && x.rolloutPercent <= 100)) add('ROLLOUT_INVALID', `${p}.rolloutPercent`);
      const s = x.scope as Record<string, unknown> | undefined;
      if (!s || typeof s !== 'object' || Array.isArray(s)) { add('SCOPE_INVALID', `${p}.scope`); return; }
      for (const k of Object.keys(s)) if (!SCOPE_KEYS.includes(k)) add('UNKNOWN_FIELD', `${p}.scope.${k}`);
      if (s.env !== undefined && !ENVIRONMENTS.includes(s.env as never)) add('ENV_INVALID', `${p}.scope.env`);
      if (s.country !== undefined && !(typeof s.country === 'string' && /^[A-Za-z]{2}$/.test(s.country))) add('COUNTRY_INVALID', `${p}.scope.country`);
      for (const k of ['governorate', 'city', 'district', 'vertical', 'service']) if (s[k] !== undefined && !(typeof s[k] === 'string' && (s[k] as string).trim() && (s[k] as string).length <= 64)) add('SCOPE_INVALID', `${p}.scope.${k}`);
      if (s.platforms !== undefined && !(Array.isArray(s.platforms) && s.platforms.every((q) => PLATFORMS.includes(q as never)))) add('PLATFORM_INVALID', `${p}.scope.platforms`);
      if (s.minBuild !== undefined && !(Number.isInteger(s.minBuild) && (s.minBuild as number) >= 0)) add('BUILD_INVALID', `${p}.scope.minBuild`);
      if (s.cohorts !== undefined && !(Array.isArray(s.cohorts) && s.cohorts.length <= 50 && s.cohorts.every((q) => typeof q === 'string' && /^[a-z0-9_.-]{1,40}$/i.test(q)))) add('COHORT_INVALID', `${p}.scope.cohorts`);
    });
  }
  if (d.kill !== null && d.kill !== undefined) {
    const k = d.kill as { modules?: unknown };
    if (typeof k !== 'object' || !Array.isArray(k.modules) || !k.modules.every((m) => m === '*' || MODULES.includes(m as never))) add('KILL_INVALID', '$.kill');
  }
  if (opts.requireChecksum) {
    if (typeof d.checksum !== 'string') add('CHECKSUM_MISSING', '$.checksum');
    else if (!issues.length && d.checksum !== checksumOf(d as unknown as ConfigDoc)) add('CHECKSUM_MISMATCH', '$.checksum');
  }
  return { ok: issues.length === 0, issues, doc: issues.length === 0 ? (d as unknown as ConfigDoc) : null };
}

const scopeSig = (s: RuleScope): string => canonical({ ...s, country: s.country ? lc(s.country) : undefined, platforms: s.platforms ? [...s.platforms].sort() : undefined, cohorts: s.cohorts ? s.cohorts.map(lc).sort() : undefined });
/** Two rules for the same module with an identical scope but different visibility cannot both be intended. */
export function findConflicts(rules: ModuleRule[]): { a: string; b: string; module: ModuleKey }[] {
  const out: { a: string; b: string; module: ModuleKey }[] = []; const seen = new Map<string, ModuleRule>();
  for (const r of rules) {
    const k = `${r.module}|${scopeSig(r.scope)}`; const o = seen.get(k);
    if (o && o.visibility !== r.visibility) out.push({ a: o.id, b: r.id, module: r.module }); else if (!o) seen.set(k, r);
  }
  return out;
}

/** Stricter checks for a configuration an operator is about to publish: no conflicts, no closing of core access, lifetime and effective time sane. */
export function validateForPublish(raw: unknown, now: Date): { ok: boolean; issues: Issue[]; doc: ConfigDoc | null } {
  const v = validateConfig(raw);
  if (!v.doc) return v;
  const issues = [...v.issues];
  for (const c of findConflicts(v.doc.rules)) issues.push({ code: 'CONFLICTING_RULES', path: `$.rules[${c.a},${c.b}]` });
  v.doc.rules.forEach((r, i) => { if ((['PASSPORT', 'APPOINTMENTS', 'MY_CARE', 'MY_PROVIDERS', 'FAMILY', 'PROFILE'] as string[]).includes(r.module) && (r.visibility === 'HIDDEN' || r.visibility === 'PAUSED') && !r.scope.minBuild) issues.push({ code: 'CORE_MODULE_CLOSED', path: `$.rules[${i}]` }); });
  if (Date.parse(v.doc.expiresAt) <= now.getTime()) issues.push({ code: 'LIFETIME_INVALID', path: '$.expiresAt' });
  return { ok: issues.length === 0, issues, doc: issues.length === 0 ? v.doc : null };
}

export type ConfigStatus = 'FRESH' | 'STALE' | 'MISSING' | 'CORRUPT' | 'EXPIRED' | 'OUT_OF_ORDER' | 'CONFLICT' | 'NOT_YET_EFFECTIVE';
export interface Resolved { status: ConfigStatus; doc: ConfigDoc; confidence: 'CONFIRMED' | 'UNCERTAIN'; usedCache: boolean; reasons: string[] }

/**
 * What the client (and the server when it evaluates for a link) uses right now.
 *  - missing or corrupt with no usable cache -> safe default
 *  - corrupt or out of order or conflicting update -> keep the cached document, UNCERTAIN
 *  - cache past its `expiresAt` -> safe default
 *  - cache older than maxAge -> the cached document stays visible, UNCERTAIN (commerce stops)
 *  - a version lower than the cached one never replaces it; the same version with another checksum is a conflict
 */
export function resolveConfig(i: { incoming?: unknown; cached?: ConfigDoc | null; cachedAt?: Date | null; now: Date; env: ConfigDoc['env']; maxAgeMs?: number }): Resolved {
  const maxAge = i.maxAgeMs ?? DEFAULT_MAX_AGE_MS; const now = i.now.getTime();
  const safe = (status: ConfigStatus, reasons: string[]): Resolved => ({ status, doc: safeDefaultConfig(i.env, i.now), confidence: 'UNCERTAIN', usedCache: false, reasons: [...reasons, 'SAFE_DEFAULT_CORE_OPEN_COMMERCE_STOPPED'] });
  const cacheUsable = (): ConfigDoc | null => {
    const c = i.cached; if (!c) return null;
    if (!validateConfig(c, { requireChecksum: true }).ok) return null;
    if (Date.parse(c.expiresAt) <= now) return null;
    if (c.env !== i.env) return null;
    return c;
  };
  const keep = (status: ConfigStatus, reasons: string[]): Resolved => {
    const c = cacheUsable();
    if (!c) return safe(status, reasons);
    return { status, doc: c, confidence: 'UNCERTAIN', usedCache: true, reasons };
  };
  if (i.incoming === undefined || i.incoming === null) {
    const c = cacheUsable();
    if (!c) return i.cached ? safe(i.cached && Date.parse(i.cached.expiresAt) <= now ? 'EXPIRED' : 'MISSING', ['NO_INCOMING_NO_USABLE_CACHE']) : safe('MISSING', ['NO_INCOMING_NO_CACHE']);
    const age = i.cachedAt ? now - i.cachedAt.getTime() : Infinity;
    return age > maxAge ? { status: 'STALE', doc: c, confidence: 'UNCERTAIN', usedCache: true, reasons: ['CACHE_OLDER_THAN_MAX_AGE'] } : { status: 'FRESH', doc: c, confidence: 'CONFIRMED', usedCache: true, reasons: [] };
  }
  const v = validateConfig(i.incoming, { requireChecksum: true });
  if (!v.doc) return keep('CORRUPT', v.issues.map((x) => `${x.code}@${x.path}`));
  const d = v.doc;
  if (d.env !== i.env) return keep('CORRUPT', ['ENV_MISMATCH']);
  if (Date.parse(d.expiresAt) <= now) return keep('EXPIRED', ['INCOMING_EXPIRED']);
  if (Date.parse(d.effectiveAt) > now) return keep('NOT_YET_EFFECTIVE', ['INCOMING_NOT_EFFECTIVE_YET']);
  const c = cacheUsable();
  if (c) {
    if (d.version < c.version) return { status: 'OUT_OF_ORDER', doc: c, confidence: 'UNCERTAIN', usedCache: true, reasons: [`INCOMING_V${d.version}_BELOW_CACHED_V${c.version}`] };
    if (d.version === c.version && d.checksum !== c.checksum) return { status: 'CONFLICT', doc: c, confidence: 'UNCERTAIN', usedCache: true, reasons: ['SAME_VERSION_DIFFERENT_CONTENT'] };
  }
  if (findConflicts(d.rules).length) return { status: 'CONFLICT', doc: d, confidence: 'UNCERTAIN', usedCache: false, reasons: ['CONFLICTING_RULES_MOST_RESTRICTIVE_APPLIES'] };
  return { status: 'FRESH', doc: d, confidence: 'CONFIRMED', usedCache: false, reasons: [] };
}

export interface ConfigDiff { added: string[]; removed: string[]; changed: { id: string; from: string; to: string }[]; killChanged: boolean; expiryChanged: boolean }
export function diffConfig(a: ConfigDoc | null, b: ConfigDoc): ConfigDiff {
  const ma = new Map((a?.rules ?? []).map((r) => [r.id, r])); const mb = new Map(b.rules.map((r) => [r.id, r]));
  const sig = (r: ModuleRule) => canonical({ module: r.module, visibility: r.visibility, scope: r.scope, p: r.rolloutPercent ?? 100 });
  const changed: ConfigDiff['changed'] = [];
  for (const [id, r] of mb) { const o = ma.get(id); if (o && sig(o) !== sig(r)) changed.push({ id, from: `${o.visibility}@${o.rolloutPercent ?? 100}`, to: `${r.visibility}@${r.rolloutPercent ?? 100}` }); }
  return { added: [...mb.keys()].filter((k) => !ma.has(k)).sort(), removed: [...ma.keys()].filter((k) => !mb.has(k)).sort(), changed: changed.sort((x, y) => x.id.localeCompare(y.id)), killChanged: canonical(a?.kill ?? null) !== canonical(b.kill ?? null), expiryChanged: a?.expiresAt !== b.expiresAt };
}
export type { Visibility };
