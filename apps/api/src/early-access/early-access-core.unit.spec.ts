import { areaStatus, earlyAccessEvent, effectiveStatus, inviterAllowed, INVITE_CAPS, transition, validateInvite, validatePrefs } from './early-access-core';
import { CURRENT_NOTICE_VERSION, decideDelivery, WAITLIST_PURPOSE, type CampaignFact, type EntryFact } from '../passport-scale/waitlist-core';

describe('separate per-purpose choices (V7-H s12)', () => {
  it('accepts each choice on its own and nothing else', () => {
    expect(validatePrefs({ areaNotify: true })).toEqual({ ok: true, value: { areaNotify: true } });
    expect(validatePrefs({ betaInterest: false, marketingOptIn: true })).toEqual({ ok: true, value: { betaInterest: false, marketingOptIn: true } });
  });
  it.each([[{}, 'PREFS_EMPTY'], [{ areaNotify: 'yes' }, 'PREF_NOT_BOOLEAN'], [{ diagnosis: true }, 'FIELD_NOT_ALLOWED'], [{ areaNotify: 1 }, 'PREF_NOT_BOOLEAN']])('rejects %j with %s', (b, code) => {
    expect(validatePrefs(b as Record<string, unknown>)).toMatchObject({ ok: false, code });
  });
});

describe('delivery needs the matching choice at delivery time (T09)', () => {
  const camp = (purpose: CampaignFact['purpose']): CampaignFact => ({ market: 'EG', cities: ['cairo'], areas: [], interests: [], channel: 'EMAIL', language: null, cap: 10, purpose });
  const e = (o: Partial<EntryFact> = {}): EntryFact => ({ id: 'a', market: 'EG', city: 'cairo', area: null, interests: ['DENTAL'], channel: 'EMAIL', language: 'ar', status: 'ACTIVE', contactBlind: 'b', noticeVersion: CURRENT_NOTICE_VERSION, ...o });
  const open = () => true;
  it('joining alone reaches nobody: no choice means no delivery for any purpose', () => {
    for (const p of ['AREA_AVAILABILITY', 'BETA', 'MARKETING'] as const) expect(decideDelivery(camp(p), [e()], new Set(), open)[0]).toMatchObject({ decision: 'SUPPRESSED', reason: 'PURPOSE_NOT_OPTED_IN' });
  });
  it('one choice never opens another', () => {
    const only = e({ areaNotify: true });
    expect(decideDelivery(camp('AREA_AVAILABILITY'), [only], new Set(), open)[0]!.decision).toBe('WOULD_SEND');
    expect(decideDelivery(camp('MARKETING'), [only], new Set(), open)[0]).toMatchObject({ decision: 'SUPPRESSED', reason: 'PURPOSE_NOT_OPTED_IN' });
    expect(decideDelivery(camp('BETA'), [only], new Set(), open)[0]).toMatchObject({ decision: 'SUPPRESSED', reason: 'PURPOSE_NOT_OPTED_IN' });
  });
  it('a last-second unsubscribe or suppression wins over a ticked choice', () => {
    expect(decideDelivery(camp('MARKETING'), [e({ marketingOptIn: true, status: 'UNSUBSCRIBED' })], new Set(), open)[0]!.reason).toBe('UNSUBSCRIBED');
    expect(decideDelivery(camp('MARKETING'), [e({ marketingOptIn: true })], new Set(['b']), open)[0]!.reason).toBe('SUPPRESSION_LIST');
  });
  it('older campaigns without a purpose keep their behaviour', () => {
    expect(decideDelivery(camp(undefined), [e()], new Set(), open)[0]!.decision).toBe('WOULD_SEND');
  });
  it('the waitlist purpose constant is unchanged', () => { expect(WAITLIST_PURPOSE).toBe('MARKET_LAUNCH_NOTICE'); });
});

describe('area status: aggregated, opted-in, small cohorts suppressed', () => {
  const base = { gateAllowed: false, gateState: 'NOT_READY', optedInDemand: 0, verifiedProviders: 0, bookableProviders: 0, confirmedSlotProviders: 0 };
  it('hides a cohort below K and shows it at K', () => {
    expect(areaStatus({ ...base, optedInDemand: 4 })).toMatchObject({ interestedCount: null, interestedSuppressed: true });
    expect(areaStatus({ ...base, optedInDemand: 5 })).toMatchObject({ interestedCount: 5, interestedSuppressed: false });
    expect(areaStatus({ ...base, optedInDemand: 0 }).interestedCount).toBeNull();
  });
  it('never promises a date or a position', () => { expect(areaStatus(base)).toMatchObject({ promisesDate: false, promisesPosition: false }); expect(Object.keys(areaStatus(base))).not.toEqual(expect.arrayContaining(['date', 'position', 'eta'])); });
  it('open needs the gate AND a bookable provider; otherwise honest coming-soon / not-open / paused', () => {
    expect(areaStatus({ ...base, gateAllowed: true, gateState: 'PUBLIC_LAUNCH', verifiedProviders: 2, bookableProviders: 1, confirmedSlotProviders: 1 }).state).toBe('OPEN');
    expect(areaStatus({ ...base, gateAllowed: true, gateState: 'PUBLIC_LAUNCH', verifiedProviders: 2 }).state).toBe('COMING_SOON');
    expect(areaStatus({ ...base, gateAllowed: false, gateState: 'LIMITED_PILOT' }).state).toBe('COMING_SOON');
    expect(areaStatus(base).state).toBe('NOT_OPEN');
    expect(areaStatus({ ...base, gateState: 'PAUSED', verifiedProviders: 3, bookableProviders: 3 }).state).toBe('PAUSED');
  });
});

