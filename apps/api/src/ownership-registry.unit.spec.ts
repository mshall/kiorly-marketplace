// @ts-nocheck
import { discover, reconcile, stable } from '../scripts/ownership-registry-lib.mjs';

const base = () => ({
  srcDirs: ['booking', 'provider-site-lab'], packageDirs: ['common'], packageOnly: ['entry'],
  classification: { modules: { booking: { zone: 'MARKETPLACE' }, 'provider-site-lab': { zone: 'PROVIDER' }, common: { zone: 'SHARED', sharedClass: 'library' } }, prefixRules: [{ prefix: 'provider-', zone: 'PROVIDER' }] },
  classificationRaw: '"modules": {\n    "booking": {},\n    "common": {}\n  }',
  moduleZones: { BookingModule: { dir: 'booking', zone: 'MARKETPLACE' }, ProviderSiteLabModule: { dir: 'provider-site-lab', zone: 'PROVIDER' }, CommonModule: { dir: 'common', zone: 'SHARED' } },
  serviceDeps: { marketplace: [], provider: [] },
  scan: { modules: { booking: { files: 3, loc: 30 }, 'provider-site-lab': { files: 2, loc: 20 }, common: { files: 1, loc: 5 } }, edges: [], access: [{ module: 'booking', model: 'Booking' }] },
  modelDatabases: { Booking: 'MARKETPLACE' }, routeMap: { providerRules: [{ pattern: 'provider-sites/lab', dirs: ['provider-site-lab'] }] },
  movedPaths: [], srcFiles: [],
});
const good = (i) => { const f = discover(i); return { ...f, exclusions: [] }; };
const allCodes = (i, c) => reconcile(i, c).map((f) => f.code);
// the fixture still models the pre-separation tree (a provider directory in src); the tests below that are about other rules ignore the separation gate, which has its own tests at the end
const codes = (i, c) => allCodes(i, c).filter((x) => x !== 'PROVIDER_IN_MARKETPLACE');

