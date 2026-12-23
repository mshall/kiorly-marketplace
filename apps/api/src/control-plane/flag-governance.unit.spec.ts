/**
 * D-34 flag registry tests (closure-32 S19 / S26, directive 19 Dec 2026):
 *  - the 24 live-unlisted flags of S19 §1.5 are registered and carry explicit governance metadata;
 *  - every catalogue flag resolves owner, purpose, classification, lifecycle, default, dependencies and cleanup criteria;
 *  - the governance audit fails on unregistered, ownerless, incomplete, mismatched or stale records;
 *  - a source discovery guard fails when a flag key used with the flag service is not in FLAG_CATALOGUE;
 *  - the register is read-only metadata: evaluation, launch locks, dependencies and any-OFF-wins are unchanged.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { API_SRC, PLATFORM_PREFIX, PLATFORM_SRC, walkVirtual } from '../../test/platform-src';
import { FLAG_CATALOGUE } from '@kiorly/platform/control-plane/flag-catalogue';
import type { FlagDef } from '@kiorly/platform/control-plane/flag-catalogue';
import { evaluateFlag, SnapshotFlag } from '@kiorly/platform/control-plane/flag-evaluator';
import {
  DEFAULT_CLEANUP_BY_CLASS,
  DEFAULT_REVIEW_BY,
  FLAG_GOVERNANCE,
  S19_UNREGISTERED_FLAG_KEYS,
  auditFlagGovernance,
  buildFlagRegister,
  defaultBehaviorOf,
  flagGovernanceOf,
  isIsoDate,
} from '@kiorly/platform/control-plane/flag-governance';
import type { FlagGovernanceRecord } from '@kiorly/platform/control-plane/flag-governance';

const TODAY = '2026-12-19';
const byKey = new Map(FLAG_CATALOGUE.map((d) => [d.key, d]));
const def = (key: string): FlagDef => {
  const d = byKey.get(key);
  if (!d) throw new Error(`catalogue is missing ${key}`);
  return d;
};

/** The exact S19 §1.5 list, duplicated here on purpose so a silent edit of the register cannot shrink the evidence baseline. */
const S19_EXPECTED = [
  'kiorly.onboarding_kpis', 'kiorly.provider_success',
  'control_center.exception_feed_v1', 'growth.cross_product', 'kiorly.continuity', 'kiorly.diagnostic_wallet', 'kiorly.enterprise_onboarding',
  'kiorly.identity_relationships', 'kiorly.lab_compare', 'kiorly.lab_order_intake', 'kiorly.lab_orders', 'kiorly.patient_care_hub',
  'kiorly.professional_calendar', 'kiorly.professional_profiles', 'kiorly.professional_workspace', 'kiorly.provider_ops_center',
  'kiorly.provider_provisioning', 'kiorly.provider_success_nudges', 'kiorly.radiology_bookings', 'kiorly.resolution_center',
  'kiorly.revenue_advisor_ai', 'kiorly.revenue_assurance', 'kiorly.wallet_ocr', 'kiorly.workflow_automation',
];

