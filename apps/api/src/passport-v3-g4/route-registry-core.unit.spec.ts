import { IOS_APP_LINK_PATHS, buildAppleAppSiteAssociation, resolveAppLinksConfig } from '@kiorly/platform/market/app-links';
import { ASSOCIATION_PATHS, FLAVORS, FLAVOR_SUFFIX, INTENT_KINDS, LEGACY_LINK_PATHS, ROUTE_REGISTRY, V3_EXTRA_ASSOCIATION_PATHS, appRouteFor, auditRegistry, buildAssociation, entryFor, verifyServedAssociation } from './route-registry-core';

const FP = Array.from({ length: 32 }, (_, i) => ((i * 11 + 3) % 256).toString(16).padStart(2, '0').toUpperCase()).join(':');

describe('V3 route registry (section 09)', () => {
  it('is structurally consistent and covers all eleven mapped intents once', () => {
    expect(auditRegistry()).toEqual([]);
    expect(ROUTE_REGISTRY.map((r) => r.intent).sort()).toEqual([...INTENT_KINDS].sort());
  });
  it('maps each source to the brief destination', () => {
    const want: Record<string, string> = {
      PHARMACY_RECEIPT: '/invoice/', LAB_RESULT: '/results/', IMAGING_REPORT: '/reports/', CLINIC_APPOINTMENT: '/appointment/', DENTAL_PLAN: '/plan/', NURSING_VISIT: '/visit/',
      SHARING_CONSENT: '/consent/review/', PAYMENT_CHECKOUT: '/checkout/verify/', ARRIVAL_CHECKIN: '/check-in/', PROVIDER_INVITE: '/connect/', MARKETPLACE_INVITE: '/discover/invite/',
    };
    for (const [k, prefix] of Object.entries(want)) expect(appRouteFor(k as never, 'obj1')).toBe(`${prefix}obj1`);
  });
  it('payment, check-in, grant and invitations always need explicit confirmation; claims are one-time', () => {
    for (const k of ['PAYMENT_CHECKOUT', 'ARRIVAL_CHECKIN', 'SHARING_CONSENT', 'PROVIDER_INVITE', 'MARKETPLACE_INVITE'] as const) expect(entryFor(k).confirm).toBe('EXPLICIT');
    for (const k of ['ARRIVAL_CHECKIN', 'PROVIDER_INVITE', 'MARKETPLACE_INVITE'] as const) expect(entryFor(k).oneTime).toBe(true);
  });
  it('object references are encoded: no path injection through the server-side reference', () => {
    expect(appRouteFor('LAB_RESULT', '../../admin')).toBe('/results/..%2F..%2Fadmin');
  });
  it('audit catches a broken registry', () => {
    const bad = [{ ...ROUTE_REGISTRY[0]!, appRoute: 'https://evil.example/{ref}' }, { ...ROUTE_REGISTRY[7]!, confirm: 'NONE' as const }];
    const p = auditRegistry(bad);
    expect(p.join('|')).toMatch(/appRoute must be a plain in-app path/);
    expect(p.join('|')).toMatch(/needs EXPLICIT/);
    expect(p.join('|')).toMatch(/missing intent/);
  });
  it('association paths are the existing closed list plus the one opaque path, never the host', () => {
    expect([...LEGACY_LINK_PATHS]).toEqual([...IOS_APP_LINK_PATHS]); // single source: no drift from the existing association builder
    const served = buildAppleAppSiteAssociation(resolveAppLinksConfig({ appleTeamId: 'ABCDE12345' }), V3_EXTRA_ASSOCIATION_PATHS).applinks.details[0]!.components.map((c) => c['/']);
    expect(served).toEqual([...ASSOCIATION_PATHS]); // what the controller serves is exactly what the registry lists
    expect(buildAppleAppSiteAssociation(resolveAppLinksConfig({})).applinks.details[0]!.components.map((c) => c['/'])).toEqual([...IOS_APP_LINK_PATHS]); // switch off = unchanged file
    expect(ASSOCIATION_PATHS).toContain('/l/*');
    expect(ASSOCIATION_PATHS).not.toContain('/*');
  });
  it('each flavor has its own app id and package; verification is per flavor', () => {
    for (const f of FLAVORS) {
      const a = buildAssociation({ flavor: f, teamId: 'ABCDE12345', fingerprints: [FP] });
      expect(a.placeholder).toBe(false);
      expect(a.aasa.applinks.details[0]!.appIDs[0]).toBe(`ABCDE12345.com.kiorly.app${FLAVOR_SUFFIX[f]}`);
      expect(verifyServedAssociation(f, a)).toEqual([]);
      for (const other of FLAVORS.filter((x) => x !== f)) expect(verifyServedAssociation(other, a).join('|')).toMatch(/no entry for/);
    }
  });
  it('placeholders are flagged and never verify', () => {
    const a = buildAssociation({ flavor: 'test', teamId: null, fingerprints: [] });
    expect(a.placeholder).toBe(true);
    expect(verifyServedAssociation('test', a).join('|')).toMatch(/placeholder Team ID.*placeholder or malformed fingerprint/);
  });
  it('a served file missing the opaque path or carrying a stray path fails', () => {
    const a = buildAssociation({ flavor: 'production', teamId: 'ABCDE12345', fingerprints: [FP] });
    a.aasa.applinks.details[0]!.components = a.aasa.applinks.details[0]!.components.filter((c) => c['/'] !== '/l/*').concat({ '/': '/*' });
    const p = verifyServedAssociation('production', a).join('|');
    expect(p).toMatch(/missing path \/l\/\*/);
    expect(p).toMatch(/path not in registry \/\*/);
  });
});
