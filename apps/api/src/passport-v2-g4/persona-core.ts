/**
 * PASSPORT V2 s11 multiple personas: pure rules. No Nest, no Prisma, no IdP SDK.
 * Reuses Global Identity: the account `sub` and the signed token claims (acr, amr, auth_time, client id) of whichever IdP is configured (Cognito today, Keycloak where deployed).
 * Nothing here trusts a client-sent persona: the server derives the grant list from existing records and the token, then a switch is decided on those facts.
 */
import { createHash } from 'node:crypto';

export const PERSONAS = ['PERSONAL', 'PROFESSIONAL', 'BUSINESS_OWNER', 'STAFF', 'FAMILY_DELEGATE', 'PRIVILEGED_ADMIN'] as const;
export type Persona = (typeof PERSONAS)[number];
/** Audience (token client) each persona may be exercised from. A token for one audience never acts as another persona. */
export const PERSONA_AUDIENCE: Record<Persona, string> = {
  PERSONAL: 'patient', FAMILY_DELEGATE: 'patient', PROFESSIONAL: 'professional', BUSINESS_OWNER: 'business', STAFF: 'staff', PRIVILEGED_ADMIN: 'control-center',
};
export const STEP_UP_PERSONAS: readonly Persona[] = ['PRIVILEGED_ADMIN'];
/** Fresh authorisation window in seconds for a privileged transition (same 300 s as the platform step-up). */
export const FRESH_AUTH_MAX_AGE_S = 300;
const SKEW_S = 60;
const STEP_UP_ACR = 'urn:kiorex:acr:mfa';

export interface TokenFacts { sub: string; audience: string; acr?: string; amr?: string[]; authTime?: number; hasInternalRole: boolean }
export interface ContextRef { sub: string; persona: Persona; /** Whose data or which organisation this context acts for. */ subjectRef: string; orgId?: string | null; branchId?: string | null }
export interface Grants {
  personal: boolean;
  professional: { practitionerId: string } | null;
  businessOwner: string[];
  staff: Array<{ orgId: string; branchId?: string | null }>;
  /** Delegations received: scope PAY never includes clinical rights. */
  delegations: Array<{ principalSub: string; scope: Array<'PAY' | 'SCHEDULE' | 'CLINICAL'>; validTo: Date | null }>;
  admin: boolean;
}

export type SwitchDecision =
  | { allow: true; context: ContextRef; stepUpRequired: false }
  | { allow: false; reason: 'NOT_GRANTED' | 'AUDIENCE_MISMATCH' | 'STEP_UP_REQUIRED' | 'SEPARATE_ADMIN_PRINCIPAL_REQUIRED' | 'DELEGATION_EXPIRED' | 'SUBJECT_REQUIRED'; stepUpRequired: boolean };

const freshMfa = (t: TokenFacts, nowMs: number) => {
  if (t.acr !== STEP_UP_ACR || !t.amr?.includes('mfa') || typeof t.authTime !== 'number' || !Number.isFinite(t.authTime) || t.authTime <= 0) return false;
  const age = nowMs / 1000 - t.authTime;
  return age <= FRESH_AUTH_MAX_AGE_S && age >= -SKEW_S;
};

/**
 * Decide a switch into `want`. The destination must be explicit (subjectRef) and granted by the server's own facts. PRIVILEGED_ADMIN needs a principal that carries an internal role
 * (a separate admin principal; an ordinary staff or patient token is refused even if the account is also an admin elsewhere) plus fresh MFA.
 */
