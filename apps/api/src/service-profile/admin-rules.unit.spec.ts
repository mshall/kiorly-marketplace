import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * E2-T1 (Admin separation): `adminRules` of the gateway route map, the route-level allow-list of the future Admin service. Offline and deterministic: imports the generator
 * (ESM, pure functions) and reads the committed map. Covers the normalisation function, the step-1 rule set, the three outputs, the disjointness assertion, the drift check and
 * the adversarial fixtures of the design (section 1.4).
 */
const API = resolve(__dirname, '../..');
const GEN = new URL(`file://${resolve(API, 'scripts/gen-service-route-map.mjs')}`).href;
type Rule = { pattern: string; kind: string; methods: string[]; owner: string; regex: string };
type Gen = {
  ADMIN_RULES: ReadonlyArray<{ pattern: string; kind: string; methods: string[] }>;
  normaliseAdminPattern: (p: string) => string[]; adminRuleRegex: (p: string, k?: string) => string; adminRules: (r?: unknown[]) => Rule[];
  normaliseAdminRequestPath: (p: unknown) => string | null; matchAdminRule: (rules: Rule[], m: string, p: string) => Rule | null;
  adminAllowList: (r: Rule[]) => Array<{ method: string; regex: string }>; adminCaddyMatcher: (r: Rule[]) => string; adminOwnerMatchers: (r: Rule[]) => Array<{ owner: string; regex: string }>;
  assertAdminDisjoint: (a: Rule[], f?: Record<string, unknown[]>) => void; build: (o?: Record<string, unknown>) => Record<string, any>; snippet: (m: unknown) => string;
};
let G: Gen;
const MAP = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8'));
const SNIPPET = readFileSync(resolve(API, '../../infra/kx-test-services/Caddyfile.services.snippet'), 'utf8');
const STEP1 = ['admin/runtime/dependencies', 'admin/runtime/status', 'health/live', 'health/ready', 'health/service'];
const served = (rules: Rule[], p: string, m = 'GET') => G.matchAdminRule(rules, m, p) !== null;

beforeAll(async () => { G = (await import(GEN)) as unknown as Gen; });

