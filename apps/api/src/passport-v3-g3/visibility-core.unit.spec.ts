import {
  DECISION_TABLE, MARKET_MODES, MODE_CEILING, MODULES, RANK, VISIBILITIES, bucketOf, directCareAllowed, evaluateAll, evaluateModule, inRollout, recheck,
  type ConfigDoc, type EvalContext, type ModuleRule,
} from './visibility-core';
import { MODES, MODE_TO_STATE } from '../passport-v2-g5/shadow-core';
import { STATES } from '../passport-scale/passport-scale-public';

const ctx = (o: Partial<EvalContext> = {}): EvalContext => ({ env: 'test', country: 'EG', homeMarket: 'EG', governorate: 'cairo', city: 'cairo', district: 'nasr-city', vertical: 'doctor', platform: 'ios', build: 120, cohorts: [], cohortKey: 'k1', internal: false, invited: false, marketMode: 'PUBLIC', confidence: 'CONFIRMED', ...o });
const doc = (rules: ModuleRule[], kill: ConfigDoc['kill'] = null): ConfigDoc => ({ schema: 1, version: 1, env: 'test', issuedAt: '2026-12-19T00:00:00Z', effectiveAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-20T00:00:00Z', rules, kill });
const r = (id: string, visibility: ModuleRule['visibility'], scope: ModuleRule['scope'] = { country: 'EG' }, o: Partial<ModuleRule> = {}): ModuleRule => ({ id, module: 'DISCOVER', visibility, scope, ...o });

describe('s07 decision table', () => {
  it('market modes here equal the V2 modes and every visibility has a row', () => {
    expect([...MARKET_MODES]).toEqual([...MODES]);
    for (const m of MARKET_MODES) expect(STATES).toContain(MODE_TO_STATE[m]);
    expect(DECISION_TABLE.map((d) => d.visibility)).toEqual([...VISIBILITIES]);
  });
  it('ceiling is monotone along the launch ladder', () => {
    const ladder = ['DISABLED', 'INTERNAL', 'INVITE_ONLY', 'CLOSED_BETA', 'SOFT_LAUNCH', 'PUBLIC'] as const;
    for (let i = 1; i < ladder.length; i++) expect(RANK[MODE_CEILING[ladder[i]]]).toBeGreaterThanOrEqual(RANK[MODE_CEILING[ladder[i - 1]]]);
    expect(MODE_CEILING.PAUSED).toBe('PAUSED');
  });
  it('DISABLED and SHADOW forbid commerce even with an ACTIVE rule and a visible teaser; simulated supply never shown', () => {
    for (const mode of ['DISABLED', 'SHADOW'] as const) {
      const d = evaluateModule(doc([r('a', 'ACTIVE')]), 'DISCOVER', ctx({ marketMode: mode }));
      expect(d.visibility).toBe('WAITLIST'); expect(d.nav).toBe('TEASER'); expect(d.allowNewCommerce).toBe(false); expect(d.simulatedSupplyVisible).toBe(false);
    }
  });
  it('visibility never confers entitlement', () => { for (const d of Object.values(evaluateAll(doc([r('a', 'ACTIVE')]), ctx()))) expect(d.entitled).toBe(false); });
});

describe('s07 audience checks, ordering and rollout', () => {
  it('INTERNAL, INVITE_ONLY and BETA require actual audience', () => {
    const d = doc([r('i', 'INTERNAL_TEST'), r('v', 'INVITE_ONLY'), r('b', 'BETA', { country: 'EG', cohorts: ['beta-a'] })]);
    expect(evaluateModule(d, 'DISCOVER', ctx()).visibility).toBe('HIDDEN');
    expect(evaluateModule(d, 'DISCOVER', ctx({ invited: true })).visibility).toBe('INVITE_ONLY');
    expect(evaluateModule(d, 'DISCOVER', ctx({ cohorts: ['beta-a'] })).visibility).toBe('BETA');
    expect(evaluateModule(d, 'DISCOVER', ctx({ internal: true })).visibility).toBe('INVITE_ONLY');
    expect(evaluateModule(doc([r('i', 'INTERNAL_TEST')]), 'DISCOVER', ctx({ internal: true, marketMode: 'INTERNAL' })).allowNewCommerce).toBe(true);
  });
  it('most restrictive wins: a PAUSED or MAINTENANCE restriction beats a wider ACTIVE rule; HIDDEN beats both', () => {
    const base = [r('a', 'ACTIVE')];
    expect(evaluateModule(doc([...base, r('m', 'MAINTENANCE', { country: 'EG', district: 'nasr-city' })]), 'DISCOVER', ctx()).visibility).toBe('MAINTENANCE');
    expect(evaluateModule(doc([...base, r('m', 'MAINTENANCE'), r('p', 'PAUSED')]), 'DISCOVER', ctx()).visibility).toBe('PAUSED');
    expect(evaluateModule(doc([...base, r('h', 'HIDDEN')]), 'DISCOVER', ctx()).visibility).toBe('HIDDEN');
    expect(evaluateModule(doc([...base, r('m', 'MAINTENANCE')]), 'DISCOVER', ctx()).allowNewCommerce).toBe(false);
  });
  it('scope dimensions: country, governorate, city, district, vertical, service, env, platform, min build, cohort', () => {
    const d = doc([r('a', 'ACTIVE', { env: 'test', country: 'EG', governorate: 'cairo', city: 'cairo', district: 'nasr-city', vertical: 'doctor', service: 'consult', platforms: ['ios'], minBuild: 110 })]);
    const ok = ctx({ service: 'consult' });
    expect(evaluateModule(d, 'DISCOVER', ok).visibility).toBe('ACTIVE');
    for (const bad of [{ env: 'prod' }, { country: 'AE', homeMarket: 'AE' }, { governorate: 'giza' }, { city: 'giza' }, { district: 'maadi' }, { vertical: 'lab' }, { service: 'other' }, { platform: 'android' }, { build: 100 }] as Partial<EvalContext>[])
      expect(evaluateModule(d, 'DISCOVER', { ...ok, ...bad }).visibility).not.toBe('ACTIVE');
    expect(evaluateModule(d, 'DISCOVER', { ...ok, build: undefined }).visibility).not.toBe('ACTIVE');
  });
  it('rollout percentage is deterministic, stable across restarts and devices, and only grows', () => {
    const rule = (p: number): ModuleRule => r('roll', 'ACTIVE', { country: 'EG' }, { rolloutPercent: p });
    expect(bucketOf('k1', 'DISCOVER', 'roll')).toBe(bucketOf('k1', 'DISCOVER', 'roll'));
    const keys = Array.from({ length: 2000 }, (_, i) => `person-${i}`);
    const at = (p: number) => new Set(keys.filter((k) => inRollout(k, 'DISCOVER', rule(p))));
    const a = at(10), b = at(30), c = at(100);
    for (const k of a) expect(b.has(k)).toBe(true);
    for (const k of b) expect(c.has(k)).toBe(true);
    expect(a.size).toBeGreaterThan(120); expect(a.size).toBeLessThan(280); expect(c.size).toBe(2000); expect(at(0).size).toBe(0);
    const phone = evaluateModule(doc([rule(30)]), 'DISCOVER', ctx({ cohortKey: 'person-5', platform: 'ios' })).visibility;
    const tablet = evaluateModule(doc([rule(30)]), 'DISCOVER', ctx({ cohortKey: 'person-5', platform: 'android' })).visibility;
    expect(phone).toBe(tablet);
  });
  it('a failed rollout falls back to the next granting rule, then to the safe default', () => {
    const d = doc([r('soon', 'COMING_SOON'), r('act', 'ACTIVE', { country: 'EG' }, { rolloutPercent: 0 })]);
    expect(evaluateModule(d, 'DISCOVER', ctx()).visibility).toBe('COMING_SOON');
    expect(evaluateModule(doc([r('act', 'ACTIVE', { country: 'EG' }, { rolloutPercent: 0 })]), 'DISCOVER', ctx()).visibility).toBe('HIDDEN');
  });
  it('SOFT_LAUNCH exposes only allowed scopes: a country wide ACTIVE rule is not enough', () => {
    expect(evaluateModule(doc([r('a', 'ACTIVE', { country: 'EG' })]), 'DISCOVER', ctx({ marketMode: 'SOFT_LAUNCH' })).visibility).toBe('COMING_SOON');
    expect(evaluateModule(doc([r('a', 'ACTIVE', { country: 'EG', district: 'nasr-city' })]), 'DISCOVER', ctx({ marketMode: 'SOFT_LAUNCH' })).visibility).toBe('ACTIVE');
  });
});

describe('s07 safety: kill switch, cross-market, core access, uncertainty, direct care', () => {
  it('kill switch stops commerce modules at once, never core access', () => {
    const d = doc([r('a', 'ACTIVE'), { id: 'p', module: 'PASSPORT', visibility: 'ACTIVE', scope: {} }], { modules: ['*'] });
    expect(evaluateModule(d, 'DISCOVER', ctx()).visibility).toBe('PAUSED'); expect(evaluateModule(d, 'DISCOVER', ctx()).allowNewCommerce).toBe(false);
    for (const m of ['PASSPORT', 'APPOINTMENTS', 'MY_CARE', 'MY_PROVIDERS', 'FAMILY', 'PROFILE'] as const) expect(evaluateModule(d, m, ctx()).visibility).toBe('ACTIVE');
  });
  it('core modules cannot be hidden or paused by a rule: they degrade to read only', () => {
    const d = doc([{ id: 'x', module: 'MY_CARE', visibility: 'PAUSED', scope: {} }]);
    const e = evaluateModule(d, 'MY_CARE', ctx()); expect(e.visibility).toBe('MAINTENANCE'); expect(e.reasons).toContain('CORE_ACCESS_PRESERVED'); expect(e.obligationsOpen).toBe(true);
  });
  it('cross-market discovery is denied', () => {
    const d = doc([r('a', 'ACTIVE', {})]);
    const e = evaluateModule(d, 'DISCOVER', ctx({ country: 'AE', homeMarket: 'EG' })); expect(e.visibility).toBe('HIDDEN'); expect(e.reasons).toContain('CROSS_MARKET_DENIED');
  });
  it('uncertain configuration stops commerce but keeps visibility and core', () => {
    const d = doc([r('a', 'ACTIVE', { country: 'EG', district: 'nasr-city' })]);
    const e = evaluateModule(d, 'DISCOVER', ctx({ confidence: 'UNCERTAIN' })); expect(e.visibility).toBe('ACTIVE'); expect(e.allowNewCommerce).toBe(false); expect(e.reasons).toContain('CONFIG_UNCERTAIN_COMMERCE_STOPPED');
    expect(evaluateModule(null, 'PASSPORT', ctx({ confidence: 'UNCERTAIN' })).visibility).toBe('ACTIVE');
    expect(evaluateModule(null, 'DISCOVER', ctx()).visibility).toBe('HIDDEN');
  });
  it('direct services are independent of Marketplace restrictions', () => {
    expect(directCareAllowed().allowed).toBe(true);
    expect(directCareAllowed({ providerSuspended: true }).allowed).toBe(false);
    const killed = doc([], { modules: ['*'] });
    expect(evaluateModule(killed, 'APPOINTMENTS', ctx()).visibility).toBe('ACTIVE');
  });
  it('every sensitive action is rechecked on the server, a link never performs commerce, obligations stay open', () => {
    const d = doc([r('a', 'ACTIVE', { country: 'EG', district: 'nasr-city' })]);
    expect(recheck(d, 'DISCOVER', 'PAY', ctx()).allowed).toBe(true);
    expect(recheck(d, 'DISCOVER', 'PAY', ctx({ district: 'maadi' })).allowed).toBe(false);
    const paused = doc([r('p', 'PAUSED')]);
    expect(recheck(paused, 'DISCOVER', 'START_BOOKING', ctx()).allowed).toBe(false);
    for (const a of ['RESCHEDULE_EXISTING', 'REFUND', 'VIEW_RESULT', 'COMPLAINT'] as const) expect(recheck(paused, 'DISCOVER', a, ctx()).allowed).toBe(true);
    expect(recheck(paused, 'DISCOVER', 'OPEN_LINK', ctx()).reason).toBe('MODULE_NOT_VISIBLE_SAFE_FALLBACK');
    expect(MODULES).toContain('PAY');
  });
});