export function decideSwitch(token: TokenFacts, grants: Grants, want: { persona: Persona; subjectRef?: string; orgId?: string; branchId?: string }, nowMs = Date.now()): SwitchDecision {
  const deny = (reason: Extract<SwitchDecision, { allow: false }>['reason'], stepUpRequired = false): SwitchDecision => ({ allow: false, reason, stepUpRequired });
  if (token.audience !== PERSONA_AUDIENCE[want.persona]) return deny('AUDIENCE_MISMATCH');
  let subjectRef = want.subjectRef ?? '';
  switch (want.persona) {
    case 'PERSONAL': if (!grants.personal) return deny('NOT_GRANTED'); subjectRef = token.sub; break;
    case 'PROFESSIONAL': if (!grants.professional) return deny('NOT_GRANTED'); subjectRef = grants.professional.practitionerId; break;
    case 'BUSINESS_OWNER': if (!subjectRef) return deny('SUBJECT_REQUIRED'); if (!grants.businessOwner.includes(subjectRef)) return deny('NOT_GRANTED'); break;
    case 'STAFF': { if (!subjectRef) return deny('SUBJECT_REQUIRED'); const s = grants.staff.find((x) => x.orgId === subjectRef && (!want.branchId || !x.branchId || x.branchId === want.branchId)); if (!s) return deny('NOT_GRANTED'); break; }
    case 'FAMILY_DELEGATE': {
      if (!subjectRef) return deny('SUBJECT_REQUIRED');
      const d = grants.delegations.find((x) => x.principalSub === subjectRef);
      if (!d) return deny('NOT_GRANTED');
      if (d.validTo && d.validTo.getTime() <= nowMs) return deny('DELEGATION_EXPIRED');
      break;
    }
    case 'PRIVILEGED_ADMIN':
      if (!grants.admin) return deny('NOT_GRANTED');
      if (!token.hasInternalRole) return deny('SEPARATE_ADMIN_PRINCIPAL_REQUIRED');
      if (!freshMfa(token, nowMs)) return deny('STEP_UP_REQUIRED', true);
      subjectRef = 'platform';
      break;
  }
  return { allow: true, stepUpRequired: false, context: { sub: token.sub, persona: want.persona, subjectRef, orgId: want.orgId ?? (want.persona === 'STAFF' || want.persona === 'BUSINESS_OWNER' ? subjectRef : null), branchId: want.branchId ?? null } };
}

// ───────────────────────── partitioning ─────────────────────────
/** Stable opaque key of one acting context. Used as a prefix for caches, search history, drafts, push topics and deep-link state so contexts never read each other's data. */
export const partitionKey = (c: ContextRef): string => createHash('sha256').update(`${c.sub}|${c.persona}|${c.subjectRef}|${c.orgId ?? ''}|${c.branchId ?? ''}`).digest('hex').slice(0, 24);
export const scopedKey = (namespace: 'cache' | 'search' | 'draft' | 'push', c: ContextRef, id: string): string => `${namespace}:${partitionKey(c)}:${id}`;
/** A stored entry belongs to a context only if its key starts with that context's prefix. */
export const ownsKey = (key: string, c: ContextRef): boolean => key.split(':')[1] === partitionKey(c);

export interface PushSubscription { id: string; partition: string; tokenRef: string; revokedAt: Date | null }
/** Push goes only to subscriptions registered under the target's context partition. A personal alert never reaches a business or admin subscription of the same account. */
export const pushTargets = (subs: PushSubscription[], target: ContextRef): PushSubscription[] => subs.filter((s) => !s.revokedAt && s.partition === partitionKey(target));

export interface DeepLink { persona: Persona; subjectRef: string; path: string }
/** A link opened under another context is never rendered silently: the user must switch (with the usual checks) or the link is refused. */
export function openDeepLink(link: DeepLink, current: ContextRef | null): { action: 'OPEN' | 'SWITCH_REQUIRED'; switchTo?: { persona: Persona; subjectRef: string } } {
  if (current && current.persona === link.persona && current.subjectRef === link.subjectRef) return { action: 'OPEN' };
  return { action: 'SWITCH_REQUIRED', switchTo: { persona: link.persona, subjectRef: link.subjectRef } };
}
/** The banner a client must show: who is acting, in which capacity and for which destination. */
export const actingBanner = (c: ContextRef, display: { person: string; destination: string }) => ({ person: display.person, persona: c.persona, destination: display.destination, partition: partitionKey(c) });