describe('invitations are referrals, not permissions (P1)', () => {
  it('validates the four kinds and refuses any extra field (no message, no record, no diagnosis)', () => {
    expect(validateInvite({ kind: 'FAMILY', channel: 'EMAIL', contact: ' Sara@Example.com ' })).toMatchObject({ ok: true, value: { kind: 'FAMILY', contact: 'sara@example.com' } });
    expect(validateInvite({ kind: 'DOCTOR', channel: 'SMS', contact: '+20 100 123 4567' })).toMatchObject({ ok: true, value: { contact: '+201001234567' } });
    for (const f of ['message', 'recordId', 'diagnosis', 'permission', 'name']) expect(validateInvite({ kind: 'FRIEND', channel: 'EMAIL', contact: 'a@b.co', [f]: 'x' })).toMatchObject({ ok: false, code: 'FIELD_NOT_ALLOWED', field: f });
  });
  it('a provider request names an area and a care type, never a person', () => {
    expect(validateInvite({ kind: 'PROVIDER_REQUEST', city: 'cairo', area: 'maadi', serviceInterest: 'DENTAL' })).toMatchObject({ ok: true, value: { contact: null, serviceInterest: 'DENTAL' } });
    expect(validateInvite({ kind: 'PROVIDER_REQUEST', city: 'cairo', serviceInterest: 'DENTAL', contact: 'a@b.co' })).toMatchObject({ ok: false, code: 'CONTACT_NOT_NEEDED' });
    expect(validateInvite({ kind: 'PROVIDER_REQUEST', city: 'cairo', serviceInterest: 'DIABETES' })).toMatchObject({ ok: false, code: 'SERVICE_INVALID' });
    expect(validateInvite({ kind: 'PROVIDER_REQUEST', serviceInterest: 'DENTAL' })).toMatchObject({ ok: false, code: 'CITY_REQUIRED' });
  });
  it.each([[{ kind: 'X' }, 'KIND_INVALID'], [{ kind: 'FAMILY', channel: 'FAX', contact: 'x' }, 'CHANNEL_INVALID'], [{ kind: 'FAMILY', channel: 'EMAIL', contact: 'nope' }, 'CONTACT_INVALID'], [{ kind: 'FAMILY', channel: 'SMS', contact: '0100' }, 'CONTACT_INVALID']])('rejects %j with %s', (b, code) => {
    expect(validateInvite(b as Record<string, unknown>)).toMatchObject({ ok: false, code });
  });
  const now = new Date('2026-12-20T10:00:00Z'); const past = new Date('2026-12-19T10:00:00Z'); const future = new Date('2026-12-30T10:00:00Z');
  it('expiry: a pending invitation past its time reads as expired and cannot be accepted', () => {
    expect(effectiveStatus('PENDING', past, now)).toBe('EXPIRED'); expect(effectiveStatus('PENDING', future, now)).toBe('PENDING'); expect(effectiveStatus('ACCEPTED', past, now)).toBe('ACCEPTED');
    expect(transition('EXPIRED', 'ACCEPT')).toEqual({ ok: false, code: 'INVITE_EXPIRED' });
  });
  it('only a pending invitation changes: decline, revoke and accept are final', () => {
    expect(transition('PENDING', 'ACCEPT')).toEqual({ ok: true, to: 'ACCEPTED' }); expect(transition('PENDING', 'DECLINE')).toEqual({ ok: true, to: 'DECLINED' }); expect(transition('PENDING', 'REVOKE')).toEqual({ ok: true, to: 'REVOKED' });
    for (const s of ['ACCEPTED', 'DECLINED', 'REVOKED'] as const) expect(transition(s, 'ACCEPT')).toEqual({ ok: false, code: 'INVITE_NOT_PENDING' });
  });
  it('abuse controls cap invitations per inviter per day and pending in total', () => {
    expect(inviterAllowed({ today: 0, pending: 0 })).toEqual({ ok: true });
    expect(inviterAllowed({ today: INVITE_CAPS.perInviterPerDay, pending: 0 })).toEqual({ ok: false, code: 'INVITE_DAILY_CAP' });
    expect(inviterAllowed({ today: 1, pending: INVITE_CAPS.perInviterPending })).toEqual({ ok: false, code: 'INVITE_PENDING_CAP' });
  });
});

describe('privacy-safe analytics for early access (T09)', () => {
  it('only step words, never a contact, id, token, city or free text', () => {
    expect(earlyAccessEvent('joined')).toEqual({ event: 'ea_joined' });
    expect(earlyAccessEvent('sara@example.com')).toBeNull(); expect(earlyAccessEvent('joined:cairo')).toBeNull();
  });
});