describe('ownership registry gate', () => {
  it('passes when code and registry agree and publishes a denominator', () => {
    const i = base(); const c = good(i);
    expect(codes(i, c)).toEqual([]);
    expect(c.coverage.dirsTotal).toBe(4);
    expect(c.entries.find((e) => e.dir === 'provider-site-lab').extraction.status).toBe('DUPLICATED_PENDING_REMOVAL');
  });
  it('fails when the registry file is missing or stale (generated-vs-source)', () => {
    const i = base(); const c = good(i);
    expect(codes(i, null)).toContain('GENERATED_MISMATCH');
    i.scan.modules.booking.files = 4;
    expect(codes(i, c)).toContain('GENERATED_MISMATCH');
  });
  it('fails on a directory that is only covered by a prefix rule (the provider-site-lab gap) and on no zone at all', () => {
    const i = base(); delete i.classification.modules['provider-site-lab'];
    expect(codes(i, good(i))).toContain('UNCLASSIFIED');
    const j = base(); j.srcDirs.push('mystery');
    expect(codes(j, good(j))).toContain('UNCLASSIFIED');
  });
  it('fails on a shared module without a class', () => {
    const i = base(); delete i.classification.modules.common.sharedClass;
    expect(codes(i, good(i))).toContain('UNCLASSIFIED_SHARED');
  });
  it('fails on an orphan classification entry', () => {
    const i = base(); i.classification.modules.ghost = { zone: 'MARKETPLACE' };
    expect(codes(i, good(i))).toContain('ORPHAN');
  });
  it('fails on a duplicate owner: duplicate key, roots in two zones, file in both repos', () => {
    const i = base(); i.classificationRaw += '\n    "booking": {}';
    expect(codes(i, good(i))).toContain('MULTI_OWNER');
    const j = base(); j.moduleZones.Booking2Module = { dir: 'booking', zone: 'PROVIDER' };
    expect(codes(j, good(j))).toContain('MULTI_OWNER');
    const k = base(); k.srcFiles = ['booking/a.ts']; k.movedPaths = ['booking/a.ts'];
    expect(codes(k, good(k))).toContain('MULTI_OWNER');
  });
  it('fails when a provider module is excluded from the extraction', () => {
    const i = base(); const c = good(i); c.exclusions = ['provider-site-lab'];
    expect(codes(i, c)).toContain('EXCLUDED_PROVIDER');
  });
  it('fails on a new unauthorised cross-zone dependency and on an expired bridge', () => {
    const i = base(); const c = good(i);
    i.scan.edges.push({ from: 'booking', to: 'provider-site-lab', file: 'booking/x.ts' });
    expect(codes(i, c)).toContain('UNAUTHORIZED_DEP');
    const j = base(); j.serviceDeps.marketplace.push({ module: 'X', reason: 'needs SVC_Y' });
    expect(codes(j, good(base()))).not.toContain('EXPIRED_BRIDGE');
    expect(codes(j, good(base()))).toContain('UNAUTHORIZED_DEP');
    const c2 = good(j); c2.bridges[0].expiresOn = '2026-01-01';
    expect(codes(j, c2)).toContain('EXPIRED_BRIDGE');
  });
  it('fails when a rename hides coverage (module roots move to another directory)', () => {
    const i = base(); const c = good(i);
    i.srcDirs = ['booking', 'provider-site-lab-2']; i.classification.modules['provider-site-lab-2'] = { zone: 'PROVIDER' }; delete i.classification.modules['provider-site-lab'];
    i.moduleZones.ProviderSiteLabModule.dir = 'provider-site-lab-2'; i.scan.modules['provider-site-lab-2'] = i.scan.modules['provider-site-lab'];
    expect(codes(i, c)).toContain('RENAME_HIDES_COVERAGE');
  });
  it('fails when module-zones.json disagrees with the classification', () => {
    const i = base(); i.moduleZones.BookingModule.zone = 'PROVIDER';
    expect(codes(i, good(i))).toContain('GENERATED_MISMATCH');
  });
  it('an empty scan is a failure, never a pass', () => {
    const i = base(); i.srcDirs = []; i.packageDirs = []; i.packageOnly = []; i.classification = { modules: {} }; i.moduleZones = {}; i.scan = { modules: {}, edges: [], access: [] }; i.modelDatabases = {};
    expect(codes(i, good(i))).toContain('EMPTY_SCAN');
  });
  it('separation gate: a provider-owned directory in the marketplace src fails, the separated tree (no provider directory) passes', () => {
    expect(allCodes(base(), good(base()))).toContain('PROVIDER_IN_MARKETPLACE');
    const i = base();
    i.srcDirs = ['booking']; delete i.classification.modules['provider-site-lab']; delete i.moduleZones.ProviderSiteLabModule; delete i.scan.modules['provider-site-lab']; i.routeMap = { providerRules: [] };
    const c = good(i);
    expect(allCodes(i, c)).toEqual([]);
    expect(c.entries.filter((e) => e.zone === 'PROVIDER')).toEqual([]);
  });
  it('package-owned module (V20.2 Finding A): an explicit registration passes and is published; every broken registration fails', () => {
    const PKG = { name: '@kiorly/platform', versionRange: '>=0.1.0 <1.0.0', exports: ['KiorlyClient', 'KiorlyModule'], legacyModule: 'kiorly' };
    const withPkg = () => {
      const i = base();
      i.packageDirs.push('kiorly-link');
      i.classification.modules['kiorly-link'] = { zone: 'SHARED', sharedClass: 'library', package: { ...PKG } };
      i.moduleZones.KiorlyModule = { dir: 'kiorly-link', zone: 'SHARED' };
      i.scan.modules['kiorly-link'] = { files: 3, loc: 190 };
      return i;
    };
    const i = withPkg(); const c = good(i);
    expect(codes(i, c)).toEqual([]);
    expect(c.entries.find((e) => e.dir === 'kiorly-link').package).toEqual(PKG);
    expect(c.entries.find((e) => e.dir === 'common').package).toBeUndefined();
    // two owners: the module also exists in the marketplace src
    const dup = withPkg(); dup.srcDirs.push('kiorly-link');
    expect(codes(dup, good(dup))).toContain('PACKAGE_OWNERSHIP');
    // deleted or unregistered package relocation: the package manifest no longer carries the directory
    const gone = withPkg(); gone.packageDirs = gone.packageDirs.filter((d) => d !== 'kiorly-link'); gone.moduleZones = Object.fromEntries(Object.entries(gone.moduleZones).filter(([k]) => k !== 'KiorlyModule'));
    expect(codes(gone, good(gone))).toContain('ORPHAN');
    // the registration points at a package but the code still lives only in the marketplace src (relocation not done)
    const back = withPkg(); back.packageDirs = back.packageDirs.filter((d) => d !== 'kiorly-link'); back.srcDirs.push('kiorly-link');
    expect(codes(back, good(back))).toContain('PACKAGE_OWNERSHIP');
    expect(reconcile(back, good(back)).some((f) => f.code === 'PACKAGE_OWNERSHIP' && f.message.includes('package manifest'))).toBe(true);
    expect(reconcile(dup, good(dup)).some((f) => f.code === 'PACKAGE_OWNERSHIP' && f.message.includes('two owners'))).toBe(true);
    // incorrect ownership: a package-owned module classified outside SHARED
    const wrong = withPkg(); wrong.classification.modules['kiorly-link'].zone = 'MARKETPLACE'; wrong.moduleZones.KiorlyModule.zone = 'MARKETPLACE';
    expect(codes(wrong, good(wrong))).toContain('PACKAGE_OWNERSHIP');
    // incomplete registration: no exports, no range, no name
    for (const k of ['exports', 'versionRange', 'name']) { const x = withPkg(); delete x.classification.modules['kiorly-link'].package[k]; expect(codes(x, good(x))).toContain('PACKAGE_OWNERSHIP'); }
    const empty = withPkg(); empty.classification.modules['kiorly-link'].package.exports = [];
    expect(codes(empty, good(empty))).toContain('PACKAGE_OWNERSHIP');
    // a registration cannot hide a missing module: the stale registry no longer matches the code
    const stale = withPkg(); const cs = good(stale); delete stale.classification.modules['kiorly-link'].package;
    expect(codes(stale, cs)).toContain('GENERATED_MISMATCH');
  });
  describe('R1 (W783): models no scanned code reaches', () => {
    const withUnreached = () => {
      const i = base();
      i.modelDatabases = { Booking: 'MARKETPLACE', Ghost: 'PLATFORM', ProvOnly: 'PROVIDER', Late: 'MARKETPLACE' };
      i.modelOwners = {
        Booking: { db: 'MARKETPLACE', zone: 'MARKETPLACE', basis: 'inferred' }, Ghost: { db: 'PLATFORM', zone: 'SHARED', basis: 'inferred' },
        ProvOnly: { db: 'PROVIDER', zone: 'PROVIDER', basis: 'inferred' }, Late: { db: 'MARKETPLACE', zone: 'SHARED', basis: 'override' },
      };
      return i;
    };
    it('lists every unreached non-PROVIDER model with its owner row, sorted, and passes', () => {
      const i = withUnreached(); const c = good(i);
      expect(c.unreached).toEqual([{ model: 'Ghost', db: 'PLATFORM', zone: 'SHARED', basis: 'inferred' }, { model: 'Late', db: 'MARKETPLACE', zone: 'SHARED', basis: 'override' }]);
      expect(c.coverage.unreachedNonProviderModels).toBe(2);
      expect(codes(i, c)).toEqual([]);
    });
    it('a reached model is not listed, and a PROVIDER model never is', () => {
      const i = withUnreached(); i.scan.access.push({ module: 'booking', model: 'Late' });
      expect(good(i).unreached.map((u) => u.model)).toEqual(['Ghost']);
    });
    it('fails (red-first) when an unreached model has no owner row', () => {
      const i = withUnreached(); delete i.modelOwners.Ghost;
      expect(codes(i, good(i))).toContain('UNREACHED_UNOWNED');
    });
    it('fails when the owner row disagrees with the database placement', () => {
      const i = withUnreached(); i.modelOwners.Ghost.db = 'MARKETPLACE';
      expect(codes(i, good(i))).toContain('UNREACHED_OWNER_MISMATCH');
    });
    it('fails on a stale committed registry (an unreached model added later)', () => {
      const i = withUnreached(); const c = good(i);
      i.modelDatabases.Newer = 'PLATFORM'; i.modelOwners.Newer = { db: 'PLATFORM', zone: 'SHARED', basis: 'inferred' };
      expect(codes(i, c)).toContain('GENERATED_MISMATCH');
    });
    it('an absent modelOwners input lists nothing and keeps existing callers working', () => {
      const i = base(); expect(good(i).unreached).toEqual([]);
    });
  });
  it('stable() is deterministic', () => { const i = base(); expect(stable(discover(i))).toBe(stable(discover(i))); });
});
