import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLAG_ALIASES, FLAG_CATALOGUE, RENAMED_FLAG_KEYS, canonicalFlagKey, flagKeyNames, isLegacyFlagKey, wireFlagKey } from './flag-catalogue';
import { FlagsService } from './flags.service';
import { evaluateFlag } from './flag-evaluator';

/** The 60 keys that were kiorex.* before the rename (pinned: adding or dropping one is a deliberate edit of this list AND of the alias map). */
const OLD_KEYS = [
  'kiorex.ai_navigation',
  'kiorex.category.nursing',
  'kiorex.category.physiotherapy',
  'kiorex.comms_ingress',
  'kiorex.comms_web_push',
  'kiorex.continuity',
  'kiorex.diagnostic_wallet',
  'kiorex.enterprise_onboarding',
  'kiorex.family_accounts',
  'kiorex.health_passport',
  'kiorex.home_visits',
  'kiorex.identity_relationships',
  'kiorex.insurance_control_center',
  'kiorex.lab_bookings',
  'kiorex.lab_compare',
  'kiorex.lab_identity_events',
  'kiorex.lab_order_intake',
  'kiorex.lab_orders',
  'kiorex.marketplace',
  'kiorex.onboarding_ai_consultant',
  'kiorex.onboarding_document_intelligence',
  'kiorex.onboarding_kpis',
  'kiorex.onboarding_whatsapp',
  'kiorex.patient_acquisition_activation',
  'kiorex.patient_care_hub',
  'kiorex.patient_feedback',
  'kiorex.patient_insurance',
  'kiorex.patient_plan_acceptance',
  'kiorex.patient_reliability',
  'kiorex.pay_deposits',
  'kiorex.pharmacy_orders',
  'kiorex.professional_calendar',
  'kiorex.professional_profiles',
  'kiorex.professional_workspace',
  'kiorex.provider_applicant_portal',
  'kiorex.provider_ops_center',
  'kiorex.provider_provisioning',
  'kiorex.provider_success',
  'kiorex.provider_success_nudges',
  'kiorex.radiology_bookings',
  'kiorex.record_vault',
  'kiorex.reliability_deposit_rule',
  'kiorex.resolution_center',
  'kiorex.revenue_advisor_ai',
  'kiorex.revenue_assurance',
  'kiorex.review_ai_moderation',
  'kiorex.reviews',
  'kiorex.sponsored_listings',
  'kiorex.surgical_care',
  'kiorex.surgical_travel',
  'kiorex.survey_page',
  'kiorex.telemedicine',
  'kiorex.valued_patient_badge',
  'kiorex.vertical_events',
  'kiorex.vertical_grant_verify',
  'kiorex.visit_tracking',
  'kiorex.wallet_ocr',
  'kiorex.whatsapp_ai_assistant',
  'kiorex.whatsapp_booking',
  'kiorex.workflow_automation',
];

