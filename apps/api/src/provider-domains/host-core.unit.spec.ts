import { RESERVED_SLUGS, alternateSlugs, includedHostOf, normalizeCustomHost, normalizeIngressHost, parseIncludedHost, validateSlug } from './host-core';

const policy = { platformZones: ['kiorly.example', 'test.kiorly.example'], allowFixtureTlds: true };
const prodPolicy = { platformZones: ['kiorly.example'], allowFixtureTlds: false };
const bad = (h: unknown, reason: string, p = policy) => { const r = normalizeCustomHost(h, p); expect(r.ok).toBe(false); if (!r.ok) expect(r.reason).toBe(reason); };

describe('custom host normalisation', () => {
  it('lower-cases, drops the trailing dot and classifies apex / www / subdomain', () => {
    const a = normalizeCustomHost('Dr-Ahmed.Example.', policy); expect(a).toMatchObject({ ok: true, host: 'dr-ahmed.example', kind: 'APEX', registrable: 'dr-ahmed.example' });
    expect(normalizeCustomHost('WWW.dr-ahmed.example', policy)).toMatchObject({ ok: true, host: 'www.dr-ahmed.example', kind: 'WWW' });
    expect(normalizeCustomHost('clinic.dr-ahmed.example', policy)).toMatchObject({ ok: true, kind: 'SUBDOMAIN' });
  });
  it('treats known multi-label suffixes as the suffix (com.eg)', () => {
    expect(normalizeCustomHost('dr-ahmed.com.eg', policy)).toMatchObject({ ok: true, kind: 'APEX', registrable: 'dr-ahmed.com.eg' });
    expect(normalizeCustomHost('www.dr-ahmed.com.eg', policy)).toMatchObject({ ok: true, kind: 'WWW' });
    bad('com.eg', 'PUBLIC_SUFFIX_ONLY');
  });
  it('converts internationalised names to one punycode spelling, Unicode and A-label inputs agree', () => {
    const u = normalizeCustomHost('عيادة-أحمد.example', policy); const a = normalizeCustomHost(u.ok ? u.host : '', policy);
    expect(u.ok && a.ok && u.host === a.host).toBe(true); expect(u.ok && u.host.startsWith('xn--')).toBe(true);
    expect(normalizeCustomHost('bücher.example', policy)).toMatchObject({ ok: true, host: 'xn--bcher-kva.example' });
  });
  it('refuses mixed-script homographs (Latin + Cyrillic), including their punycode form', () => {
    bad('pаypal.example', 'MIXED_SCRIPT');
    bad('xn--pypal-4ve.example', 'MIXED_SCRIPT');
  });
  it('refuses wildcards, schemes, paths, ports, IPs, single labels and numeric TLDs', () => {
    bad('*.dr-ahmed.example', 'WILDCARD');
    bad('https://dr-ahmed.example', 'HAS_SCHEME_PATH_OR_PORT'); bad('dr-ahmed.example/path', 'HAS_SCHEME_PATH_OR_PORT'); bad('dr-ahmed.example:8443', 'HAS_SCHEME_PATH_OR_PORT');
    bad('10.1.2.3', 'IP_LITERAL'); bad('clinic', 'SINGLE_LABEL'); bad('clinic.123', 'NUMERIC_TLD'); bad('', 'EMPTY'); bad(42, 'EMPTY'); bad('-bad-.example', 'BAD_LABEL');
  });
  it('refuses platform zones and everything under them, and reserved TLDs (fixture TLDs only where allowed)', () => {
    bad('kiorly.example', 'PLATFORM_ZONE'); bad('dr-ahmed.kiorly.example', 'PLATFORM_ZONE'); bad('x.test.kiorly.example', 'PLATFORM_ZONE');
    bad('printer.local', 'RESERVED_TLD'); bad('host.internal', 'RESERVED_TLD'); bad('dr-ahmed.test', 'RESERVED_TLD', prodPolicy);
  });
  it('rejects overlong names', () => { bad(`${'a'.repeat(64)}.example`, 'BAD_LABEL'); bad(`${('a'.repeat(60) + '.').repeat(5)}example`, 'TOO_LONG'); });
});

describe('ingress host normalisation', () => {
  it('strips the port and trailing dot, lower-cases, refuses junk', () => {
    expect(normalizeIngressHost('Dr-Ahmed.Kiorly.Example:443')).toBe('dr-ahmed.kiorly.example');
    expect(normalizeIngressHost('dr-ahmed.kiorly.example.')).toBe('dr-ahmed.kiorly.example');
    for (const x of ['', 'a b', '*.x.example', 'x.example/y', 'a@b.example', null, 5]) expect(normalizeIngressHost(x)).toBeNull();
  });
});

describe('slug rules', () => {
  it('accepts ordinary slugs and canonicalises case', () => { expect(validateSlug(' Dr-Ahmed ')).toEqual({ ok: true, slug: 'dr-ahmed' }); });
  it.each([
    ['', 'EMPTY'], ['ab', 'TOO_SHORT'], ['a'.repeat(41), 'TOO_LONG'], ['dr_ahmed', 'BAD_CHARS'], ['دكتور', 'BAD_CHARS'], ['-ahmed', 'HYPHEN_EDGE'], ['ahmed-', 'HYPHEN_EDGE'],
    ['xn--abc', 'DOUBLE_HYPHEN'], ['dr--ahmed', 'DOUBLE_HYPHEN'], ['12345', 'ALL_DIGITS'], ['admin', 'RESERVED'], ['webhooks', 'RESERVED'], ['kiorly-support', 'PLATFORM_NAME'],
  ])('refuses %s', (s, why) => { const r = validateSlug(s); expect(r.ok).toBe(false); if (!r.ok) expect(r.reason).toBe(why); });
  it('reserves every platform and service name that was listed', () => { for (const s of ['api', 'app', 'auth', 'passport', 'pay', 'book', 'business', 'mail', 'status']) expect(RESERVED_SLUGS).toContain(s); });
  it('alternates are deterministic, valid, untaken', () => {
    const taken = new Set(['dr-ahmed', 'dr-ahmed-eg', 'dr-ahmed-2']);
    const a = alternateSlugs('dr-ahmed', taken, 'EG'); expect(a).toEqual(['dr-ahmed-3', 'dr-ahmed-4', 'dr-ahmed-5']);
    expect(alternateSlugs('dr-ahmed', taken, 'EG')).toEqual(a);
    expect(alternateSlugs('dr-ahmed', new Set(['dr-ahmed']), 'EG')[0]).toBe('dr-ahmed-eg');
  });
  it('builds and parses single-label included hosts only', () => {
    expect(includedHostOf('dr-ahmed', 'test.kiorly.example')).toBe('dr-ahmed.test.kiorly.example');
    const z = ['kiorly.example', 'test.kiorly.example'];
    expect(parseIncludedHost('dr-ahmed.test.kiorly.example', z)).toEqual({ slug: 'dr-ahmed', zone: 'test.kiorly.example' });
    expect(parseIncludedHost('a.b.kiorly.example', z)).toBeNull(); expect(parseIncludedHost('kiorly.example', z)).toBeNull(); expect(parseIncludedHost('other.example', z)).toBeNull();
  });
});
