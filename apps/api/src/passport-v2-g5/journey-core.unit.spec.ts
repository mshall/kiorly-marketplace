import { MAX_PROOF_ATTEMPTS, changeLocale, decideBind, decideResume, decideUpdate, draftKey, mayRestoreDraft, newProof, newSecret, resumeLink, revalidate, sha256, validateSnapshot, type JourneyFacts, type LiveFacts, type Snapshot } from './journey-core';

const NOW = new Date('2026-12-18T10:00:00Z');
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({ serviceCode: 'cbc', orgId: 'org1', branchId: 'b1', providerId: null, slotIds: ['s1'], startsAt: '2026-12-19T09:00:00Z', locale: 'ar',
  quote: { quoteId: 'q1', priceMinor: 25000, currency: 'EGP', planId: null, quotedAt: '2026-12-18T09:55:00Z', validUntil: '2026-12-18T10:10:00Z', availabilityVersion: 3 }, ...o });
const live = (o: Partial<LiveFacts> = {}): LiveFacts => ({ slots: [{ id: 's1', free: true, blocked: false, startsAt: '2026-12-19T09:00:00Z' }], price: { priceMinor: 25000, currency: 'EGP', availabilityVersion: 3 }, planActive: null, patientEligible: null, patientMatchesProfile: true, ...o });
const facts = (secret: string, proof: string | null, session: string, o: Partial<JourneyFacts> = {}): JourneyFacts => ({ state: 'OPEN', expiresAt: new Date('2026-12-18T10:30:00Z'), rev: 1, attempts: 0, boundSub: null, secretHash: sha256(secret), proofHash: proof ? sha256(proof) : null, sessionHash: sha256(session), now: NOW, ...o });

describe('s17 snapshot allow-list', () => {
  it('accepts the permitted selection and refuses identity, health or form fields', () => {
    expect(validateSnapshot(snap() as never).ok).toBe(true);
    for (const k of ['patientName', 'nationalId', 'phone', 'diagnosis', 'form', 'dob']) expect(validateSnapshot({ ...snap(), [k]: 'x' } as never)).toEqual({ ok: false, code: 'FIELD_NOT_ALLOWED', field: k });
    expect(validateSnapshot({ ...snap(), quote: { ...snap().quote, card: '4111' } } as never)).toMatchObject({ ok: false, field: 'quote.card' });
    expect(validateSnapshot({ ...snap(), serviceCode: 'I have diabetes, book me' } as never)).toMatchObject({ ok: false, field: 'serviceCode' });
    expect(validateSnapshot({ ...snap(), locale: 'de' } as never)).toMatchObject({ ok: false, field: 'locale' });
  });
});

describe('s17 secure cross-device resume', () => {
  const secret = newSecret(), proof = newProof(), session = newSecret();
  it('secrets are opaque, proof is 6 digits, the link keeps the secret in the fragment', () => {
    expect(secret.length).toBeGreaterThanOrEqual(43); expect(proof).toMatch(/^\d{6}$/);
    const l = resumeLink('https://kiorly.test/', secret); expect(l).toBe(`https://kiorly.test/resume#t=${secret}`); expect(l.split('#')[0]).not.toContain(secret);
  });
  it('same device (matching session) resumes without the proof; another device needs it', () => {
    expect(decideResume(facts(secret, proof, session), { secret, sessionSecret: session }).ok).toBe(true);
    expect(decideResume(facts(secret, proof, session), { secret, sessionSecret: 'other' })).toMatchObject({ ok: false, code: 'PROOF_REQUIRED' });
    expect(decideResume(facts(secret, proof, session), { secret, proof: '000000' === proof ? '111111' : '000000' })).toMatchObject({ ok: false, code: 'PROOF_INVALID' });
    expect(decideResume(facts(secret, proof, session), { secret, proof })).toEqual({ ok: true, rotateSession: true, needsProof: false });
  });
  it('wrong secret, expiry, attempt lockout, committed and revoked are refused', () => {
    expect(decideResume(facts(secret, proof, session), { secret: 'nope', sessionSecret: session })).toMatchObject({ ok: false, code: 'SECRET_INVALID' });
    expect(decideResume(facts(secret, proof, session, { expiresAt: new Date('2026-12-18T09:59:00Z') }), { secret, proof })).toMatchObject({ code: 'EXPIRED' });
    expect(decideResume(facts(secret, proof, session, { attempts: MAX_PROOF_ATTEMPTS }), { secret, proof })).toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    expect(decideResume(facts(secret, proof, session, { state: 'COMMITTED' }), { secret, proof })).toMatchObject({ code: 'ALREADY_COMMITTED' });
    expect(decideResume(facts(secret, proof, session, { state: 'REVOKED' }), { secret, proof })).toMatchObject({ code: 'REVOKED' });
  });
  it('a journey bound to one patient never resumes for a different returning user or an anonymous visitor', () => {
    const f = facts(secret, proof, session, { boundSub: 'patient-a' });
    expect(decideResume(f, { secret, sessionSecret: session, sub: 'patient-b' })).toMatchObject({ code: 'BOUND_TO_OTHER_PROFILE' });
    expect(decideResume(f, { secret, sessionSecret: session, sub: null })).toMatchObject({ code: 'BOUND_TO_OTHER_PROFILE' });
    expect(decideResume(f, { secret, sessionSecret: session, sub: 'patient-a' }).ok).toBe(true);
  });
});