describe('Kiorly flag-key rename (kiorex.* -> kiorly.*, additive alias)', () => {
  it('every old key maps to exactly one new key, one to one, and nothing else is aliased', () => {
    const prefixAliases = Object.entries(FLAG_ALIASES).filter(([old]) => !(old in RENAMED_FLAG_KEYS));
    expect(prefixAliases.map(([old]) => old).sort()).toEqual([...OLD_KEYS].sort());
    const targets = Object.values(FLAG_ALIASES);
    expect(new Set(targets).size).toBe(OLD_KEYS.length + Object.keys(RENAMED_FLAG_KEYS).length); // injective: no two old keys share a new key
    for (const [old, now] of prefixAliases) {
      expect(old.startsWith('kiorex.')).toBe(true);
      expect(now).toBe(old.replace(/^kiorex\./, 'kiorly.'));
    }
  });

  it('the catalogue stores the new key only; the old name is an alias that never shadows a catalogue key', () => {
    const keys = new Set(FLAG_CATALOGUE.map((f) => f.key));
    expect(FLAG_CATALOGUE.filter((f) => f.key.startsWith('kiorex.'))).toEqual([]);
    for (const [old, now] of Object.entries(FLAG_ALIASES)) {
      expect(keys.has(now)).toBe(true);
      expect(keys.has(old)).toBe(false);
      expect(isLegacyFlagKey(old)).toBe(true);
      expect(isLegacyFlagKey(now)).toBe(false);
      expect(canonicalFlagKey(old)).toBe(now);
      expect(canonicalFlagKey(now)).toBe(now);
      expect(flagKeyNames(old)).toEqual([now, old]);
    }
    expect(canonicalFlagKey('clinic.home_visits')).toBe('clinic.home_visits');
    for (const f of FLAG_CATALOGUE) for (const dep of f.dependsOn) expect(dep.startsWith('kiorex.')).toBe(false);
  });

  it('the two migrations copy exactly the aliased keys (SQL maps == alias map) and never update or delete', () => {
    const read = (n: string) => readFileSync(join(__dirname, '../../prisma/migrations', n, 'migration.sql'), 'utf8');
    const sql1 = read('20271216090000_flag_keys_kiorly_additive');
    const sql2 = read('20271231100000_flag_keys_kiorly_additive_2');
    const pairsOf = (sql: string) => [...sql.matchAll(/\('([a-z_0-9.]+)','([a-z_0-9.]+)'\)/g)].map((m) => [m[1], m[2]] as [string, string]);
    expect(Object.fromEntries(pairsOf(sql1))).toEqual(Object.fromEntries(Object.entries(FLAG_ALIASES).filter(([old]) => !(old in RENAMED_FLAG_KEYS))));
    expect(pairsOf(sql1).length).toBe(OLD_KEYS.length);
    expect(Object.fromEntries(pairsOf(sql2))).toEqual(RENAMED_FLAG_KEYS);
    for (const sql of [sql1, sql2]) expect(sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE)\b|DROP\s+(?!TABLE "_flag_rename")/i);
  });

  it('the four keys renamed outside the kiorex. prefix keep exactly the old key state (rename, never a flip)', () => {
    const baseline = JSON.parse(readFileSync(join(__dirname, 'flag-rename.baseline.json'), 'utf8')) as Array<{ flag: string; class: string; scopes: string[]; launchLocked: boolean; moneyPath: boolean; gateIds: string[]; dependsOn: string[] }>;
    const now = new Map(FLAG_CATALOGUE.map((f) => [f.key, f]));
    for (const [old, neu] of Object.entries(RENAMED_FLAG_KEYS)) {
      const b = baseline.find((x) => x.flag === old)!;
      const f = now.get(neu)!;
      expect(b).toBeDefined();
      expect(now.has(old)).toBe(false);
      expect({ class: f.class, scopes: f.scopes, launchLocked: !!f.launchLocked, moneyPath: !!f.moneyPath, gateIds: f.gateIds ?? [], dependsOn: f.dependsOn })
        .toEqual({ class: b.class, scopes: b.scopes, launchLocked: b.launchLocked, moneyPath: b.moneyPath, gateIds: b.gateIds, dependsOn: b.dependsOn.map(canonicalFlagKey) });
      // an OFF recorded under the old key is the same decision under the new key
      const m = new Map([[neu, { key: neu, class: f.class, scopes: f.scopes, dependsOn: [], launchLocked: !!f.launchLocked, gateSatisfied: !f.launchLocked, values: { markets: {}, orgs: {}, global: 'OFF' } } as never]]);
      expect(evaluateFlag(m, canonicalFlagKey(old), {}).effective).toBe(false);
      expect(canonicalFlagKey(old)).toBe(neu);
    }
  });

  // ── state preservation: the legacy row is read through the alias exactly like the new row would be ──
  const row = (flagKey: string, scope: string, scopeId: string, value: string) => ({ flagKey, scope, scopeId, value });
  const snapshotOf = (rows: ReturnType<typeof row>[], locked = false, gates = false) => {
    const f = { key: 'kiorly.home_visits', class: 'MODULE', scopes: ['GLOBAL', 'MARKET', 'ORG'], dependsOn: [] as string[], launchLocked: locked, gateSatisfied: !locked || gates, values: { markets: {} as Record<string, 'OFF'>, orgs: {} as Record<string, 'OFF'>, global: undefined as 'OFF' | undefined } };
    for (const v of FlagsService.mergeLegacy(rows).filter((r) => r.value === 'OFF')) {
      if (v.scope === 'GLOBAL') f.values.global = 'OFF'; else if (v.scope === 'MARKET') f.values.markets[v.scopeId] = 'OFF'; else f.values.orgs[v.scopeId] = 'OFF';
    }
    return new Map([[f.key, f as never]]);
  };

  it('an OFF stored only under the legacy key is still OFF under the new key (mid-deploy, before the copy has run)', () => {
    const m = snapshotOf([row('kiorex.home_visits', 'GLOBAL', '', 'OFF'), row('kiorex.home_visits', 'MARKET', 'SA', 'OFF')]);
    expect(evaluateFlag(m, canonicalFlagKey('kiorex.home_visits'), {}).effective).toBe(false);
    expect(evaluateFlag(m, 'kiorly.home_visits', { market: 'SA' }).effective).toBe(false);
  });

  it('after the copy both names carry the same value, and a new-key row (even an explicit ON) beats the legacy row', () => {
    const copied = [row('kiorex.home_visits', 'GLOBAL', '', 'OFF'), row('kiorly.home_visits', 'GLOBAL', '', 'OFF')];
    expect(FlagsService.mergeLegacy(copied)).toHaveLength(1);
    const reenabled = [row('kiorex.home_visits', 'GLOBAL', '', 'OFF'), row('kiorly.home_visits', 'GLOBAL', '', 'ON')];
    expect(FlagsService.mergeLegacy(reenabled)).toEqual([row('kiorly.home_visits', 'GLOBAL', '', 'ON')]);
    expect(FlagsService.mergeLegacy([...reenabled].reverse())).toEqual([row('kiorly.home_visits', 'GLOBAL', '', 'ON')]);
    expect(evaluateFlag(snapshotOf(reenabled), 'kiorly.home_visits', {}).effective).toBe(true);
  });

  it('a launch-locked flag stays OFF without gate evidence, whichever name is read and whichever rows exist', () => {
    for (const rows of [[], [row('kiorex.home_visits', 'GLOBAL', '', 'ON')], [row('kiorly.home_visits', 'GLOBAL', '', 'ON')]]) {
      const m = snapshotOf(rows, true, false);
      for (const k of ['kiorex.home_visits', 'kiorly.home_visits']) {
        const r = evaluateFlag(m, canonicalFlagKey(k), {});
        expect(r.effective).toBe(false);
        expect(r.reason).toBe('AWAITING_GATE');
      }
    }
  });

  it('no flag changed class, scope, lock, money-path, gate ids, product or dependencies in the rename (baseline taken from the catalogue before it)', () => {
    const baseline = JSON.parse(readFileSync(join(__dirname, 'flag-rename.baseline.json'), 'utf8')) as Array<{ flag: string; product: string; class: string; scopes: string[]; dependsOn: string[]; launchLocked: boolean; moneyPath: boolean; gateIds: string[] }>;
    expect(FLAG_CATALOGUE).toHaveLength(baseline.length);
    const now = new Map(FLAG_CATALOGUE.map((f) => [f.key, f]));
    let locked = 0;
    for (const b of baseline) {
      const f = now.get(canonicalFlagKey(b.flag))!;
      expect(f).toBeDefined();
      expect({ product: f.product, class: f.class, scopes: f.scopes, dependsOn: f.dependsOn, launchLocked: !!f.launchLocked, moneyPath: !!f.moneyPath, gateIds: f.gateIds ?? [] })
        .toEqual({ product: b.product, class: b.class, scopes: b.scopes, dependsOn: b.dependsOn.map(canonicalFlagKey), launchLocked: b.launchLocked, moneyPath: b.moneyPath, gateIds: b.gateIds });
      if (b.launchLocked) locked++;
    }
    expect(locked).toBe(baseline.filter((b) => b.launchLocked).length);
  });

  it('products still read the legacy names on the wire by default (live Clinic ships the old contracts catalogue); FLAG_WIRE_KEY_NAMES=kiorly switches', () => {
    for (const [old, now] of Object.entries(FLAG_ALIASES)) {
      expect(wireFlagKey(now, undefined)).toBe(old);
      expect(wireFlagKey(now, 'kiorly')).toBe(now);
    }
    expect(wireFlagKey('clinic.home_visits', undefined)).toBe('clinic.home_visits');
  });
});
