import { describe, expect, it } from '@jest/globals';
import { afterDismiss, assertTabs, CARD_COOLDOWN_DAYS, CARD_MAX_DISMISSALS, CORE_TABS, reconcileSelection, resolveNavigation, resolveSituation, shouldShowCard, SITUATIONS, VISIBILITIES, type NavInput, type SituationFacts, type Visibility } from './stage-core';

const base: NavInput = { areas: ['COMING_SOON'], audience: 'PUBLIC', discoverTabEnabled: false, buildSupportsDiscover: true, configTrusted: true };
const nav = (o: Partial<NavInput>) => resolveNavigation({ ...base, ...o });
const T0 = new Date('2026-12-19T10:00:00Z');
const days = (n: number) => new Date(T0.getTime() + n * 86_400_000);

describe('P05 navigation by stage', () => {
  it('pre-launch default is four tabs with a coming-soon card on Home', () => {
    const d = nav({});
    expect(d.tabs).toEqual(['home', 'appointments', 'passport', 'profile']);
    expect(d.homeCard).toBe('COMING_SOON'); expect(d.commerceAllowed).toBe(false); expect(d.discoverMode).toBe('TEASER');
  });
  it('waitlist state offers the waitlist card', () => { expect(nav({ areas: ['WAITLIST', 'COMING_SOON'] }).homeCard).toBe('WAITLIST'); });
  it('fifth tab appears only when active AND the placement setting is on', () => {
    expect(nav({ areas: ['ACTIVE'] }).tabs).toEqual(CORE_TABS);
    expect(nav({ areas: ['ACTIVE'] }).homeCard).toBe('DISCOVER_OPEN');
    const d = nav({ areas: ['ACTIVE'], discoverTabEnabled: true });
    expect(d.tabs).toEqual(['home', 'appointments', 'passport', 'discover', 'profile']); expect(d.commerceAllowed).toBe(true); expect(d.homeCard).toBeNull();
  });
  it('the placement setting alone never opens Discover', () => {
    const d = nav({ areas: ['COMING_SOON'], discoverTabEnabled: true });
    expect(d.tabs).toEqual(CORE_TABS); expect(d.commerceAllowed).toBe(false);
  });
  it('beta and invite-only need an invited audience; public gets no tab and no commerce', () => {
    for (const v of ['BETA', 'INVITE_ONLY'] as Visibility[]) {
      expect(nav({ areas: [v], discoverTabEnabled: true }).tabs).toEqual(CORE_TABS);
      expect(nav({ areas: [v], discoverTabEnabled: true }).commerceAllowed).toBe(false);
      expect(nav({ areas: [v], audience: 'INVITED', discoverTabEnabled: true }).tabs).toContain('discover');
    }
  });
  it('internal test is never reachable from a patient request', () => { expect(nav({ areas: ['INTERNAL_TEST'], audience: 'INVITED', discoverTabEnabled: true }).commerceAllowed).toBe(false); });
  it('hidden shows nothing at all', () => { const d = nav({ areas: ['HIDDEN'] }); expect(d.homeCard).toBeNull(); expect(d.discoverMode).toBe('NONE'); });
  it('a mix: one active area opens discovery even if others are coming soon', () => { expect(nav({ areas: ['COMING_SOON', 'ACTIVE'], discoverTabEnabled: true }).discoverMode).toBe('OPEN'); });
  it('paused and maintenance explain and stop commerce, with safe return links', () => {
    for (const v of ['PAUSED', 'MAINTENANCE'] as Visibility[]) {
      const d = nav({ areas: [v], discoverTabEnabled: true });
      expect(d.discoverMode).toBe('UNAVAILABLE'); expect(d.discoverReason).toBe(v); expect(d.commerceAllowed).toBe(false); expect(d.fallbackLinks).toEqual(['home', 'appointments']); expect(d.tabs).toEqual(CORE_TABS);
    }
  });
  it('an old build keeps core tabs and gets an explicit reason', () => { const d = nav({ areas: ['ACTIVE'], discoverTabEnabled: true, buildSupportsDiscover: false }); expect(d.tabs).toEqual(CORE_TABS); expect(d.discoverReason).toBe('BUILD_TOO_OLD'); expect(d.commerceAllowed).toBe(false); });
  it('untrusted config falls back to safe core access with no commerce and no invented teaser', () => {
    const d = nav({ areas: ['ACTIVE'], discoverTabEnabled: true, configTrusted: false });
    expect(d.tabs).toEqual(CORE_TABS); expect(d.commerceAllowed).toBe(false); expect(d.homeCard).toBeNull(); expect(d.discoverReason).toBe('CONFIG_UNTRUSTED');
  });
  it('empty area list is treated as hidden', () => { expect(nav({ areas: [] }).discoverMode).toBe('NONE'); });
  it('never exceeds five tabs, ids unique and ordered, across the whole state space', () => {
    for (const a of VISIBILITIES) for (const b of VISIBILITIES) for (const aud of ['PUBLIC', 'INVITED'] as const) for (const en of [true, false]) for (const bs of [true, false]) for (const ct of [true, false]) {
      const d = nav({ areas: [a, b], audience: aud, discoverTabEnabled: en, buildSupportsDiscover: bs, configTrusted: ct });
      expect(assertTabs(d.tabs)).toBe(true);
      if (d.tabs.includes('discover')) expect(d.commerceAllowed).toBe(true);
      if (d.commerceAllowed) { expect(ct).toBe(true); expect(bs).toBe(true); }
    }
  });
});