// ───────────────────────── access rule: employment never unlocks private data ─────────────────────────
export interface DataRequest { kind: 'PERSONAL_RECORD' | 'PAYMENT' | 'SCHEDULE'; subjectSub: string; /** Server fact from the existing care relationship registry; employment is not one. */ activeCareRelationship?: boolean; consentedScope?: boolean }
/** Pure access verdict for patient-owned data from one acting context. */
export function mayAccess(c: ContextRef, grants: Pick<Grants, 'delegations'>, r: DataRequest, nowMs = Date.now()): { allow: boolean; reason: string } {
  switch (c.persona) {
    case 'PERSONAL': return c.sub === r.subjectSub ? { allow: true, reason: 'OWN_RECORD' } : { allow: false, reason: 'NOT_OWN_RECORD' };
    case 'FAMILY_DELEGATE': {
      const d = grants.delegations.find((x) => x.principalSub === r.subjectSub && x.principalSub === c.subjectRef);
      if (!d || (d.validTo && d.validTo.getTime() <= nowMs)) return { allow: false, reason: 'NO_VALID_DELEGATION' };
      const need = r.kind === 'PERSONAL_RECORD' ? 'CLINICAL' : r.kind === 'PAYMENT' ? 'PAY' : 'SCHEDULE';
      return d.scope.includes(need) ? { allow: true, reason: 'DELEGATED_SCOPE' } : { allow: false, reason: `DELEGATION_LACKS_${need}` };
    }
    case 'PROFESSIONAL': case 'STAFF': case 'BUSINESS_OWNER':
      // Treating someone requires a care relationship AND the patient's consent scope; the doctor's own record in a professional context is not theirs to open.
      if (r.kind === 'PERSONAL_RECORD') return r.activeCareRelationship && r.consentedScope && c.sub !== r.subjectSub ? { allow: true, reason: 'CARE_RELATIONSHIP' } : { allow: false, reason: c.sub === r.subjectSub ? 'USE_PERSONAL_CONTEXT' : 'NO_CARE_RELATIONSHIP' };
      if (r.kind === 'SCHEDULE') return r.activeCareRelationship ? { allow: true, reason: 'CARE_RELATIONSHIP' } : { allow: false, reason: 'NO_CARE_RELATIONSHIP' };
      return { allow: false, reason: 'PAYMENT_NOT_IN_THIS_CONTEXT' };
    case 'PRIVILEGED_ADMIN': return { allow: false, reason: 'ADMIN_HAS_NO_ROUTINE_PATIENT_ACCESS' };
  }
}

// ───────────────────────── sessions and sign-out ─────────────────────────
export interface ActingSession { id: string; sub: string; sid: string; tabId: string; persona: Persona; partition: string; revokedAt: Date | null; expiresAt: Date }
/** Signing out of the privileged context ends every admin context of that principal in every tab at once and leaves other personas alone. */
export function signOutPersona(sessions: ActingSession[], sub: string, persona: Persona, at: Date): { revoked: string[]; remaining: string[] } {
  const revoked: string[] = [], remaining: string[] = [];
  for (const s of sessions) {
    if (s.revokedAt) continue;
    if (s.sub === sub && s.persona === persona) revoked.push(s.id); else remaining.push(s.id);
  }
  void at;
  return { revoked, remaining };
}
/** Full sign-out (shared device): every context of the account on that browser session. */
export const signOutAll = (sessions: ActingSession[], sub: string, sid: string) => sessions.filter((s) => !s.revokedAt && s.sub === sub && s.sid === sid).map((s) => s.id);
/** A tab polls this; a revoked or expired context must clear its drafts and caches for that partition. */
export const sessionLive = (s: ActingSession, at: Date): { live: boolean; clearPartition: boolean } => { const live = !s.revokedAt && s.expiresAt > at; return { live, clearPartition: !live }; };