describe('D-34 flag governance register (closure-32 S19)', () => {
  it('keeps the S19 evidence baseline of 24 live-unlisted flags and registers every one of them with explicit metadata', () => {
    expect(S19_UNREGISTERED_FLAG_KEYS).toHaveLength(24);
    expect([...S19_UNREGISTERED_FLAG_KEYS].sort()).toEqual([...S19_EXPECTED].sort());
    expect(new Set(S19_UNREGISTERED_FLAG_KEYS).size).toBe(24);
    for (const key of S19_EXPECTED) {
      const d = def(key); // registered in FLAG_CATALOGUE
      const r = flagGovernanceOf(d);
      expect(r.source).toBe('explicit');
      expect(r.owner.trim()).not.toBe('');
      expect(r.owner).toBe('Platform / marketplace team'); // product `kiorex` is owned by the Marketplace console
      expect(r.purpose.trim()).not.toBe('');
      expect(r.purpose).not.toBe(d.key);
      expect(r.cleanupCriteria.trim()).not.toBe('');
      expect(r.classification).toBe(d.class);
      expect(r.dependsOn).toEqual(d.dependsOn);
      expect(r.scopes).toEqual(d.scopes);
      expect(r.launchLocked).toBe(!!d.launchLocked);
      // lifecycle mirrors the launch lock: 2 enabled MODULE flags, 22 LAUNCH_GATED
      expect(r.lifecycle).toBe(d.launchLocked ? 'LAUNCH_GATED' : 'ACTIVE');
      expect(r.defaultBehavior).toBe(defaultBehaviorOf(d));
      expect(isIsoDate(r.reviewBy)).toBe(true);
      expect(r.reviewBy >= TODAY).toBe(true);
    }
    expect(S19_EXPECTED.filter((k) => def(k).launchLocked)).toHaveLength(22);
    expect(S19_EXPECTED.filter((k) => !def(k).launchLocked).sort()).toEqual(['kiorly.onboarding_kpis', 'kiorly.provider_success']);
    expect(FLAG_GOVERNANCE['kiorly.onboarding_kpis'].defaultBehavior).toBe('ON');
    expect(FLAG_GOVERNANCE['kiorly.wallet_ocr'].defaultBehavior).toBe('OFF_UNTIL_GATE');
  });

  it('builds one deterministic register for the whole catalogue and the audit is clean on 19 Dec 2026', () => {
    const rows = buildFlagRegister(FLAG_CATALOGUE);
    const uniqueKeys = [...new Set(FLAG_CATALOGUE.filter((d) => !d.key.includes('<')).map((d) => d.key))];
    expect(rows.map((r) => r.key)).toEqual([...rows.map((r) => r.key)].sort());
    expect(rows.filter((r) => !r.key.includes('<')).map((r) => r.key)).toEqual(uniqueKeys.sort());
    expect(rows.filter((r) => r.source === 'explicit').map((r) => r.key).sort()).toEqual([...S19_EXPECTED].sort());
    for (const r of rows) {
      expect(r.owner.trim()).not.toBe('');
      expect(r.purpose.trim()).not.toBe('');
      expect(r.purpose).not.toBe(r.key);
      expect(r.cleanupCriteria.trim()).not.toBe('');
      expect(isIsoDate(r.reviewBy)).toBe(true);
      expect(r.defaultBehavior).toBe(r.launchLocked ? 'OFF_UNTIL_GATE' : 'ON');
      if (r.lifecycle === 'ACTIVE') expect(r.launchLocked).toBe(false);
      if (r.lifecycle === 'LAUNCH_GATED') expect(r.launchLocked).toBe(true);
    }
    expect(auditFlagGovernance(FLAG_CATALOGUE, { today: TODAY })).toEqual([]);
    expect(auditFlagGovernance(FLAG_CATALOGUE, { today: TODAY })).toEqual(auditFlagGovernance(FLAG_CATALOGUE, { today: TODAY }));
  });

  it('an explicit record wins over the policy default, and flags without an explicit record receive complete derived governance', () => {
    const explicit = flagGovernanceOf(def('kiorly.provider_success'));
    expect(explicit.source).toBe('explicit');
    expect(explicit.purpose).toBe(FLAG_GOVERNANCE['kiorly.provider_success'].purpose);
    expect(explicit.reviewBy).toBe('2027-03-31');

    const derived = flagGovernanceOf(def('kiorly.provider_success'), {});
    expect(derived.source).toBe('policy-default');
    expect(derived.owner).toBe('Platform / marketplace team');
    expect(derived.purpose).toContain('kiorly.provider_success');
    expect(derived.lifecycle).toBe('ACTIVE');
    expect(derived.defaultBehavior).toBe('ON');
    expect(derived.cleanupCriteria).toBe(DEFAULT_CLEANUP_BY_CLASS.MODULE);
    expect(derived.reviewBy).toBe(DEFAULT_REVIEW_BY);
    expect(derived.classification).toBe('MODULE');
    expect(derived.dependsOn).toEqual([]);

    const lockedDerived = flagGovernanceOf(def('kiorly.wallet_ocr'), {});
    expect(lockedDerived.lifecycle).toBe('LAUNCH_GATED');
    expect(lockedDerived.defaultBehavior).toBe('OFF_UNTIL_GATE');
    expect(lockedDerived.cleanupCriteria).toBe(DEFAULT_CLEANUP_BY_CLASS.LAUNCH_LOCKED);

    // With no explicit records the S19 keys are reported as missing, not silently accepted.
    const findings = auditFlagGovernance(FLAG_CATALOGUE, { today: TODAY, records: {} });
    expect(findings.filter((f) => f.code === 'MISSING_REQUIRED_GOVERNANCE').map((f) => f.key).sort()).toEqual([...S19_EXPECTED].sort());
  });

  it('the audit denies missing, ownerless, incomplete, mismatched, unknown and stale governance records', () => {
    const locked: FlagDef = { key: 'kiorly.test_locked', product: 'kiorly', class: 'LAUNCH_LOCKED', scopes: ['GLOBAL', 'MARKET'], dependsOn: [], description: 'kiorly.test_locked', whenOff: 'Test capability is hidden', launchLocked: true };
    const module: FlagDef = { key: 'kiorly.test_module', product: 'kiorly', class: 'MODULE', scopes: ['GLOBAL', 'MARKET'], dependsOn: [], description: 'kiorly.test_module', whenOff: 'Test capability is hidden' };
    const catalogue = [locked, module];
    const base: FlagGovernanceRecord = {
      key: 'kiorly.test_locked', owner: 'Platform / marketplace team', purpose: 'Test gated capability', lifecycle: 'LAUNCH_GATED', defaultBehavior: 'OFF_UNTIL_GATE',
      cleanupCriteria: 'Remove once the gate is recorded and 30 days pass without an override.', reviewBy: '2027-01-31',
    };
    const records = (patch: Partial<FlagGovernanceRecord> = {}, extra: Record<string, FlagGovernanceRecord> = {}) => ({ 'kiorly.test_locked': { ...base, ...patch }, ...extra });
    const codes = (r: Record<string, FlagGovernanceRecord>, cat: FlagDef[] = catalogue, today = TODAY) => auditFlagGovernance(cat, { today, records: r, requiredKeys: ['kiorly.test_locked'] }).map((f) => `${f.code}:${f.key}`);

    expect(codes(records())).toEqual([]);
    expect(codes({})).toContain('MISSING_REQUIRED_GOVERNANCE:kiorly.test_locked');
    expect(codes(records({ owner: '   ' }))).toContain('OWNERLESS:kiorly.test_locked');
    expect(codes(records({ purpose: '' }))).toContain('PURPOSE_MISSING:kiorly.test_locked');
    expect(codes(records({ purpose: 'kiorly.test_locked' }))).toContain('PURPOSE_MISSING:kiorly.test_locked');
    expect(codes(records({ cleanupCriteria: ' ' }))).toContain('CLEANUP_MISSING:kiorly.test_locked');
    expect(codes(records({ defaultBehavior: 'ON' }))).toContain('DEFAULT_MISMATCH:kiorly.test_locked');
    expect(codes(records({ lifecycle: 'ACTIVE' }))).toContain('LIFECYCLE_LOCK_MISMATCH:kiorly.test_locked');
    expect(codes(records({ reviewBy: '2026-12-18' }))).toContain('REVIEW_OVERDUE:kiorly.test_locked');
    expect(codes(records({ reviewBy: 'soon' }))).toContain('REVIEW_DATE_INVALID:kiorly.test_locked');
    expect(codes(records({}, { 'ghost.flag': { ...base, key: 'ghost.flag' } }))).toContain('UNKNOWN_GOVERNANCE_KEY:ghost.flag');
    expect(codes(records(), [...catalogue, locked])).toContain('DUPLICATE_CATALOGUE_KEY:kiorly.test_locked');
    const missingKey = auditFlagGovernance(catalogue, { today: TODAY, records: records(), requiredKeys: ['kiorly.not_registered'] }).map((f) => `${f.code}:${f.key}`);
    expect(missingKey).toContain('REQUIRED_KEY_NOT_IN_CATALOGUE:kiorly.not_registered');
    expect(missingKey).toContain('MISSING_REQUIRED_GOVERNANCE:kiorly.not_registered');
    // The non-locked module flag receives complete policy defaults; it is not ownerless or stale.
    expect(codes(records()).some((c) => c.includes('kiorly.test_module'))).toBe(false);
    // Findings are sorted deterministically by key then code.
    const many = auditFlagGovernance(catalogue, { today: '2027-12-31', records: records({ owner: '', reviewBy: '2026-01-01' }), requiredKeys: ['kiorly.test_locked'] });
    expect(many.map((f) => f.key)).toEqual([...many.map((f) => f.key)].sort());
    expect(many.filter((f) => f.key === 'kiorly.test_module').map((f) => f.code)).toEqual(['REVIEW_OVERDUE']);
  });

  it('the register is metadata only: launch locks, dependencies, any-OFF-wins overrides and cohort deny still apply', () => {
    const snapshot = (gates: (d: FlagDef) => boolean = () => false, off: { global?: string; markets?: Record<string, 'OFF'>; orgs?: Record<string, 'OFF'>; cohortOff?: Record<string, 'OFF'> } = {}) => {
      const m = new Map<string, SnapshotFlag>();
      for (const d of FLAG_CATALOGUE) {
        if (d.key.includes('<')) continue;
        m.set(d.key, {
          key: d.key, class: d.class, scopes: d.scopes, dependsOn: d.dependsOn, launchLocked: !!d.launchLocked, gateSatisfied: !d.launchLocked || gates(d),
          values: { global: off.global as 'OFF' | undefined, markets: off.markets ?? {}, orgs: off.orgs ?? {} }, ...(off.cohortOff ? { cohortOff: off.cohortOff } : {}),
        });
      }
      return m;
    };

    // Two non-locked S19 MODULE flags are ON by default (allowed), like before the register existed.
    const plain = snapshot();
    expect(evaluateFlag(plain, 'kiorly.onboarding_kpis', {})).toEqual({ effective: true, reason: 'ON' });
    expect(evaluateFlag(plain, 'kiorly.provider_success', {})).toEqual({ effective: true, reason: 'ON' });

    // Launch-locked S19 flags stay denied until a human records gate evidence; governance text never flips them.
    for (const key of ['kiorly.wallet_ocr', 'kiorly.provider_success_nudges', 'kiorly.workflow_automation', 'control_center.exception_feed_v1']) {
      expect(evaluateFlag(plain, key, {})).toMatchObject({ effective: false, reason: 'AWAITING_GATE', scope: 'GATE' });
    }
    // A tampered governance record claiming ACTIVE/ON cannot change evaluation: the evaluator never reads it.
    const tampered = { ...FLAG_GOVERNANCE, 'kiorly.wallet_ocr': { ...FLAG_GOVERNANCE['kiorly.wallet_ocr'], lifecycle: 'ACTIVE' as const, defaultBehavior: 'ON' as const } };
    expect(flagGovernanceOf(def('kiorly.wallet_ocr'), tampered).lifecycle).toBe('ACTIVE');
    expect(evaluateFlag(plain, 'kiorly.wallet_ocr', {})).toMatchObject({ effective: false, reason: 'AWAITING_GATE' });

    // Dependencies still deny even when the flag's own gate is satisfied: nudges need the comms ingress too.
    const nudgeOnly = snapshot((d) => d.key === 'kiorly.provider_success_nudges');
    expect(evaluateFlag(nudgeOnly, 'kiorly.provider_success_nudges', {})).toMatchObject({ effective: false, reason: 'DEPENDENCY_OFF', scope: 'DEPENDENCY' });
    const allGates = snapshot(() => true);
    expect(evaluateFlag(allGates, 'kiorly.provider_success_nudges', {})).toEqual({ effective: true, reason: 'ON' });

    // Any explicit OFF override still wins and never turns a gate/flag ON.
    expect(evaluateFlag(snapshot(() => false, { markets: { EG: 'OFF' } }), 'kiorly.onboarding_kpis', { market: 'EG' })).toEqual({ effective: false, reason: 'OFF_MARKET', scope: 'MARKET' });
    expect(evaluateFlag(snapshot(() => false, { global: 'OFF', markets: { EG: 'OFF' } }), 'kiorly.onboarding_kpis', { market: 'EG' })).toEqual({ effective: false, reason: 'OFF_GLOBAL', scope: 'GLOBAL' });
    expect(evaluateFlag(snapshot(() => false, { orgs: { org1: 'OFF' } }), 'kiorly.onboarding_kpis', { market: 'EG', orgId: 'org1' })).toEqual({ effective: false, reason: 'OFF_ORG', scope: 'ORG' });
    expect(evaluateFlag(snapshot(() => false, { cohortOff: { pilot: 'OFF' } }), 'kiorly.onboarding_kpis', { market: 'EG', cohort: 'pilot' })).toEqual({ effective: false, reason: 'OFF_COHORT', scope: 'COHORT' });
    // No override means the default still applies, even with governance records present.
    expect(evaluateFlag(snapshot(() => false, { markets: { EG: 'OFF' } }), 'kiorly.onboarding_kpis', { market: 'SA' })).toEqual({ effective: true, reason: 'ON' });
  });
});