describe('E2-T1 adminRules', () => {
  it('step 1 is exactly the five health and runtime routes, all exact GET, owner admin', () => {
    const r = G.adminRules();
    expect(r.map((x) => x.pattern)).toEqual(STEP1);
    expect(r.every((x) => x.kind === 'exact' && x.owner === 'admin' && x.methods.join() === 'GET')).toBe(true);
    expect(r.map((x) => x.regex)).toEqual(STEP1.map((p) => `^/api/v1/${p}$`));
  });

  it('is deterministic: two runs and a reordered input give identical output; the source list is frozen', () => {
    expect(JSON.stringify(G.adminRules())).toBe(JSON.stringify(G.adminRules()));
    expect(G.adminRules([...G.ADMIN_RULES].reverse())).toEqual(G.adminRules());
    expect(Object.isFrozen(G.ADMIN_RULES)).toBe(true);
    expect(() => { (G.ADMIN_RULES as unknown as unknown[]).push({}); }).toThrow();
  });

  describe('normalisation of a rule pattern', () => {
    it('escapes literal dots and turns :id and {id} into one bounded segment', () => {
      expect(G.adminRuleRegex('reference/v1.0', 'prefix')).toBe('^/api/v1/reference/v1\\.0(/.*)?$');
      expect(G.adminRuleRegex('admin/things/:id/x')).toBe('^/api/v1/admin/things/[^/]+/x$');
      expect(G.adminRuleRegex('admin/things/{thingId}')).toBe('^/api/v1/admin/things/[^/]+$');
      expect(G.normaliseAdminPattern('a/:b/{c}')).toEqual(['a', ':', ':']);
    });
    it.each(['', '/admin/x', 'admin/x/', 'admin//x', 'admin/../x', 'admin/./x', 'Admin/x', 'admin/x%2e', 'admin/*', 'admin\\x', 'admin/ x', 'admin/:'])('rejects %j', (p) => {
      expect(() => G.normaliseAdminPattern(p)).toThrow();
    });
    it('rejects an unknown kind, a duplicate, and bad method lists', () => {
      expect(() => G.adminRuleRegex('admin/x', 'regex')).toThrow(/kind/);
      expect(() => G.adminRules([{ pattern: 'a/b', methods: ['GET'] }, { pattern: 'a/:id', methods: ['GET'] }, { pattern: 'a/b', methods: ['GET'] }])).toThrow(/duplicate/);
      expect(() => G.adminRules([{ pattern: 'a/b', methods: [] }])).toThrow(/methods/);
      expect(() => G.adminRules([{ pattern: 'a/b', methods: ['get'] }])).toThrow(/methods/);
      expect(() => G.adminRules([{ pattern: 'a/b' }])).toThrow(/methods/);
    });
  });

  describe('adversarial request paths (design 1.4): none is served by the step-1 rules', () => {
    const rules = () => G.adminRules();
    const BAD = [
      '/api/v1/admin/runtime/../admin/payments', '/api/v1/admin/runtime/status/../../payments', '/api/v1/admin/runtime/%2e%2e/admin/payments', '/api/v1/admin/runtime/%2E%2E/payments',
      '/api/v1/admin/runtime%2fstatus', '/api/v1/admin/runtime%2Fstatus', '/api/v1/admin/runtime/status%2f', '/api/v1/admin%2fruntime/status', '/api/v1/admin/runtime/stat%75s',
      '/api/v1/Admin/Runtime/status', '/api/v1/admin/runtime/Status', '/api/v1/ADMIN/RUNTIME/STATUS', '/api/v1/Health/Live', '/api/v1//admin/runtime/status', '/api/v1/admin//runtime/status',
      '/api/v1/admin/runtime//status', '/api/v1/admin/runtime/status/', '/api/v1/health/live/', '/api/v1/admin/runtime/status?x=1', '/api/v1/admin/runtime/status#x', '/api/v1/admin/runtime/status\\',
      '/api/v1/admin/runtime/./status', '/api/v1/admin/runtime-x/status', '/api/v1/admin/runtime/status-x', '/api/v1/admin/runtime/statusx', '/api/v1/admin/runtime', '/api/v1/admin/runtime/', '/api/v1/health',
      '/api/v1/health/live/x', '/api/v1/health/livex', '/api/v1/health/service/../ready', '/api/v1/admin/runtime/status\u0000', '/api/v1/admin/runtime/status\n', '/api/v1/admin\u002fruntime\u002e\u002e/status',
      '/api/v1/health/live\u0085', '/api/v1/health/live\u2028', '/api/v1/health/live\u2029', '/api/v1/health/live\u00a0', '/api/v1/health/live\ufeff', '/api/v1/health/live ', '/api/v1/h\u00e9alth/live',
      '/api/v2/health/live', 'api/v1/health/live', '/health/live', '', '/api/v1/',
    ];
    it.each(BAD)('does not serve %j', (p) => { expect(served(rules(), p)).toBe(false); });
    it('serves exactly the five good paths and only for GET', () => {
      for (const p of STEP1) { expect(served(rules(), `/api/v1/${p}`)).toBe(true); for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'get']) expect(served(rules(), `/api/v1/${p}`, m)).toBe(false); }
    });
    it('normaliseAdminRequestPath is null for every ambiguous input and the identity for a clean one', () => {
      for (const p of BAD.filter((x) => x.startsWith('/api/v1/') && /[?#%\\\u0000-\u001f\u0080-\uffff ]|\/\/|\/\.\.?(\/|$)/.test(x))) expect([p, G.normaliseAdminRequestPath(p)]).toEqual([p, null]);
      expect(G.normaliseAdminRequestPath('/api/v1/health/live')).toBe('/api/v1/health/live');
      for (const v of [null, undefined, 1, {}]) expect(G.normaliseAdminRequestPath(v)).toBeNull();
    });
    it('traversal, encoding and double slash are refused by normalisation even against a PREFIX rule that the regex alone would match (mutation: skip normalisation)', () => {
      const prefix = G.adminRules([{ pattern: 'admin/runtime', kind: 'prefix', methods: ['GET'] }]);
      const rx = new RegExp(prefix[0].regex);
      for (const p of ['/api/v1/admin/runtime/../admin/payments', '/api/v1/admin/runtime/%2e%2e/admin/payments', '/api/v1/admin/runtime//x']) { expect(rx.test(p)).toBe(true); expect(served(prefix, p)).toBe(false); }
      expect(served(prefix, '/api/v1/admin/runtime')).toBe(true);
      expect(served(prefix, '/api/v1/admin/runtime/status')).toBe(true);
      expect(served(prefix, '/api/v1/admin/runtime-x')).toBe(false);
      expect(served(prefix, '/api/v1/admin/runtimex/status')).toBe(false);
      expect(served(prefix, '/api/v1/Admin/Runtime')).toBe(false);
    });
    it('a prefix containing a dot matches the literal dot only', () => {
      const r = G.adminRules([{ pattern: 'reference/v1.0', kind: 'prefix', methods: ['GET'] }]);
      expect(served(r, '/api/v1/reference/v1.0/x')).toBe(true);
      expect(served(r, '/api/v1/reference/v1x0/x')).toBe(false);
      expect(served(r, '/api/v1/reference/v1.0x')).toBe(false);
    });
    it('a parameter matches one non-empty segment only', () => {
      const r = G.adminRules([{ pattern: 'admin/things/:id', methods: ['GET'] }]);
      expect(served(r, '/api/v1/admin/things/42')).toBe(true);
      for (const p of ['/api/v1/admin/things/', '/api/v1/admin/things/42/x', '/api/v1/admin/things', '/api/v1/admin/things/..']) expect([p, served(r, p)]).toEqual([p, false]);
    });
  });

  describe('the three outputs come from the same rules', () => {
    it('(a) in-process allow-list: one entry per method and rule, longest pattern first', () => {
      const a = G.adminAllowList(G.adminRules());
      expect(a).toHaveLength(5);
      expect(a.map((x) => x.regex)).toEqual(['^/api/v1/admin/runtime/dependencies$', '^/api/v1/admin/runtime/status$', '^/api/v1/health/live$', '^/api/v1/health/ready$', '^/api/v1/health/service$']);
    });
    it('(b) the Caddy matcher is one anchored RE2-safe expression equal in behaviour to the rules (and is not written into the snippet)', () => {
      const m = G.adminCaddyMatcher(G.adminRules());
      expect(m).toBe('^/api/v1/(?:admin/runtime/dependencies$|admin/runtime/status$|health/live$|health/ready$|health/service$)');
      const rx = new RegExp(m);
      for (const p of STEP1) expect(rx.test(`/api/v1/${p}`)).toBe(true);
      for (const p of ['/api/v1/admin/runtime', '/api/v1/admin/runtime/status/x', '/api/v1/admin/runtime-x/status', '/api/v1/Admin/Runtime/status', '/api/v1/health/livex', '/api/v1/xhealth/live']) expect([p, rx.test(p)]).toEqual([p, false]);
      expect(m).not.toMatch(/\(\?[=!<]|\\[1-9]/);
      expect(SNIPPET).not.toContain('admin_owned');
      expect(SNIPPET).not.toContain('admin/runtime');
      const mixed = G.adminCaddyMatcher(G.adminRules([{ pattern: 'a/b', methods: ['GET'] }, { pattern: 'c.d', kind: 'prefix', methods: ['GET'] }]));
      expect(mixed).toBe('^/api/v1/(?:a/b$|c\\.d(?:/.*)?$)');
      expect(new RegExp(mixed).test('/api/v1/c.d/x')).toBe(true);
      expect(new RegExp(mixed).test('/api/v1/cxd/x')).toBe(false);
    });
    it('F2 an empty or invalid rule set fails closed: never a catch-all matcher, allow-list or owner label', () => {
      expect(() => G.adminCaddyMatcher([])).toThrow();
      expect(() => G.adminRules([])).toThrow(/no admin rules/);
      expect(() => G.adminAllowList([])).toThrow();
      expect(() => G.adminOwnerMatchers([])).toThrow();
      expect(() => G.build({ adminRulesIn: [] })).toThrow(/no admin rules/);
      expect(() => G.adminCaddyMatcher([{ pattern: 'a/b', kind: 'regex', methods: ['GET'], owner: 'admin', regex: '^x$' }])).toThrow(/kind/);
      expect(() => G.adminCaddyMatcher([{ pattern: 'a/B', kind: 'exact', methods: ['GET'], owner: 'admin', regex: '^x$' }])).toThrow();
    });
    it('(c) owner matchers carry the label admin for every rule', () => {
      const o = G.adminOwnerMatchers(G.adminRules());
      expect(o).toHaveLength(5);
      expect(new Set(o.map((x) => x.owner))).toEqual(new Set(['admin']));
    });
  });

  describe('disjointness from the three lists the edge already has', () => {
    const real = () => ({ providerRules: MAP.providerRules, unresolved: MAP.unresolved, marketplaceRules: MAP.marketplaceRules, kernelOwnerRules: MAP.kernelOwnerRules });
    it('the five real rules are disjoint from the committed provider, unresolved, marketplace and kernel rules', () => {
      expect(() => G.assertAdminDisjoint(G.adminRules(), real())).not.toThrow();
    });
    it.each([
      ['providerRules', [{ pattern: 'admin/runtime', regex: '^/api/v1/admin/runtime(/.*)?$' }]],
      ['providerRules', [{ pattern: 'health', regex: '^/api/v1/health(/.*)?$' }]],
      ['providerRules', [{ pattern: 'health/live/deep', regex: '^/api/v1/health/live/deep(/.*)?$' }]],
      ['kernelOwnerRules', [{ pattern: 'admin/runtime/status', regex: '^/api/v1/admin/runtime/status(/.*)?$' }]],
      ['unresolved', ['admin/runtime/:']],
      ['marketplaceRules', [{ regex: '^/api/v1/health/service$' }]],
    ])('mutant: an overlapping %s entry makes it throw', (family, list) => {
      expect(() => G.assertAdminDisjoint(G.adminRules(), { ...real(), [family as string]: list as unknown[] })).toThrow(/overlaps/);
    });
    it.each([
      ['exact :id vs provider literal', 'admin/foo/:id', 'exact', 'providerRules', [{ pattern: 'admin/foo/bar', regex: '^/api/v1/admin/foo/bar(/.*)?$' }]],
      ['prefix :id vs provider literal', 'admin/foo/:id', 'prefix', 'providerRules', [{ pattern: 'admin/foo/bar', regex: '^/api/v1/admin/foo/bar(/.*)?$' }]],
      ['{thingId} vs kernel literal', 'admin/foo/{thingId}', 'exact', 'kernelOwnerRules', [{ pattern: 'admin/foo/bar', regex: '^/api/v1/admin/foo/bar(/.*)?$' }]],
      ['leading :tenant vs marketplace literal regex', 'admin/:tenant/settings', 'exact', 'marketplaceRules', [{ regex: '^/api/v1/admin/acme/settings$' }]],
      ['leading :tenant vs kernel literal prefix', 'admin/:tenant/settings', 'exact', 'kernelOwnerRules', [{ pattern: 'admin/acme', regex: '^/api/v1/admin/acme(/.*)?$' }]],
      ['named param vs named param of another family', 'admin/:a/x', 'exact', 'providerRules', [{ pattern: 'admin/:b/x', regex: '^/api/v1/admin/[^/]+/x(/.*)?$' }]],
      ['named param vs unresolved bare colon', 'admin/foo/:id', 'exact', 'unresolved', ['admin/foo/:']],
    ])('F1 parameterised rule is compared as a pattern: %s throws', (_n, pattern, kind, family, list) => {
      expect(() => G.assertAdminDisjoint(G.adminRules([{ pattern, kind, methods: ['GET'] }]), { [family as string]: list as unknown[] })).toThrow(/overlaps/);
    });
    it('F1 a parameterised rule that cannot overlap (different literal) does not throw', () => {
      expect(() => G.assertAdminDisjoint(G.adminRules([{ pattern: 'admin/foo/:id', methods: ['GET'] }]), { providerRules: [{ pattern: 'admin/other/bar', regex: '^/api/v1/admin/other/bar(/.*)?$' }] })).not.toThrow();
    });
    it('a string-prefix neighbour is NOT an overlap (admin/runtime-x, health/live-x)', () => {
      expect(() => G.assertAdminDisjoint(G.adminRules(), { providerRules: [{ pattern: 'admin/runtime-x', regex: '^/api/v1/admin/runtime-x(/.*)?$' }, { pattern: 'health/live-x', regex: '^/api/v1/health/live-x(/.*)?$' }] })).not.toThrow();
    });
    it('build() fails when an injected Admin rule collides with the frozen provider rules', () => {
      const first = MAP.providerRules[0].pattern as string;
      expect(() => G.build({ adminRulesIn: [{ pattern: first, kind: 'exact', methods: ['GET'] }] })).toThrow(/overlaps providerRules/);
    });
  });

  describe('drift: the committed map is the generator output', () => {
    it('adminRules and its count in service-route-map.json equal the generator (a stale file fails here and in `--check`)', () => {
      const built = G.build();
      expect(MAP.adminRules).toEqual(built.adminRules);
      expect(MAP.counts.adminRules).toBe(5);
      expect(JSON.stringify(MAP, null, 2) + '\n').toBe(JSON.stringify(built, null, 2) + '\n');
    });
    it('additive: the provider, unresolved and marketplace sections are unchanged by the new section; the kernel section is the generator output (18 rules: 9 P12-08 + admin/qualification, P12-28-Q + 3 P12-30-C owner-only audit-chain + 2 P12-31 providers/webhooks inbox + 3 P12-28-E EMPI)', () => {
      const built = G.build();
      expect(MAP.providerRules).toHaveLength(86); // +commercial-offers (provider pin ec140715)
      expect(MAP.kernelOwnerRules).toHaveLength(18);
      expect(MAP.unresolved).toEqual(['bookings', 'bookings/:', 'providers/:']);
      expect(MAP.marketplaceRules).toEqual([]);
      expect(G.snippet(built)).toBe(SNIPPET);
    });
    it('mutants: dropping a rule or changing a regex makes the committed map differ from the generator', () => {
      const built = G.build();
      expect(MAP.adminRules.slice(1)).not.toEqual(built.adminRules);
      expect(MAP.adminRules.map((r: Rule) => ({ ...r, regex: r.regex.replace('$', '(/.*)?$') }))).not.toEqual(built.adminRules);
      expect(G.build({ adminRulesIn: [...G.ADMIN_RULES, { pattern: 'admin/runtime/extra', kind: 'exact', methods: ['GET'] }] }).adminRules).not.toEqual(MAP.adminRules);
    });
  });
});
