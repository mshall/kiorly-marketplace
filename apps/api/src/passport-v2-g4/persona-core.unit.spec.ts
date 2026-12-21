import { STEP_UP_ACR } from '@kiorly/platform/common/auth';
import { actingBanner, decideSwitch, mayAccess, openDeepLink, ownsKey, partitionKey, pushTargets, scopedKey, sessionLive, signOutAll, signOutPersona, type ActingSession, type ContextRef, type Grants, type TokenFacts } from './persona-core';

const now = Date.parse('2026-12-18T10:00:00Z');
const tok = (o: Partial<TokenFacts> = {}): TokenFacts => ({ sub: 'u1', audience: 'patient', hasInternalRole: false, ...o });
const grants = (o: Partial<Grants> = {}): Grants => ({ personal: true, professional: { practitionerId: 'pr1' }, businessOwner: ['org1'], staff: [{ orgId: 'org2' }], delegations: [], admin: false, ...o });
const mfa = (ageS: number) => ({ acr: STEP_UP_ACR, amr: ['pwd', 'mfa'], authTime: now / 1000 - ageS });

describe('s11 switching', () => {
  it('derives the destination on the server and refuses a persona from the wrong audience', () => {
    expect(decideSwitch(tok(), grants(), { persona: 'PERSONAL' }, now)).toMatchObject({ allow: true, context: { persona: 'PERSONAL', subjectRef: 'u1' } });
    expect(decideSwitch(tok(), grants(), { persona: 'PROFESSIONAL' }, now)).toEqual({ allow: false, reason: 'AUDIENCE_MISMATCH', stepUpRequired: false });
    expect(decideSwitch(tok({ audience: 'professional' }), grants(), { persona: 'PROFESSIONAL', subjectRef: 'someone-elses' }, now)).toMatchObject({ allow: true, context: { subjectRef: 'pr1' } });
  });
  it('business owner and staff need an actual grant for that organisation', () => {
    expect(decideSwitch(tok({ audience: 'business' }), grants(), { persona: 'BUSINESS_OWNER', subjectRef: 'org9' }, now)).toMatchObject({ allow: false, reason: 'NOT_GRANTED' });
    expect(decideSwitch(tok({ audience: 'business' }), grants(), { persona: 'BUSINESS_OWNER' }, now)).toMatchObject({ allow: false, reason: 'SUBJECT_REQUIRED' });
    expect(decideSwitch(tok({ audience: 'staff' }), grants(), { persona: 'STAFF', subjectRef: 'org2' }, now)).toMatchObject({ allow: true });
    expect(decideSwitch(tok({ audience: 'staff' }), grants(), { persona: 'STAFF', subjectRef: 'org1' }, now)).toMatchObject({ allow: false });
  });
  it('privileged admin needs a separate admin principal and fresh MFA, and an old session is asked to step up', () => {
    const g = grants({ admin: true });
    expect(decideSwitch(tok({ audience: 'control-center', ...mfa(10) }), g, { persona: 'PRIVILEGED_ADMIN' }, now)).toMatchObject({ allow: false, reason: 'SEPARATE_ADMIN_PRINCIPAL_REQUIRED' });
    expect(decideSwitch(tok({ audience: 'control-center', hasInternalRole: true, ...mfa(900) }), g, { persona: 'PRIVILEGED_ADMIN' }, now)).toEqual({ allow: false, reason: 'STEP_UP_REQUIRED', stepUpRequired: true });
    expect(decideSwitch(tok({ audience: 'control-center', hasInternalRole: true, acr: 'pwd', authTime: now / 1000 }), g, { persona: 'PRIVILEGED_ADMIN' }, now)).toMatchObject({ reason: 'STEP_UP_REQUIRED' });
    expect(decideSwitch(tok({ audience: 'control-center', hasInternalRole: true, ...mfa(10) }), g, { persona: 'PRIVILEGED_ADMIN' }, now)).toMatchObject({ allow: true });
    expect(decideSwitch(tok({ audience: 'control-center', hasInternalRole: true, ...mfa(-3600) }), g, { persona: 'PRIVILEGED_ADMIN' }, now)).toMatchObject({ reason: 'STEP_UP_REQUIRED' });
  });
  it('an expired delegation cannot be entered', () => {
    const g = grants({ delegations: [{ principalSub: 'mum', scope: ['PAY'], validTo: new Date(now - 1000) }] });
    expect(decideSwitch(tok(), g, { persona: 'FAMILY_DELEGATE', subjectRef: 'mum' }, now)).toMatchObject({ reason: 'DELEGATION_EXPIRED' });
  });
});

