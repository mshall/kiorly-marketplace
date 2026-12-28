import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { createServiceModule, useAppModule, type RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule, registerReviewedSlotSet, serviceExtras, serviceRootExclusions } from './service-bootstrap';
import { DECLARED_VIEW_ENV, EXCLUSION_SLOTS, excludeFromRole, slotActive, type ExclusionSlot } from './service-exclusions/service-exclusions-public';
import { REFERENCE_CATALOGUE_OWNER_EXCLUSION, REFERENCE_CATALOGUE_OWNER_FLAG, referenceCatalogueExclusions } from './service-exclusions/reference-catalogue';
import { HELP_OWNER_EXCLUSION, HELP_STATUS_OWNER_FLAG, STATUS_OWNER_EXCLUSION, helpStatusExclusions } from './service-exclusions/help-status';
import { POLICY_OWNER_EXCLUSION, POLICY_OWNER_FLAG, policyExclusions } from './service-exclusions/policy';
import { messagingExclusions } from './service-exclusions/messaging';
import { QUALIFICATION_OWNER_EXCLUSION, QUALIFICATION_OWNER_FLAG, qualificationExclusions } from './service-exclusions/qualification';
import { PROVIDERS_ADMIN_OWNER_EXCLUSION, PROVIDERS_ADMIN_OWNER_FLAG, providersExclusions } from './service-exclusions/providers';
import { WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION, WEBHOOKS_INBOX_ADMIN_OWNER_FLAG, webhooksExclusions } from './service-exclusions/webhooks';
import { EMPI_OWNER_EXCLUSION, EMPI_OWNER_FLAG, empiExclusions } from './service-exclusions/empi';

/**
 * H0 + H0b (P12 wiring hook): ONE composition of the marketplace service, used by the served module and by the OpenAPI export. With every per-relation slot empty the composition is identical to the one
 * before the hook existed; a filled slot reaches both the served module and the exported document, and cannot be dropped from the facade unnoticed.
 */
const SRC = __dirname;
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
/** Stable shape of the imports: functions by name, symbols by description (dynamic modules hold fresh closures, so a deep equality on them would never hold). */
const shape = (m: unknown): string => JSON.stringify(importsOf(m), (_k, v) => (typeof v === 'function' ? `fn:${v.name}` : typeof v === 'symbol' ? `sym:${String(v.description)}` : v));
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const FIXTURE: RootExclusion = { module: 'ReferenceCatalogueModule', reason: 'H0b fixture (not a real exclusion)', servedBy: 'platform' };
const FLAG = 'H0B_FIXTURE_FLAG';
const fixtureSlots = [{ name: 'fixture', slot: ((e) => (slotActive(e, FLAG) ? [FIXTURE] : [])) as ExclusionSlot }];

