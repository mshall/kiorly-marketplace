import 'reflect-metadata';
import { AppModule } from './app.module';
import { useAppModule, type RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule, registerReviewedSlotSet, PRODUCTION_SLOT_SET } from './service-bootstrap';
import { EXCLUSION_SLOTS, slotActive, type ExclusionSlot } from './service-exclusions/service-exclusions-public';

/**
 * F-RT (tracked follow-up of the H0c compose guard): composeServiceModule fails closed AT RUN TIME. The static guard is a tripwire; these cases are the boundary it cannot be: a prototype-supplied `slots`,
 * an unregistered slot set, an inherited or accessor option, an unknown option. Empty slots (every caller today) compose exactly as before. Not covered, and not coverable here: code run from a string in a
 * Worker, execFileSync or vm (a separate realm that can alter the module itself) is closed by loader review and the hash pins, not by this check.
 */
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const names = (m: unknown): string[] => importsOf(m).map(nameOf);
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const FLAG = 'FRT_FIXTURE_FLAG';
const ON = { ...env, [FLAG]: 'true' };
const FIXTURE: RootExclusion = { module: 'ReferenceCatalogueModule', reason: 'F-RT fixture (not a real exclusion)', servedBy: 'platform' };
const fixtureSlots = [{ name: 'fixture', slot: ((e) => (slotActive(e, FLAG) ? [FIXTURE] : [])) as ExclusionSlot }];
const compose = (e: Record<string, string | undefined>, o?: unknown) => composeServiceModule('marketplace', e, o as never);

/** Runs fn with a property planted on Object.prototype, always removing it afterwards. */
function polluted<T>(key: string, value: unknown, fn: () => T): T {
  Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true, enumerable: false });
  try { return fn(); } finally { delete (Object.prototype as Record<string, unknown>)[key]; }
}

describe('composeServiceModule run-time slot check (F-RT)', () => {
  beforeAll(() => { useAppModule(AppModule); registerReviewedSlotSet('frt-fixture', fixtureSlots); });

  it('with every slot flag OFF composition is exactly as before: no options, {}, declared false, deps and the production id all compose the same imports', () => {
    const base = names(compose(env));
    expect(base.length).toBeGreaterThan(0);
    for (const o of [undefined, {}, { declared: false }, { slotSet: PRODUCTION_SLOT_SET }, { deps: [] }]) expect(names(compose(env, o))).toEqual(base);
  });

  it('the production slot set is frozen, and so is every slot of it', () => {
    expect(Object.isFrozen(EXCLUSION_SLOTS)).toBe(true);
    for (const s of EXCLUSION_SLOTS) expect(Object.isFrozen(s)).toBe(true);
  });

  it('Object.prototype.slots is ignored: a polluted prototype cannot inject a slot set', () => {
    const clean = names(compose(ON));
    const dirty = polluted('slots', fixtureSlots, () => names(compose(ON)));
    expect(dirty).toEqual(clean);
    expect(dirty).toContain('ReferenceCatalogueModule'); // the fixture would have removed it
  });

  it('Object.prototype.declared, deps and slotSet are ignored too (every option is read as an own property)', () => {
    const clean = names(compose(env));
    expect(polluted('declared', true, () => names(compose(env)))).toEqual(clean);
    expect(polluted('deps', ['x'], () => names(compose(env)))).toEqual(clean);
    expect(polluted('slotSet', 'frt-fixture', () => names(compose(ON)))).toEqual(names(compose(ON)));
    expect(polluted('slotSet', 'nope', () => names(compose(env)))).toEqual(clean);
  });

  it('an options object that only inherits slotSet or slots from its prototype is read as empty', () => {
    const clean = names(compose(ON));
    expect(names(compose(ON, Object.create({ slotSet: 'frt-fixture' })))).toEqual(clean);
    expect(names(compose(ON, Object.create({ slots: fixtureSlots })))).toEqual(clean);
  });

  it('an own `slots` option is refused, whatever it holds (the old contract is gone)', () => {
    for (const slots of [fixtureSlots, [], EXCLUSION_SLOTS, undefined, null]) expect(() => compose(ON, { slots })).toThrow(/option "slots" is not accepted/);
  });

  it('an unknown option, a symbol key and a non-object are refused', () => {
    expect(() => compose(env, { extra: 1 })).toThrow(/option "extra"/);
    expect(() => compose(env, { [Symbol('s')]: 1 })).toThrow(/symbol options are not accepted/);
    for (const bad of [null, 'x', 5, [], () => ({})]) expect(() => compose(env, bad)).toThrow(/plain object/);
  });

  it('an unregistered slot set id is refused, including ids that exist on Object.prototype', () => {
    for (const id of ['', 'unknown', 'Production', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(() => compose(env, { slotSet: id })).toThrow(/not a registered, reviewed set/);
    expect(() => compose(env, { slotSet: 1 })).toThrow(/slotSet must be a string/);
    expect(() => compose(env, { slotSet: undefined, declared: 'yes' })).toThrow(/declared must be a boolean/);
    expect(() => compose(env, { deps: 'a' })).toThrow(/deps must be an array/);
  });

  it('an accessor option is read exactly once and its single value is what is validated and used (no second read can differ)', () => {
    let reads = 0;
    const o = { get slotSet() { reads += 1; return reads === 1 ? 'nope' : PRODUCTION_SLOT_SET; } };
    expect(() => compose(env, o)).toThrow(/not a registered, reviewed set/);
    expect(reads).toBe(1);
    reads = 0;
    const ok = { get slotSet() { reads += 1; return PRODUCTION_SLOT_SET; } };
    expect(names(compose(env, ok))).toEqual(names(compose(env)));
    expect(reads).toBe(1);
  });

  it('a registered reviewed id composes its set (served flag OFF excludes nothing, flag ON and the declared view apply it)', () => {
    const off = names(compose(env, { slotSet: 'frt-fixture' }));
    const on = names(compose(ON, { slotSet: 'frt-fixture' }));
    const declared = names(compose(env, { slotSet: 'frt-fixture', declared: true }));
    expect(off).toContain('ReferenceCatalogueModule');
    expect(on).not.toContain('ReferenceCatalogueModule');
    expect(declared).not.toContain('ReferenceCatalogueModule');
  });

  it('registration is test-only, never replaces an id (production included) and refuses a malformed set', () => {
    expect(() => registerReviewedSlotSet(PRODUCTION_SLOT_SET, fixtureSlots)).toThrow(/already registered/);
    expect(() => registerReviewedSlotSet('frt-fixture', fixtureSlots)).toThrow(/already registered/);
    expect(() => registerReviewedSlotSet('', fixtureSlots)).toThrow(/empty or already/);
    expect(() => registerReviewedSlotSet('frt-bad', [{ name: 'x' }] as never)).toThrow(/array of \{ name, slot \}/);
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try { expect(() => registerReviewedSlotSet('frt-prod', fixtureSlots)).toThrow(/only available in a test process/); } finally { process.env.NODE_ENV = was; }
    expect(() => compose(env, { slotSet: 'frt-prod' })).toThrow(/not a registered/);
  });

  it('a registered set is copied and frozen: mutating the array handed in later changes nothing', () => {
    const mine = [{ name: 'mine', slot: (() => []) as ExclusionSlot }];
    registerReviewedSlotSet('frt-copy', mine);
    mine.push({ name: 'late', slot: () => [FIXTURE] });
    expect(names(compose(env, { slotSet: 'frt-copy' }))).toEqual(names(compose(env)));
  });
});