describe('P05 selection continuity', () => {
  const prev = { tab: 'appointments' as const, subjectId: 'dep-1', scroll: 420, inFlight: false };
  it('keeps tab, scroll and subject when the tab set changes but the tab remains', () => {
    const r = reconcileSelection(prev, ['home', 'appointments', 'passport', 'discover', 'profile'], null);
    expect(r).toMatchObject({ tab: 'appointments', subjectId: 'dep-1', scroll: 420, notice: null });
  });
  it('discover vanishing while open lands on Home with a reason and keeps the subject', () => {
    const r = reconcileSelection({ ...prev, tab: 'discover' }, CORE_TABS, 'PAUSED');
    expect(r).toMatchObject({ tab: 'home', subjectId: 'dep-1', scroll: 0, notice: 'PAUSED', deferred: false });
  });
  it('never resets an in-progress payment or draft', () => {
    const r = reconcileSelection({ ...prev, tab: 'discover', inFlight: true }, CORE_TABS, 'PAUSED');
    expect(r).toMatchObject({ tab: 'discover', deferred: true, notice: 'PAUSED', scroll: 420 });
  });
});

describe('P05 home card frequency', () => {
  it('shows first, hides during cooldown, returns after, stops at the maximum', () => {
    expect(shouldShowCard('COMING_SOON', null, T0)).toBe(true);
    let s = afterDismiss('COMING_SOON', null, T0);
    expect(shouldShowCard('COMING_SOON', s, days(CARD_COOLDOWN_DAYS - 1))).toBe(false);
    expect(shouldShowCard('COMING_SOON', s, days(CARD_COOLDOWN_DAYS))).toBe(true);
    s = afterDismiss('COMING_SOON', s, days(15)); s = afterDismiss('COMING_SOON', s, days(40));
    expect(s.dismissCount).toBe(CARD_MAX_DISMISSALS);
    expect(shouldShowCard('COMING_SOON', s, days(400))).toBe(false);
  });
  it('a new stage is new information: a different card kind shows again', () => {
    const s = afterDismiss('COMING_SOON', null, T0);
    expect(shouldShowCard('WAITLIST', s, days(1))).toBe(true);
    expect(afterDismiss('WAITLIST', s, days(1)).dismissCount).toBe(1);
  });
  it('no kind, no card', () => { expect(shouldShowCard(null, null, T0)).toBe(false); });
});

describe('P05 patient situations', () => {
  const f = (o: Partial<SituationFacts>): SituationFacts => ({ online: true, slow: false, downtime: false, providers: 0, pendingClaims: 0, invited: false, guardianOf: 0, revoked: 0, hasVisited: false, ...o });
  it('every situation has a next step and no dead end', () => {
    const cases: [Partial<SituationFacts>, string][] = [
      [{}, 'NEW_INDEPENDENT'], [{ invited: true }, 'INVITED_PATIENT'], [{ providers: 1, hasVisited: true }, 'RETURNING'], [{ hasVisited: true }, 'NO_LINKED_PROVIDER'],
      [{ pendingClaims: 1 }, 'PENDING_CLAIM'], [{ providers: 3, hasVisited: true }, 'MULTIPLE_PROVIDERS'], [{ guardianOf: 2, providers: 1 }, 'GUARDIAN'], [{ revoked: 1, providers: 1 }, 'REVOKED_ACCESS'],
      [{ online: false }, 'OFFLINE'], [{ slow: true }, 'SLOW_NETWORK'], [{ downtime: true }, 'DOWNTIME'],
    ];
    for (const [o, want] of cases) { const v = resolveSituation(f(o)); expect(v.primary).toBe(want); expect(v.actions.length).toBeGreaterThan(0); }
    expect(new Set(cases.map((c) => c[1]))).toEqual(new Set(SITUATIONS));
  });
  it('offline plus revoked keeps both, connectivity first', () => { const v = resolveSituation(f({ online: false, revoked: 1, providers: 1 })); expect(v.primary).toBe('OFFLINE'); expect(v.also).toContain('REVOKED_ACCESS'); });
  it('downtime keeps a browser alternative', () => { expect(resolveSituation(f({ downtime: true })).actions).toContain('BROWSER_ALTERNATIVE'); });
});

import { visibilityFromLaunch, TEASER_SETTINGS } from './stage-core';
describe('interim launch to visibility adapter', () => {
  it('maps the ladder and falls back to the teaser setting only when nothing is live', () => {
    expect(visibilityFromLaunch('PAUSED', 'COMING_SOON')).toBe('PAUSED');
    expect(visibilityFromLaunch('LIMITED_PILOT', 'HIDDEN')).toBe('BETA');
    expect(visibilityFromLaunch('SOFT_LAUNCH', 'HIDDEN')).toBe('ACTIVE');
    for (const t of TEASER_SETTINGS) { expect(visibilityFromLaunch('NOT_READY', t)).toBe(t); expect(visibilityFromLaunch('UNMANAGED', t)).toBe(t); }
  });
  it('a teaser setting can never open anything live', () => { for (const t of TEASER_SETTINGS) expect(['HIDDEN', 'COMING_SOON', 'WAITLIST', 'MAINTENANCE']).toContain(visibilityFromLaunch('UNMANAGED', t)); });
});