// ───────────────────────── discovery guard (D-34: "discover any additional unregistered flags") ─────────────────────────

// The scan covers apps/api/src AND the @kiorly/platform sources (the SHARED zone, where most flag call sites now live): see test/platform-src.ts.
const FLAG_KEY_SHAPE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const FLAG_METHODS = new Set(['isEnabled', 'assertEnabled', 'evaluate']);

interface ScanResult { checked: number; unregistered: Array<{ key: string; where: string }>; unresolved: Array<{ name: string; where: string }> }

function staticString(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  // `export const FLAG = 'a.b' as const` and parenthesised/satisfies forms keep the same static value.
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) return staticString(node.expression);
  return null;
}

/** Collect every static string constant declared in a file (including class properties), so `isEnabled(FLAG_X)` can be resolved. */
function declaredConstants(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (n: ts.Node) => {
    if ((ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isPropertyAssignment(n)) && n.initializer) {
      const name = ts.isIdentifier(n.name) || ts.isStringLiteral(n.name) ? n.name.text : null;
      const v = staticString(n.initializer);
      if (name && v !== null) out.set(name, v);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Exported static string constants declared directly in a module. */
function exportedConstants(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st) || !st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue;
      const v = staticString(d.initializer);
      if (v !== null) out.set(d.name.text, v);
    }
  }
  return out;
}

