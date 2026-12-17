import { CURRENT_NOTICE_VERSION, decideDelivery, maskContact, normaliseContact, SERVICE_INTERESTS, validateSignup, WAITLIST_PURPOSE, type CampaignFact, type EntryFact } from './waitlist-core';

const good = { market: 'eg', city: 'Cairo', area: 'maadi', interests: ['DENTAL', 'LAB_TESTS'], channel: 'EMAIL', language: 'ar', contact: ' Sara@Example.COM ', purpose: WAITLIST_PURPOSE, noticeVersion: CURRENT_NOTICE_VERSION, consent: true };

describe('waitlist signup rules (s24)', () => {
  it('accepts a valid signup and normalises market, city, interests and contact', () => {
    const r = validateSignup(good);
    expect(r).toEqual({ ok: true, value: { market: 'EG', city: 'cairo', area: 'maadi', interests: ['DENTAL', 'LAB_TESTS'], channel: 'EMAIL', language: 'ar', contact: 'sara@example.com' } });
  });
  it.each([
    [{ consent: false }, 'CONSENT_REQUIRED'], [{ consent: undefined }, 'CONSENT_REQUIRED'], [{ purpose: 'MARKETING' }, 'PURPOSE_MISMATCH'], [{ noticeVersion: 'old' }, 'NOTICE_VERSION_UNKNOWN'],
    [{ interests: ['DIABETES'] }, 'INTEREST_NOT_ALLOWED'], [{ interests: [] }, 'INTERESTS_INVALID'], [{ channel: 'FAX' }, 'CHANNEL_INVALID'], [{ language: 'de' }, 'LANGUAGE_INVALID'],
    [{ contact: 'not-an-email' }, 'CONTACT_INVALID'], [{ city: 'Cairo; DROP' }, 'CITY_INVALID'], [{ market: 'EGY' }, 'MARKET_INVALID'],
  ])('rejects %j with %s', (patch, code) => { expect(validateSignup({ ...good, ...patch })).toMatchObject({ ok: false, code }); });
  it('refuses any field beyond the allowed ones: no free text, no medical reason, no profile', () => {
    for (const f of ['notes', 'reason', 'condition', 'age', 'name', 'diagnosis']) expect(validateSignup({ ...good, [f]: 'x' })).toMatchObject({ ok: false, code: 'FIELD_NOT_ALLOWED', field: f });
  });
  it('interests are care types only: none names a condition', () => {
    expect([...SERVICE_INTERESTS]).toEqual(['DOCTOR_VISIT', 'DENTAL', 'LAB_TESTS', 'IMAGING', 'PHARMACY', 'HOME_NURSING', 'PHYSIOTHERAPY']);
  });
  it('phone contacts need E.164; masks never show the whole contact', () => {
    expect(normaliseContact('SMS', '+20 100 123 4567')).toBe('+201001234567'); expect(normaliseContact('SMS', '01001234567')).toBeNull();
    expect(maskContact('EMAIL', 'sara@example.com')).toBe('s***@example.com'); expect(maskContact('SMS', '+201001234567')).toBe('+201****67');
  });
});

describe('delivery decision at send time (s24)', () => {
  const camp: CampaignFact = { market: 'EG', cities: ['cairo'], areas: [], interests: ['DENTAL'], channel: 'EMAIL', language: null, cap: 2 };
  const e = (id: string, o: Partial<EntryFact> = {}): EntryFact => ({ id, market: 'EG', city: 'cairo', area: 'maadi', interests: ['DENTAL'], channel: 'EMAIL', language: 'ar', status: 'ACTIVE', contactBlind: `b_${id}`, noticeVersion: CURRENT_NOTICE_VERSION, ...o });
  const open = () => true;
  it('sends to matching active entries up to the cap, then stops', () => {
    const d = decideDelivery(camp, [e('1'), e('2'), e('3')], new Set(), open);
    expect(d.map((x) => [x.entryId, x.decision, x.reason])).toEqual([['1', 'WOULD_SEND', null], ['2', 'WOULD_SEND', null], ['3', 'SUPPRESSED', 'CAP_REACHED']]);
  });
  it('opt-out after scheduling: an entry that unsubscribed, was deleted or is on the suppression list is suppressed with its reason', () => {
    const d = decideDelivery(camp, [e('1', { status: 'UNSUBSCRIBED' }), e('2', { status: 'DELETED' }), e('3'), e('4', { status: 'SUPPRESSED' })], new Set(['b_3']), open);
    expect(d.map((x) => x.reason)).toEqual(['UNSUBSCRIBED', 'DELETED', 'SUPPRESSION_LIST', 'NOT_ACTIVE']);
  });
  it('region move: an entry that moved city or area after scheduling is no longer targeted', () => {
    const c2 = { ...camp, areas: ['maadi'] };
    const d = decideDelivery(c2, [e('1', { city: 'giza' }), e('2', { area: 'zamalek' }), e('3', { market: 'SA' }), e('4')], new Set(), open);
    expect(d.map((x) => x.reason)).toEqual(['REGION_MOVED', 'AREA_MOVED', 'REGION_MOVED', null]);
  });
  it('channel, language, interest, notice version and a closed launch gate each suppress', () => {
    const c = { ...camp, language: 'ar' };
    const d = decideDelivery(c, [e('1', { channel: 'SMS' }), e('2', { language: 'en' }), e('3', { interests: ['IMAGING'] }), e('4', { noticeVersion: 'old' }), e('5'), e('6')], new Set(), (x) => x.id !== '5');
    expect(d.map((x) => x.reason)).toEqual(['CHANNEL_MISMATCH', 'LANGUAGE_MISMATCH', 'NO_MATCHING_INTEREST', 'NOTICE_VERSION_OUTDATED', 'LAUNCH_GATE_CLOSED', null]);
  });
  it('repeated evaluation is stable (idempotent)', () => {
    const a = decideDelivery(camp, [e('1'), e('2', { status: 'UNSUBSCRIBED' })], new Set(), open);
    expect(decideDelivery(camp, [e('1'), e('2', { status: 'UNSUBSCRIBED' })], new Set(), open)).toEqual(a);
  });
});
