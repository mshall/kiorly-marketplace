import { DEFAULT_MAX_AGE_MS, canonical, checksumOf, diffConfig, findConflicts, resolveConfig, safeDefaultConfig, seal, validateConfig, validateForPublish } from './config-core';
import type { ConfigDoc, ModuleRule } from './visibility-core';

const NOW = new Date('2026-12-19T10:00:00Z');
const base = (o: Partial<ConfigDoc> = {}): ConfigDoc => seal({ schema: 1, version: 5, env: 'test', issuedAt: '2026-12-19T09:00:00Z', effectiveAt: '2026-12-19T09:00:00Z', expiresAt: '2026-12-20T09:00:00Z', rules: [{ id: 'a', module: 'DISCOVER', visibility: 'COMING_SOON', scope: { country: 'EG' } }], kill: null, ...o });

describe('s07 config validation', () => {
  it('accepts a sealed document and detects any tampering', () => {
    const d = base(); expect(validateConfig(d, { requireChecksum: true }).ok).toBe(true);
    const t = { ...d, rules: [{ ...d.rules[0], visibility: 'ACTIVE' }] };
    expect(validateConfig(t, { requireChecksum: true }).issues.map((i) => i.code)).toContain('CHECKSUM_MISMATCH');
    expect(checksumOf(d)).toBe(d.checksum); expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });
  it('rejects every corrupt shape without throwing', () => {
    for (const bad of [null, 5, 'x', [], {}, { ...base(), schema: 2 }, { ...base(), version: -1 }, { ...base(), env: 'staging' }, { ...base(), issuedAt: 'nope' }, { ...base(), rules: 'x' },
      { ...base(), extra: 1 }, { ...base(), kill: { modules: ['NOPE'] } }, { ...base(), expiresAt: '2027-06-01T00:00:00Z' }])
      expect(validateConfig(bad, { requireChecksum: true }).ok).toBe(false);
    const rule = (x: Record<string, unknown>) => ({ ...base(), rules: [{ id: 'a', module: 'DISCOVER', visibility: 'ACTIVE', scope: {}, ...x }] });
    for (const x of [{ module: 'ROOT' }, { visibility: 'ON' }, { rolloutPercent: 101 }, { rolloutPercent: -1 }, { scope: { script: 'x' } }, { scope: { country: 'EGY' } }, { scope: { platforms: ['tv'] } }, { scope: { minBuild: -1 } }, { scope: { cohorts: ['a b'] } }, { id: '!!' }, { code: 'alert(1)' }])
      expect(validateConfig(rule(x)).ok).toBe(false);
    expect(validateConfig({ ...base(), rules: [base().rules[0], base().rules[0]] }).issues.map((i) => i.code)).toContain('RULE_ID_DUPLICATE');
  });
  it('conflicting rules are found and rejected at publish; closing core access is rejected', () => {
    const a: ModuleRule = { id: 'a', module: 'DISCOVER', visibility: 'ACTIVE', scope: { country: 'EG' } }; const b: ModuleRule = { ...a, id: 'b', visibility: 'PAUSED' };
    expect(findConflicts([a, b])).toHaveLength(1); expect(findConflicts([a, { ...a, id: 'c' }])).toHaveLength(0);
    expect(validateForPublish(base({ rules: [a, b] }), NOW).issues.map((i) => i.code)).toContain('CONFLICTING_RULES');
    expect(validateForPublish(base({ rules: [{ id: 'p', module: 'PASSPORT', visibility: 'HIDDEN', scope: {} }] }), NOW).issues.map((i) => i.code)).toContain('CORE_MODULE_CLOSED');
    expect(validateForPublish(base(), NOW).ok).toBe(true);
    expect(validateForPublish(base({ expiresAt: '2026-12-19T09:30:00Z' }), NOW).ok).toBe(false);
  });
});