function resolveModule(fromFile: string, spec: string, read: (p: string) => string | undefined): string | undefined {
  if (!spec.startsWith('.') && !spec.startsWith(PLATFORM_PREFIX)) return undefined;
  const base = spec.startsWith(PLATFORM_PREFIX) ? join(PLATFORM_SRC, spec.slice(PLATFORM_PREFIX.length)) : resolve(dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) if (read(candidate) !== undefined) return candidate;
  return undefined;
}

/**
 * Scan source text for flag keys passed to the flags service (`isEnabled`, `assertEnabled`, `evaluate`).
 * A static literal or a constant declared/imported in the same file is checked against `knownKeys`; dynamic
 * identifiers are ignored, but an unresolved ALL_CAPS constant is reported (it is assumed to be a flag constant
 * the guard must see). Single-token strings such as `.evaluate('CLAIM')` are not flag-shaped and are ignored.
 */
function scanFlagUsage(entries: Array<{ path: string; text: string }>, knownKeys: ReadonlySet<string>, externalRead?: (p: string) => string | undefined): ScanResult {
  const result: ScanResult = { checked: 0, unregistered: [], unresolved: [] };
  const textOf = (p: string): string | undefined => entries.find((e) => e.path === p)?.text ?? externalRead?.(p);
  const sfCache = new Map<string, ts.SourceFile>();
  const sfOf = (p: string): ts.SourceFile | undefined => {
    if (sfCache.has(p)) return sfCache.get(p);
    const text = textOf(p);
    if (text === undefined) return undefined;
    const sf = ts.createSourceFile(p, text, ts.ScriptTarget.Latest, true);
    sfCache.set(p, sf);
    return sf;
  };
  const exportCache = new Map<string, Map<string, string>>();
  // Exported constants of a module, following `export { X } from './y'` and `export * from './y'` (public barrel files).
  const exportsOf = (p: string, seen: Set<string> = new Set()): Map<string, string> => {
    if (exportCache.has(p)) return exportCache.get(p)!;
    if (seen.has(p)) return new Map<string, string>();
    seen.add(p);
    const sf = sfOf(p);
    const m = sf ? exportedConstants(sf) : new Map<string, string>();
    if (sf) {
      for (const st of sf.statements) {
        if (!ts.isExportDeclaration(st) || !st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier)) continue;
        const target = resolveModule(p, st.moduleSpecifier.text, (q) => textOf(q));
        if (!target) continue;
        const ex = exportsOf(target, seen);
        if (!st.exportClause) { for (const [k, v] of ex) if (!m.has(k)) m.set(k, v); }
        else if (ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) {
            const v = ex.get((el.propertyName ?? el.name).text);
            if (v !== undefined) m.set(el.name.text, v);
          }
        }
      }
    }
    exportCache.set(p, m);
    return m;
  };
  for (const { path, text } of entries) {
    if (!['isEnabled', 'assertEnabled', 'evaluate'].some((m) => text.includes(`${m}(`))) continue;
    const sf = sfOf(path);
    if (!sf) continue;
    const constants = declaredConstants(sf);
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      const clause = st.importClause;
      if (!clause || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
      const target = resolveModule(path, st.moduleSpecifier.text, (p) => textOf(p));
      if (!target) continue;
      const ex = exportsOf(target);
      for (const el of clause.namedBindings.elements) {
        const imported = (el.propertyName ?? el.name).text;
        const v = ex.get(imported);
        if (v !== undefined) constants.set(el.name.text, v);
      }
    }
    const where = path.startsWith(PLATFORM_SRC) ? `@kiorly/platform/${relative(PLATFORM_SRC, path)}` : relative(API_SRC, path);
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && FLAG_METHODS.has(n.expression.name.text) && n.arguments.length > 0) {
        const arg = n.arguments[0];
        let value: string | null = staticString(arg);
        if (value === null && ts.isIdentifier(arg)) {
          const c = constants.get(arg.text);
          if (c !== undefined) value = c;
          else if (/^[A-Z][A-Z0-9_]*$/.test(arg.text)) result.unresolved.push({ name: arg.text, where });
        }
        if (value !== null && FLAG_KEY_SHAPE.test(value)) {
          result.checked++;
          if (!knownKeys.has(value)) result.unregistered.push({ key: value, where });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  result.unregistered.sort((a, b) => (a.key + a.where < b.key + b.where ? -1 : 1));
  result.unresolved.sort((a, b) => (a.name + a.where < b.name + b.where ? -1 : 1));
  return result;
}

function walkSource(): string[] {
  return walkVirtual('', (rel) => !rel.split('/').some((seg) => seg === 'node_modules' || seg === 'generated' || seg === 'dist' || seg.startsWith('.')) && rel.endsWith('.ts') && !rel.endsWith('.spec.ts') && !rel.endsWith('.d.ts')).map((f) => f.abs);
}

describe('D-34 discovery guard: no unregistered flag key in marketplace source', () => {
  it('every literal or named-constant flag key passed to the flags service is registered in FLAG_CATALOGUE', () => {
    const known = new Set(FLAG_CATALOGUE.map((d) => d.key));
    const paths = walkSource();
    expect(paths.some((p) => p.startsWith(PLATFORM_SRC))).toBe(true); // the package sources are part of the scan
    const entries = paths.map((path) => ({ path, text: readFileSync(path, 'utf8') }));
    const scan = scanFlagUsage(entries, known, (p) => {
      try { return readFileSync(p, 'utf8'); } catch { return undefined; }
    });
    expect(scan.unregistered).toEqual([]);
    expect(scan.unresolved).toEqual([]);
    expect(scan.checked).toBeGreaterThanOrEqual(80); // the guard is not vacuous: it resolves the real flag call sites (stage 4: 87 remain after the provider zone left; was 100+)
  });

  it('the scanner reports a newly added unregistered flag literal and constant, and ignores non-flag single tokens', () => {
    const src = [
      "const GHOST_FLAG = 'ghost.feature';",
      "export const KNOWN_FLAG = 'kiorly.onboarding_kpis';",
      'function f(flags: any) {',
      "  flags.isEnabled(GHOST_FLAG, {});",
      "  flags.assertEnabled('ghost.literal', {});",
      '  flags.evaluate(KNOWN_FLAG, {});',
      "  other.evaluate('CLAIM');",
      '  flags.isEnabled(dynamicKey, {});',
      '}',
    ].join('\n');
    const scan = scanFlagUsage([{ path: join(API_SRC, 'virtual.ts'), text: src }], new Set(['kiorly.onboarding_kpis']));
    expect(scan.unregistered.map((u) => u.key).sort()).toEqual(['ghost.feature', 'ghost.literal']);
    expect(scan.checked).toBe(3);
  });

  it('the scanner resolves a named import of a flag constant and reports an unresolved ALL_CAPS constant', () => {
    const a = join(API_SRC, 'virtual-a.ts');
    const b = join(API_SRC, 'virtual-b.ts');
    const scan = scanFlagUsage([
      { path: a, text: "export const IMPORTED_FLAG = 'ghost.imported';\n" },
      { path: b, text: "import { IMPORTED_FLAG } from './virtual-a';\nfunction f(flags: any) { flags.isEnabled(IMPORTED_FLAG, {}); flags.assertEnabled(UNKNOWN_FLAG, {}); }\n" },
    ], new Set(['kiorly.onboarding_kpis']));
    expect(scan.unregistered.map((u) => u.key)).toEqual(['ghost.imported']);
    expect(scan.unresolved.map((u) => u.name)).toEqual(['UNKNOWN_FLAG']);
  });
});