describe('s11 doctor receiving private care, family payer, employment', () => {
  const personal: ContextRef = { sub: 'doc', persona: 'PERSONAL', subjectRef: 'doc' };
  const professional: ContextRef = { sub: 'doc', persona: 'PROFESSIONAL', subjectRef: 'pr1', orgId: 'org2' };
  it('the doctor reads their own record only as a patient and the treating clinician needs relationship plus consent', () => {
    expect(mayAccess(personal, { delegations: [] }, { kind: 'PERSONAL_RECORD', subjectSub: 'doc' }).allow).toBe(true);
    expect(mayAccess(professional, { delegations: [] }, { kind: 'PERSONAL_RECORD', subjectSub: 'doc' })).toEqual({ allow: false, reason: 'USE_PERSONAL_CONTEXT' });
    const colleague: ContextRef = { sub: 'col', persona: 'STAFF', subjectRef: 'org2', orgId: 'org2' };
    expect(mayAccess(colleague, { delegations: [] }, { kind: 'PERSONAL_RECORD', subjectSub: 'doc' })).toEqual({ allow: false, reason: 'NO_CARE_RELATIONSHIP' });
    expect(mayAccess(colleague, { delegations: [] }, { kind: 'PERSONAL_RECORD', subjectSub: 'doc', activeCareRelationship: true, consentedScope: false }).allow).toBe(false);
    expect(mayAccess(colleague, { delegations: [] }, { kind: 'PERSONAL_RECORD', subjectSub: 'doc', activeCareRelationship: true, consentedScope: true }).allow).toBe(true);
  });
  it('a family payer pays but never reads clinical data', () => {
    const payer: ContextRef = { sub: 'son', persona: 'FAMILY_DELEGATE', subjectRef: 'mum' };
    const g = { delegations: [{ principalSub: 'mum', scope: ['PAY' as const], validTo: null }] };
    expect(mayAccess(payer, g, { kind: 'PAYMENT', subjectSub: 'mum' }).allow).toBe(true);
    expect(mayAccess(payer, g, { kind: 'PERSONAL_RECORD', subjectSub: 'mum' })).toEqual({ allow: false, reason: 'DELEGATION_LACKS_CLINICAL' });
    expect(mayAccess(payer, g, { kind: 'PERSONAL_RECORD', subjectSub: 'someone-else' }).allow).toBe(false);
  });
  it('privileged admin has no routine patient access', () => {
    expect(mayAccess({ sub: 'a', persona: 'PRIVILEGED_ADMIN', subjectRef: 'platform' }, { delegations: [] }, { kind: 'PERSONAL_RECORD', subjectSub: 'p' }).allow).toBe(false);
  });
});

describe('s11 partitioning', () => {
  const a: ContextRef = { sub: 'u1', persona: 'PERSONAL', subjectRef: 'u1' }, b: ContextRef = { sub: 'u1', persona: 'STAFF', subjectRef: 'org2', orgId: 'org2' };
  it('keys differ per context and are not readable back to the account', () => {
    expect(partitionKey(a)).not.toBe(partitionKey(b));
    expect(partitionKey(a)).toBe(partitionKey({ ...a }));
    expect(scopedKey('draft', a, 'x')).not.toContain('u1');
    expect(ownsKey(scopedKey('cache', a, 'k'), a)).toBe(true);
    expect(ownsKey(scopedKey('cache', a, 'k'), b)).toBe(false);
  });
  it('push goes only to the matching partition and skips revoked subscriptions', () => {
    const subs = [{ id: '1', partition: partitionKey(a), tokenRef: 't1', revokedAt: null }, { id: '2', partition: partitionKey(b), tokenRef: 't2', revokedAt: null }, { id: '3', partition: partitionKey(a), tokenRef: 't3', revokedAt: new Date() }];
    expect(pushTargets(subs, a).map((s) => s.id)).toEqual(['1']);
  });
  it('a deep link under another context asks for a switch and never opens silently', () => {
    expect(openDeepLink({ persona: 'STAFF', subjectRef: 'org2', path: '/queue' }, a)).toEqual({ action: 'SWITCH_REQUIRED', switchTo: { persona: 'STAFF', subjectRef: 'org2' } });
    expect(openDeepLink({ persona: 'STAFF', subjectRef: 'org2', path: '/queue' }, b)).toEqual({ action: 'OPEN' });
    expect(openDeepLink({ persona: 'STAFF', subjectRef: 'org2', path: '/q' }, null).action).toBe('SWITCH_REQUIRED');
  });
  it('the banner names person, persona and destination', () => {
    expect(actingBanner(b, { person: 'Dr Sinan', destination: 'Nile Clinic' })).toMatchObject({ person: 'Dr Sinan', persona: 'STAFF', destination: 'Nile Clinic' });
  });
});

describe('s11 admin sign-out in parallel tabs', () => {
  const s = (id: string, persona: ActingSession['persona'], tabId: string, extra: Partial<ActingSession> = {}): ActingSession => ({ id, sub: 'u1', sid: 'sid1', tabId, persona, partition: 'p', revokedAt: null, expiresAt: new Date('2027-01-01'), ...extra });
  it('ends every admin tab and leaves personal tabs alone', () => {
    const r = signOutPersona([s('1', 'PRIVILEGED_ADMIN', 't1'), s('2', 'PRIVILEGED_ADMIN', 't2'), s('3', 'PERSONAL', 't3')], 'u1', 'PRIVILEGED_ADMIN', new Date());
    expect(r).toEqual({ revoked: ['1', '2'], remaining: ['3'] });
  });
  it('shared-device sign-out ends every context of that browser session; a revoked tab clears its partition', () => {
    expect(signOutAll([s('1', 'PERSONAL', 't1'), s('2', 'STAFF', 't2'), s('3', 'STAFF', 't3', { sid: 'other' })], 'u1', 'sid1')).toEqual(['1', '2']);
    expect(sessionLive(s('1', 'PERSONAL', 't', { revokedAt: new Date() }), new Date())).toEqual({ live: false, clearPartition: true });
    expect(sessionLive(s('1', 'PERSONAL', 't'), new Date('2026-12-18'))).toEqual({ live: true, clearPartition: false });
  });
});