describe('s07 resolving what the app uses (missing, corrupt, expired, stale, conflicting, out of order)', () => {
  const fresh = base();
  it('missing and nothing cached: safe default, core open, commerce stopped', () => {
    const x = resolveConfig({ now: NOW, env: 'test' }); expect(x.status).toBe('MISSING'); expect(x.doc.version).toBe(0); expect(x.confidence).toBe('UNCERTAIN'); expect(x.doc.rules).toEqual([]);
  });
  it('corrupt incoming keeps the good cache but stops commerce; no cache gives the safe default', () => {
    const c = resolveConfig({ incoming: { ...fresh, rules: [] }, cached: fresh, cachedAt: NOW, now: NOW, env: 'test' });
    expect(c.status).toBe('CORRUPT'); expect(c.doc.version).toBe(5); expect(c.usedCache).toBe(true); expect(c.confidence).toBe('UNCERTAIN');
    expect(resolveConfig({ incoming: '{broken', now: NOW, env: 'test' }).doc.version).toBe(0);
  });
  it('corrupt cache is never trusted', () => {
    const bad = { ...fresh, version: 9 } as ConfigDoc;
    expect(resolveConfig({ cached: bad, cachedAt: NOW, now: NOW, env: 'test' }).doc.version).toBe(0);
  });
  it('expired incoming or cache falls back; expired cache gives the safe default', () => {
    const late = new Date('2026-12-21T00:00:00Z');
    expect(resolveConfig({ cached: fresh, cachedAt: NOW, now: late, env: 'test' }).status).toBe('EXPIRED');
    expect(resolveConfig({ cached: fresh, cachedAt: NOW, now: late, env: 'test' }).doc.version).toBe(0);
    expect(resolveConfig({ incoming: fresh, now: late, env: 'test' }).status).toBe('EXPIRED');
  });
  it('stale cache stays visible but is UNCERTAIN; fresh cache is CONFIRMED', () => {
    expect(resolveConfig({ cached: fresh, cachedAt: new Date(NOW.getTime() - DEFAULT_MAX_AGE_MS - 1), now: NOW, env: 'test' })).toMatchObject({ status: 'STALE', confidence: 'UNCERTAIN' });
    expect(resolveConfig({ cached: fresh, cachedAt: new Date(NOW.getTime() - 1000), now: NOW, env: 'test' })).toMatchObject({ status: 'FRESH', confidence: 'CONFIRMED' });
  });
  it('out of order: a lower version never replaces a higher one; same version other content is a conflict', () => {
    const low = base({ version: 4 }); const same = base({ rules: [] });
    expect(resolveConfig({ incoming: low, cached: fresh, cachedAt: NOW, now: NOW, env: 'test' })).toMatchObject({ status: 'OUT_OF_ORDER' });
    expect(resolveConfig({ incoming: low, cached: fresh, cachedAt: NOW, now: NOW, env: 'test' }).doc.version).toBe(5);
    expect(resolveConfig({ incoming: same, cached: fresh, cachedAt: NOW, now: NOW, env: 'test' })).toMatchObject({ status: 'CONFLICT' });
    expect(resolveConfig({ incoming: base({ version: 6 }), cached: fresh, cachedAt: NOW, now: NOW, env: 'test' })).toMatchObject({ status: 'FRESH', confidence: 'CONFIRMED' });
  });
  it('conflicting rules inside one document are applied most restrictive and flagged', () => {
    const rules: ModuleRule[] = [{ id: 'a', module: 'DISCOVER', visibility: 'ACTIVE', scope: {} }, { id: 'b', module: 'DISCOVER', visibility: 'PAUSED', scope: {} }];
    expect(resolveConfig({ incoming: base({ rules }), now: NOW, env: 'test' })).toMatchObject({ status: 'CONFLICT', confidence: 'UNCERTAIN' });
  });
  it('a configuration for another environment or not yet effective is not applied', () => {
    expect(resolveConfig({ incoming: base({ env: 'prod' }), now: NOW, env: 'test' }).status).toBe('CORRUPT');
    expect(resolveConfig({ incoming: base({ effectiveAt: '2026-12-19T11:00:00Z' }), cached: fresh, cachedAt: NOW, now: NOW, env: 'test' }).status).toBe('NOT_YET_EFFECTIVE');
  });
  it('diff lists added, removed and changed rules and kill changes', () => {
    const next = base({ version: 6, rules: [{ ...fresh.rules[0], visibility: 'WAITLIST' }, { id: 'n', module: 'PAY', visibility: 'HIDDEN', scope: {} }], kill: { modules: ['PAY'] } });
    expect(diffConfig(fresh, next)).toMatchObject({ added: ['n'], removed: [], changed: [{ id: 'a', from: 'COMING_SOON@100', to: 'WAITLIST@100' }], killChanged: true });
    expect(safeDefaultConfig('test', NOW).version).toBe(0);
  });
});
