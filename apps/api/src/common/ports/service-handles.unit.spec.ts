jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // only the injection token is needed here
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { GROWTH_HANDLE_PROVIDERS } from '../../growth/marketplace-reads.providers';

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'generated' ? [] : walk(p)) : [p]; });
const SRC = join(__dirname, '..', '..');
const sources = walk(SRC).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).map((f) => ({ f, s: readFileSync(f, 'utf8') }));

/** Handles whose owning module lives in kiorly-provider-services: the binder check for them runs in that repository. */
const PROVIDER_OWNED_HANDLES = new Set(['payReads' /* payment reads and claimSub, served by the Pay owner (AH-C1 P1; bound in kiorly-provider-services provider-owned-handles) */, 'payOrder' /* revenue-assurance fee payments, opened/read/posted by the Pay owner (DEFECT-24; bound in kiorly-provider-services provider-owned-handles) */, 'reviewGuard' /* self-review check, served by the provider (kiorly-provider-services #46) */, 'payRefundCredit' /* expired refund credit command, served by the provider (kiorly-provider-services #42) */, 'organizationRegistry' /* bound by the provider (kiorly-provider-services #39) */, 'surgicalSchedule' /* provider calendar, bound by the provider (kiorly-provider-services #38) */, 'patientData' /* provider-only PatientDsarModule binds it; the marketplace holds the remote client (OwnerClientsModule) */, 'booking', 'catalog', 'waitlist', 'lab', 'labClient', 'pharmacy', 'surveys', 'professionalCalendar', 'partnerEnrolment', 'partnerOnboarding', 'sitePlans', 'planPriceProposals', 'planInputs', 'offers', 'commercial', 'providerRegistry', 'productPlans']);

describe('service handles (R1/R3 ports)', () => {
  it('every token is unique', () => {
    const syms = Object.values(SVC);
    expect(new Set(syms).size).toBe(syms.length);
  });

  it('every handle is bound by exactly one owning module (provide: SVC.<key>) and exported', () => {
    for (const key of Object.keys(SVC)) {
      if (PROVIDER_OWNED_HANDLES.has(key)) continue; // bound by the provider service (kiorly-provider-services); here they are signed-HTTP clients (OwnerClientsModule)
      if (key === 'fraudScorer') continue; // FRAUD_SCORER keeps its own binding in the fraud module (provide: FRAUD_SCORER === SVC.fraudScorer)
      // VERSIONED_CONFIG is the same symbol as SVC.versionedConfig (the provider reads it over the marketplace handle port); its one binder provides it under the VERSIONED_CONFIG name
      const bound = key === 'versionedConfig' ? 'VERSIONED_CONFIG' : `SVC\\.${key}`;
      const binders = sources.filter(({ s }) => new RegExp(`provide: ${bound}\\b`).test(s));
      expect({ key, owners: binders.length }).toEqual({ key, owners: 1 });
      expect(sources.some(({ s }) => new RegExp(`exports: \\[[^\\]]*${bound}\\b`).test(s))).toBe(true);
    }
  });

  it('the fraud scorer token is the one the fraud module provides', () => {
    expect(sources.some(({ s }) => /FRAUD_SCORER = SVC\.fraudScorer/.test(s))).toBe(true);
  });

  it('no consumer outside the owner imports the owner module any more for the moved handles', () => {
    const offenders = sources.filter(({ f, s }) => !/-public\.ts$|\.module\.ts$/.test(f) && /import \{[^}]*\bSitePlansService\b[^}]*\} from '\.\.\/site-plans/.test(s) && !f.includes('/site-plans/') && !f.includes('/ops/'));
    expect(offenders.map((o) => o.f)).toEqual([]);
  });

  it('policyNow and configReaders are bound by growth', () => {
    const provide = (t: symbol) => GROWTH_HANDLE_PROVIDERS.find((p) => (p as { provide: symbol }).provide === t) as unknown as { useValue?: unknown; useFactory?: (p: unknown) => unknown };
    expect(typeof provide(SVC.policyNow).useValue).toBe('function');
    const readers = provide(SVC.configReaders).useFactory!({}) as { record: unknown };
    expect(typeof readers.record).toBe('function');
  });
});
