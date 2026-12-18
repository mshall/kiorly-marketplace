/**
 * PASSPORT V3 section 07: preview before publish. PURE.
 * A candidate configuration is evaluated against a SYNTHETIC population (never real patients) and the named synthetic personas; the operator sees the impacted audience count,
 * the version diff, whether a second approver is required, and the rollback target, before anything is published.
 */
import { diffConfig, MAX_LIFETIME_DAYS, type ConfigDiff } from './config-core';
import { evaluateAll, MODULES, RANK, type ConfigDoc, type Decision, type EvalContext, type MarketMode, type ModuleKey, type Visibility } from './visibility-core';

export interface Persona { name: string; ctx: EvalContext; synthetic: true }
function mulberry32(a: number): () => number { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Market mode per country and vertical, as the V2 launch scopes would resolve it. In TEST this is the Egyptian overlay fixture of section 08. */
export type ModeResolver = (country: string, vertical?: string, district?: string) => MarketMode;

const GOV: Record<string, { gov: string; city: string; districts: string[] }> = { EG: { gov: 'cairo', city: 'cairo', districts: ['nasr-city', 'maadi', 'heliopolis'] }, SA: { gov: 'riyadh', city: 'riyadh', districts: ['olaya'] }, AE: { gov: 'dubai', city: 'dubai', districts: ['marina'] } };
const VERTICALS = ['doctor', 'dental', 'lab', 'imaging', 'pharmacy', 'nursing'];

/** Deterministic: the same seed and size always give the same people (and so the same impacted counts). Nobody here is real. */
export function syntheticPopulation(seed: number, n: number, env: EvalContext['env'], modeOf: ModeResolver): EvalContext[] {
  const rnd = mulberry32(seed); const out: EvalContext[] = [];
  for (let i = 0; i < n; i++) {
    const r = rnd(); const country = r < 0.8 ? 'EG' : r < 0.9 ? 'SA' : 'AE'; const g = GOV[country];
    const district = g.districts[Math.floor(rnd() * g.districts.length)]; const vertical = VERTICALS[Math.floor(rnd() * VERTICALS.length)];
    const platform = (['ios', 'android', 'web'] as const)[Math.floor(rnd() * 3)];
    out.push({
      env, country, homeMarket: country, governorate: g.gov, city: g.city, district, vertical, platform, build: 100 + Math.floor(rnd() * 40),
      cohorts: rnd() < 0.1 ? ['beta-a'] : rnd() < 0.2 ? ['early'] : [], cohortKey: `synthetic-${seed}-${i}`, internal: rnd() < 0.01, invited: rnd() < 0.05,
      marketMode: modeOf(country, vertical, district), confidence: 'CONFIRMED',
    });
  }
  return out;
}

export const fixturePersonas = (env: EvalContext['env'], modeOf: ModeResolver): Persona[] => {
  const p = (name: string, o: Partial<EvalContext>): Persona => {
    const c: EvalContext = { env, country: 'EG', homeMarket: 'EG', governorate: 'cairo', city: 'cairo', district: 'nasr-city', vertical: 'doctor', platform: 'ios', build: 120, cohorts: [], cohortKey: `persona-${name}`, internal: false, invited: false, marketMode: 'DISABLED', confidence: 'CONFIRMED', ...o };
    c.marketMode = o.marketMode ?? modeOf(c.country, c.vertical, c.district);
    return { name, ctx: c, synthetic: true };
  };
  return [
    p('new-independent-user', {}), p('invited-patient', { invited: true }), p('beta-cohort-android', { platform: 'android', cohorts: ['beta-a'] }), p('internal-tester', { internal: true }),
    p('old-build', { build: 90 }), p('second-district', { district: 'maadi' }), p('lab-invite-only-invited', { vertical: 'lab', invited: true }), p('imaging-not-invited', { vertical: 'imaging' }),
    p('uae-patient', { country: 'AE', homeMarket: 'AE', governorate: 'dubai', city: 'dubai', district: 'marina' }), p('saudi-patient', { country: 'SA', homeMarket: 'SA', governorate: 'riyadh', city: 'riyadh', district: 'olaya' }),
    p('traveller-egypt-patient-in-uae', { country: 'AE', homeMarket: 'EG', governorate: 'dubai', city: 'dubai', district: 'marina' }),
  ];
};

const exposure = (v: Visibility): number => (v === 'PAUSED' ? 0 : RANK[v]);
const key = (d: Decision) => `${d.visibility}|${d.allowNewCommerce ? 'C' : '-'}`;
export interface ModuleImpact { module: ModuleKey; before: Record<string, number>; after: Record<string, number>; changed: number; widened: number; narrowed: number }
export interface PreviewResult {
  population: number; impactedPeople: number; byModule: ModuleImpact[]; diff: ConfigDiff;
  personas: { name: string; before: Record<ModuleKey, Pick<Decision, 'visibility' | 'allowNewCommerce'>>; after: Record<ModuleKey, Pick<Decision, 'visibility' | 'allowNewCommerce' | 'reasons'>> }[];
  needsSecondApprover: boolean; approvalReasons: string[]; errors: string[]; warnings: string[]; rollbackTarget: number | null;
}
const short = (d: Decision) => ({ visibility: d.visibility, allowNewCommerce: d.allowNewCommerce });

export function previewConfig(i: { current: ConfigDoc | null; candidate: ConfigDoc; population: EvalContext[]; personas: Persona[]; now: Date; owner?: string; reason?: string }): PreviewResult {
  const errors: string[] = []; const warnings: string[] = []; const approvalReasons: string[] = [];
  if (!i.owner?.trim()) errors.push('OWNER_REQUIRED');
  if (!i.reason?.trim() || i.reason.trim().length < 10) errors.push('REASON_REQUIRED_MIN_10_CHARS');
  if (Date.parse(i.candidate.effectiveAt) < i.now.getTime() - 60_000) errors.push('EFFECTIVE_TIME_IN_THE_PAST');
  if (Date.parse(i.candidate.expiresAt) - Date.parse(i.candidate.effectiveAt) > MAX_LIFETIME_DAYS * 86_400_000) errors.push('EXPIRY_TOO_FAR');
  if (i.current && i.candidate.version <= i.current.version) errors.push('VERSION_MUST_INCREASE');
  const impact = new Map<ModuleKey, ModuleImpact>(MODULES.map((m) => [m, { module: m, before: {}, after: {}, changed: 0, widened: 0, narrowed: 0 }]));
  const impacted = new Set<number>();
  i.population.forEach((c, idx) => {
    const a = evaluateAll(i.current, c); const b = evaluateAll(i.candidate, c);
    for (const m of MODULES) {
      const im = impact.get(m)!; const ka = key(a[m]); const kb = key(b[m]);
      im.before[ka] = (im.before[ka] ?? 0) + 1; im.after[kb] = (im.after[kb] ?? 0) + 1;
      if (ka !== kb) { im.changed++; impacted.add(idx); if (exposure(b[m].visibility) > exposure(a[m].visibility) || (!a[m].allowNewCommerce && b[m].allowNewCommerce)) im.widened++; else im.narrowed++; }
    }
  });
  const byModule = [...impact.values()];
  const widened = byModule.reduce((n, m) => n + m.widened, 0);
  if (widened > 0) approvalReasons.push(`WIDENS_EXPOSURE_FOR_${widened}_MODULE_DECISIONS`);
  const diff = diffConfig(i.current, i.candidate);
  const lifted = diff.killChanged && !!i.current?.kill && !i.candidate.kill; if (lifted) approvalReasons.push('KILL_SWITCH_RELEASE');
  if (i.candidate.rollbackOf) warnings.push(`ROLLBACK_OF_V${i.candidate.rollbackOf}`);
  if (byModule.some((m) => m.changed > 0 && m.narrowed > 0 && m.widened === 0)) warnings.push('NARROWING_ONLY_NO_SECOND_APPROVER_NEEDED');
  const personas = i.personas.map((p) => {
    const a = evaluateAll(i.current, p.ctx); const b = evaluateAll(i.candidate, p.ctx);
    return { name: p.name, before: Object.fromEntries(MODULES.map((m) => [m, short(a[m])])) as never, after: Object.fromEntries(MODULES.map((m) => [m, { ...short(b[m]), reasons: b[m].reasons }])) as never };
  });
  return { population: i.population.length, impactedPeople: impacted.size, byModule, diff, personas, needsSecondApprover: approvalReasons.length > 0, approvalReasons, errors, warnings, rollbackTarget: i.current?.version ?? null };
}
export type { Visibility };
