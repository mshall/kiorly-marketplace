import { FLAG_CATALOGUE as CONTRACT_FLAGS, FLAGS, GROWTH_CONFIG_KINDS_WITH_SCHEMA, validateGrowthConfig } from '@kiorly/contracts';
import { FLAG_CATALOGUE, canonicalFlagKey } from '../control-plane/flag-catalogue';
import { CORPORATE_POLICY_DEFAULTS } from './corporate/corporate-config';
import { FRAUD_RULES_DEFAULTS } from './fraud/fraud-config';
import { SEO_AUTOMATION_DEFAULTS } from './seo-automation/seo-automation-config';
import { DEFAULT_RETENTION, GROWTH_DEFAULT_MARKET, GROWTH_DEFAULT_PAYLOADS, GROWTH_FLAG, GROWTH_LAUNCH_LOCKED_FLAGS } from './growth-public';

describe('growth PROPOSED_DEFAULT configuration', () => {
  // Kinds whose shipped defaults live with their own module (contracts 1.13.0 added their schemas); MARKET_PROFILE has no default by design (per-market rows; the registry code fallback answers).
  const OWN_DEFAULTS: Record<string, unknown> = { FRAUD_RULES: FRAUD_RULES_DEFAULTS(), SEO_AUTOMATION: SEO_AUTOMATION_DEFAULTS(), CORPORATE_POLICY: CORPORATE_POLICY_DEFAULTS() };
  it.each(GROWTH_CONFIG_KINDS_WITH_SCHEMA.filter((k) => k !== 'MARKET_PROFILE'))('%s default payload validates against the contracts JSON Schema', (kind) => {
    const payload = OWN_DEFAULTS[kind] ?? GROWTH_DEFAULT_PAYLOADS[kind];
    expect(payload).toBeDefined();
    expect(validateGrowthConfig(kind, payload)).toMatchObject({ valid: true });
  });
  it('attribution defaults are the documented ones (30 d provider window, 7 d campaign, PROVIDER_FIRST, 1000 ms dwell, 25/13 month retention)', () => {
    expect(GROWTH_DEFAULT_PAYLOADS.ATTRIBUTION_POLICY).toMatchObject({ providerTouchWindowDays: 30, campaignClickWindowDays: 7, precedence: 'PROVIDER_FIRST', minDwellMsForProviderTouch: 1000, newPatientLookbackMonths: 24, allowOfflineEvidence: false });
    expect(DEFAULT_RETENTION).toEqual({ linkedMonths: GROWTH_DEFAULT_PAYLOADS.ATTRIBUTION_POLICY!.touchEvidenceRetentionMonths, unlinkedMonths: GROWTH_DEFAULT_PAYLOADS.ATTRIBUTION_POLICY!.unlinkedTouchRetentionMonths });
  });
  it('the market default is a column default, and the market payload carries no secret value', () => {
    expect(GROWTH_DEFAULT_MARKET).toBe('EG');
    expect(JSON.stringify(GROWTH_DEFAULT_PAYLOADS.MARKET_GROWTH)).not.toMatch(/secret|token|password/i);
  });
});

describe('growth flags are registered (ADR-023/024/025)', () => {
  const mine = new Map(FLAG_CATALOGUE.map((f) => [f.key, f]));
  it('every GROWTH_FLAG key is in the Kiorly catalogue and in @kiorly/contracts with the same product and class', () => {
    for (const key of Object.values(GROWTH_FLAG)) {
      const m = mine.get(key); const c = (CONTRACT_FLAGS as readonly any[]).find((x) => canonicalFlagKey(x.key) === key);
      expect(m).toBeDefined(); expect(c).toBeDefined();
      expect(m!.product).toBe(c.product);
      expect(m!.launchLocked === true).toBe(c.launchLocked);
      expect(m!.scopes.map((s) => s.toLowerCase())).toEqual(c.scopes);
      expect(m!.dependsOn).toEqual((c.dependsOn as string[]).map(canonicalFlagKey)); // contracts still publish the legacy kiorex.* names
      // prose follows the one brand (#296); the published contract text still says the retired name until contracts is re-released
      expect(m!.whenOff.replace(/Kiorex/g, 'Kiorly')).toBe(String(c.whenOff).replace(/Kiorex/g, 'Kiorly')); // normalised on both sides: only the brand word may differ
    }
    expect(GROWTH_FLAG.ATTRIBUTION).toBe(FLAGS.GROWTH_ATTRIBUTION);
  });
  it('only the counsel-gated flags are launch-locked; everything else ships ON', () => {
    const locked = Object.values(GROWTH_FLAG).filter((k) => mine.get(k)!.launchLocked);
    expect([...locked].sort()).toEqual([...GROWTH_LAUNCH_LOCKED_FLAGS].sort());
    expect(locked).toEqual(expect.arrayContaining(['growth.analytics_visitor', 'growth.marketing_messaging', 'growth.patient_referral', 'growth.rewards', 'kiorly.whatsapp_ai_assistant']));
    for (const k of locked) expect(mine.get(k)!.gateHint).toContain('NEEDS_HUMAN');
  });
  it('rewards is a money-path flag (two-person OFF); no safety control is a growth flag', () => {
    expect(mine.get('growth.rewards')!.moneyPath).toBe(true);
    for (const k of Object.values(GROWTH_FLAG)) expect(k).not.toMatch(/safety|emergency|sos|critical/);
  });
});