describe('s17 binding, back button, language, drafts', () => {
  it('binds only an authenticated, confirming subject, never over another', () => {
    expect(decideBind({ state: 'OPEN', boundSub: null }, null, true)).toEqual({ ok: false, code: 'AUTH_REQUIRED' });
    expect(decideBind({ state: 'OPEN', boundSub: null }, 'a', false)).toEqual({ ok: false, code: 'CONFIRMATION_REQUIRED' });
    expect(decideBind({ state: 'BOUND', boundSub: 'a' }, 'b', true)).toEqual({ ok: false, code: 'ALREADY_BOUND_OTHER' });
    expect(decideBind({ state: 'COMMITTED', boundSub: 'a' }, 'a', true)).toEqual({ ok: false, code: 'JOURNEY_CLOSED' });
    expect(decideBind({ state: 'OPEN', boundSub: null }, 'a', true)).toEqual({ ok: true });
  });
  it('browser back (older revision) cannot overwrite; a valid patch bumps the revision; a bad patch is refused', () => {
    expect(decideUpdate({ state: 'OPEN', rev: 3 }, 2, { locale: 'en' }, snap())).toEqual({ ok: false, code: 'STALE_REVISION' });
    const ok = decideUpdate({ state: 'OPEN', rev: 3 }, 3, { locale: 'en' }, snap()); expect(ok).toMatchObject({ ok: true, rev: 4 });
    expect(decideUpdate({ state: 'OPEN', rev: 3 }, 3, { phone: '1' }, snap())).toMatchObject({ ok: false, code: 'FIELD_NOT_ALLOWED' });
    expect(decideUpdate({ state: 'EXPIRED', rev: 3 }, 3, {}, snap())).toEqual({ ok: false, code: 'JOURNEY_CLOSED' });
  });
  it('language change keeps the quote and selection', () => {
    const s = changeLocale(snap(), 'fr')!; expect(s.locale).toBe('fr'); expect(s.quote).toEqual(snap().quote); expect(s.slotIds).toEqual(['s1']); expect(changeLocale(snap(), 'xx')).toBeNull();
  });
  it('a draft is only restorable by the profile that wrote it', () => {
    expect(mayRestoreDraft('a', 'a')).toBe(true); expect(mayRestoreDraft('a', 'b')).toBe(false); expect(mayRestoreDraft('a', null)).toBe(false); expect(mayRestoreDraft(null, null)).toBe(false);
    expect(draftKey('a', 'j1')).not.toBe(draftKey('b', 'j1')); expect(draftKey('a', 'j1')).not.toContain('a|');
  });
});

describe('s17 revalidation before commitment', () => {
  it('passes when nothing changed', () => { expect(revalidate(snap(), live(), NOW)).toMatchObject({ ok: true, reasons: [] }); });
  it('stale quote: expiry shows alternatives', () => {
    const r = revalidate(snap(), live(), new Date('2026-12-18T10:20:00Z')); expect(r.reasons).toContain('QUOTE_EXPIRED'); expect(r.showAlternatives).toBe(true);
  });
  it('price drift needs an explicit reconfirmation with the delta, never a silent charge', () => {
    const r = revalidate(snap(), live({ price: { priceMinor: 30000, currency: 'EGP', availabilityVersion: 3 } }), NOW);
    expect(r).toMatchObject({ ok: false, needsReconfirm: true, priceDelta: 5000 }); expect(r.reasons).toEqual(['PRICE_CHANGED']);
    expect(revalidate(snap(), live({ price: { priceMinor: 25000, currency: 'USD', availabilityVersion: 3 } }), NOW).reasons).toContain('CURRENCY_CHANGED');
  });
  it('slot taken, blocked, past; plan not active; patient not eligible or changed', () => {
    expect(revalidate(snap(), live({ slots: [{ id: 's1', free: false, blocked: false, startsAt: '2026-12-19T09:00:00Z' }] }), NOW).reasons).toContain('SLOT_TAKEN');
    expect(revalidate(snap(), live({ slots: [{ id: 's1', free: true, blocked: true, startsAt: '2026-12-19T09:00:00Z' }] }), NOW).reasons).toContain('SLOT_BLOCKED');
    expect(revalidate(snap(), live({ slots: [] }), NOW).reasons).toContain('SLOT_TAKEN');
    const withPlan = snap({ quote: { ...snap().quote!, planId: 'plan1' } });
    expect(revalidate(withPlan, live({ planActive: false }), NOW)).toMatchObject({ needsReconfirm: true }); expect(revalidate(withPlan, live({ planActive: true }), NOW).ok).toBe(true);
    expect(revalidate(snap(), live({ patientEligible: false, patientMatchesProfile: false }), NOW).reasons).toEqual(expect.arrayContaining(['PATIENT_NOT_ELIGIBLE', 'PATIENT_CHANGED']));
  });
});