describe('service root exclusions hook (H0, H0b)', () => {
  beforeAll(() => { useAppModule(AppModule); registerReviewedSlotSet('h0b-fixture', fixtureSlots); registerReviewedSlotSet('h0b-empty', []); }); // F-RT: a fixture set is composed only through a registered id

  it('default flags (all OFF): no exclusion for the marketplace role; the declared view forces the filled slots (reference-catalogue P12-06, help-status P12-07, policy P12-04, qualification P12-28-Q), each slot on its own flag', () => {
    expect(serviceRootExclusions('marketplace', {})).toEqual([]);
    expect(excludeFromRole('marketplace', {})).toEqual([]);
    // declared view (OpenAPI export): every slot is evaluated with its flag forced ON, in EXCLUSION_SLOTS order
    expect(excludeFromRole('marketplace', { [DECLARED_VIEW_ENV]: 'true' })).toEqual([REFERENCE_CATALOGUE_OWNER_EXCLUSION, HELP_OWNER_EXCLUSION, STATUS_OWNER_EXCLUSION, POLICY_OWNER_EXCLUSION, QUALIFICATION_OWNER_EXCLUSION, PROVIDERS_ADMIN_OWNER_EXCLUSION, WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION, EMPI_OWNER_EXCLUSION]);
    // per-slot parity: one flag ON applies only its own slot
    expect(excludeFromRole('marketplace', { [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' })).toEqual([REFERENCE_CATALOGUE_OWNER_EXCLUSION]);
    expect(excludeFromRole('marketplace', { [HELP_STATUS_OWNER_FLAG]: 'true' })).toEqual([HELP_OWNER_EXCLUSION, STATUS_OWNER_EXCLUSION]);
    expect(excludeFromRole('marketplace', { [POLICY_OWNER_FLAG]: 'true' })).toEqual([POLICY_OWNER_EXCLUSION]);
    expect(excludeFromRole('marketplace', { [QUALIFICATION_OWNER_FLAG]: 'true' })).toEqual([QUALIFICATION_OWNER_EXCLUSION]);
    expect(referenceCatalogueExclusions({})).toEqual([]);
    expect(helpStatusExclusions({})).toEqual([]);
    expect(qualificationExclusions({})).toEqual([]);
    expect(qualificationExclusions({ [QUALIFICATION_OWNER_FLAG]: 'true' })).toEqual([QUALIFICATION_OWNER_EXCLUSION]);
    expect(qualificationExclusions({ [DECLARED_VIEW_ENV]: 'true' })).toEqual([QUALIFICATION_OWNER_EXCLUSION]);
    expect(excludeFromRole('marketplace', { [PROVIDERS_ADMIN_OWNER_FLAG]: 'true' })).toEqual([PROVIDERS_ADMIN_OWNER_EXCLUSION]);
    expect(excludeFromRole('marketplace', { [WEBHOOKS_INBOX_ADMIN_OWNER_FLAG]: 'true' })).toEqual([WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION]);
    expect(providersExclusions({})).toEqual([]);
    expect(webhooksExclusions({})).toEqual([]);
    expect(providersExclusions({ [DECLARED_VIEW_ENV]: 'true' })).toEqual([PROVIDERS_ADMIN_OWNER_EXCLUSION]);
    expect(webhooksExclusions({ [DECLARED_VIEW_ENV]: 'true' })).toEqual([WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION]);
    expect(excludeFromRole('marketplace', { [EMPI_OWNER_FLAG]: 'true' })).toEqual([EMPI_OWNER_EXCLUSION]);
    expect(empiExclusions({})).toEqual([]);
    expect(empiExclusions({ [DECLARED_VIEW_ENV]: 'true' })).toEqual([EMPI_OWNER_EXCLUSION]);
  });

  it('with no slots the served and the exported composition equal the pre-hook composition (same imports in the same order); with the default slots and no flag set the served composition is unchanged too', () => {
    const before = createServiceModule('marketplace', serviceExtras('marketplace', env)); // the call as it was before H0: no exclusions argument
    for (const declared of [false, true]) {
      const after = composeServiceModule('marketplace', env, { declared, slotSet: 'h0b-empty' });
      expect(importsOf(after).map(nameOf)).toEqual(importsOf(before).map(nameOf));
      expect(shape(after)).toBe(shape(before));
      expect(after.name).toBe(before.name);
    }
    const servedOff = composeServiceModule('marketplace', env);
    expect(importsOf(servedOff).map(nameOf)).toEqual(importsOf(before).map(nameOf));
    expect(shape(servedOff)).toBe(shape(before));
  });

  // the single call site and the options of the export and the generator are checked on the syntax tree: service-compose-guard.unit.spec.ts

  it('every slot file of the directory is registered in the facade, in order, and is the very function the file exports (a dropped slot fails here)', () => {
    const files = readdirSync(join(SRC, 'service-exclusions')).filter((f) => f.endsWith('.ts') && f !== 'service-exclusions-public.ts').map((f) => f.replace(/\.ts$/, '')).sort();
    expect(EXCLUSION_SLOTS.map((s) => s.name).sort()).toEqual(files);
    expect(files).toEqual(['empi', 'help-status', 'messaging', 'policy', 'providers', 'qualification', 'reference-catalogue', 'webhooks']);
    const exported: Record<string, ExclusionSlot> = { 'reference-catalogue': referenceCatalogueExclusions, 'help-status': helpStatusExclusions, policy: policyExclusions, messaging: messagingExclusions, qualification: qualificationExclusions, providers: providersExclusions, webhooks: webhooksExclusions, empi: empiExclusions };
    for (const s of EXCLUSION_SLOTS) expect(s.slot).toBe(exported[s.name]);
  });

  it('a filled slot reaches the facade: an entry returned by any registered slot is in excludeFromRole', () => {
    for (const s of EXCLUSION_SLOTS) {
      const others = EXCLUSION_SLOTS.filter((o) => o !== s).map((o) => ({ name: o.name, slot: o.slot }));
      expect(excludeFromRole('marketplace', env, [...others, { name: s.name, slot: () => [{ ...FIXTURE, reason: `fixture ${s.name}` }] }])).toEqual([{ ...FIXTURE, reason: `fixture ${s.name}` }]);
    }
  });

  it('declared view: a slot flag OFF applies nothing when served, the export forces it ON, and a flag ON serves what the export shows', () => {
    expect(slotActive({}, FLAG)).toBe(false);
    expect(slotActive({ [FLAG]: 'true' }, FLAG)).toBe(true);
    expect(slotActive({ [DECLARED_VIEW_ENV]: 'true' }, FLAG)).toBe(true);
    const served = composeServiceModule('marketplace', env, { slotSet: 'h0b-fixture' });                          // flag OFF: nothing excluded
    const exported = composeServiceModule('marketplace', env, { slotSet: 'h0b-fixture', declared: true });         // export: flag forced ON
    const servedOn = composeServiceModule('marketplace', { ...env, [FLAG]: 'true' }, { slotSet: 'h0b-fixture' }); // TEST: flag ON
    expect(importsOf(served).map(nameOf)).toContain('ReferenceCatalogueModule');
    expect(importsOf(exported).map(nameOf)).not.toContain('ReferenceCatalogueModule');
    expect(importsOf(exported).map(nameOf)).toEqual(importsOf(servedOn).map(nameOf)); // names: the dynamic modules carry the env they were built from, which differs by the flag itself
    expect(importsOf(exported).length).toBe(importsOf(served).length - 1);
  });
});
