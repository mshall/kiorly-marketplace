import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { STEP_UP_ACR, STEP_UP_MAX_AGE_S, isFreshStepUp, type AuthUser } from '@kiorly/platform/common/auth';
import { ApiError, forbidden } from '@kiorly/platform/common/errors';

/**
 * V4.1 Phase D1 — the single operation-policy registry for Surgical Care and Medical Travel.
 *
 * Deny by default: a handler without `@SurgicalOp(...)`, or naming an operation that is not in this registry, is refused for every caller (`SURGICAL_OPERATION_UNDECLARED`).
 * A role in `roles` is NECESSARY, never sufficient: `scope` says which relationship must additionally hold (enforced in SurgicalCareService before any read or write).
 * `stepUp` operations need a fresh MFA step-up from the signed token (acr + auth_time), enforced by SurgicalPolicyGuard; no request field is read.
 */
export const CLINICAL_ROLES = ['clinician', 'surgeon', 'doctor'] as const;
export const OPS_ROLES_SC = ['ops_admin', 'super_admin'] as const;
const CLIN = [...CLINICAL_ROLES];
const OPS = [...OPS_ROLES_SC];
const READERS = ['patient', ...CLIN, 'coordinator', ...OPS, 'finance', 'hospital_partner', 'travel_partner'];

export type ScopeKind =
  | 'NONE' // catalogue / reference data, no object
  | 'OWN_CASE' // patient owns the case, or holds a verified active representative grant
  | 'ASSIGNED_CLINICIAN' // principal is the case's assigned clinician (role is not enough)
  | 'ASSIGNED_COORDINATOR' // principal is the case's assigned coordinator (ops always allowed)
  | 'CASE_PARTICIPANT' // patient / representative / assigned clinician / assigned coordinator (ops allowed)
  | 'FACILITY_PARTNER' // ops-granted FACILITY scope row for the facility in the path
  | 'TRAVEL_PARTNER' // ops-granted TRAVEL_PARTNER scope row for the partner on the reservation / path
  | 'OPS_ONLY'; // platform operations principal

export interface OperationPolicy {
  roles: readonly string[];
  scope: ScopeKind;
  purpose: string;
  audit: boolean;
  /** Maker-checker: the checker must be a different principal than the maker of the object. */
  makerChecker?: boolean;
  stepUp?: boolean;
}

const p = (roles: readonly string[], scope: ScopeKind, purpose: string, o: Partial<OperationPolicy> = {}): OperationPolicy => ({ roles, scope, purpose, audit: false, ...o });

export const SURGICAL_POLICIES: Record<string, OperationPolicy> = {
  'registry.register': p(OPS, 'OPS_ONLY', 'maker: register a practitioner or facility record', { audit: true }),
  'registry.status': p(OPS, 'OPS_ONLY', 'checker: verify (not the maker) or suspend a registry record', { audit: true, makerChecker: true, stepUp: true }),
  'registry.affiliationRequest': p(OPS, 'OPS_ONLY', 'record an affiliation request for the facility to decide', { audit: true }),
  'registry.affiliationDecide': p(['hospital_partner'], 'FACILITY_PARTNER', 'the facility confirms or rejects an affiliation (never the practitioner or requester)', { audit: true, makerChecker: true }),
  'registry.privilegeGrant': p(['hospital_partner'], 'FACILITY_PARTNER', 'the facility grants a procedure privilege at this site', { audit: true }),
  'registry.affiliationEnd': p(OPS, 'OPS_ONLY', 'suspend or revoke an affiliation; affected cases are listed for review', { audit: true, stepUp: true }),
  'registry.eligibility': p([...CLIN, 'coordinator', ...OPS], 'NONE', 'why a practitioner, facility and procedure combination is or is not eligible'),
  'facility.resource': p(OPS, 'OPS_ONLY', 'register / deactivate a bookable facility resource', { audit: true, stepUp: true }),
  'clinical.evidenceInvalidate': p(OPS, 'OPS_ONLY', 'revoke / downgrade a clinician’s evidence and re-evaluate every affected case', { audit: true, stepUp: true }),
  'finance.caseLedger': p(['finance', ...OPS], 'OPS_ONLY', 'case payment ledger and provider allocation (no clinical data)'),
  'catalogue.read': p(READERS, 'NONE', 'discover published procedures'),
  'catalogue.draft': p(OPS, 'OPS_ONLY', 'maker: draft procedure', { audit: true }),
  'catalogue.publish': p(CLIN, 'NONE', 'checker: clinical review + publish (reviewer = principal, not the drafter)', { audit: true, makerChecker: true }),
  'package.compare': p(READERS, 'NONE', 'compare published package templates'),
  'package.create': p(OPS, 'OPS_ONLY', 'maker: draft package', { audit: true }),
  'package.publish': p(OPS, 'OPS_ONLY', 'checker: publish immutable package version', { audit: true, makerChecker: true, stepUp: true }),
  'case.create': p(['patient'], 'NONE', 'patient creates own inquiry (subject bound to principal)', { audit: true }),
  'case.list': p(['patient', ...CLIN, 'coordinator', ...OPS], 'CASE_PARTICIPANT', 'list cases the principal participates in'),
  'case.read': p(['patient', ...CLIN, 'coordinator', ...OPS], 'CASE_PARTICIPANT', 'read a case (role-specific projection)'),
  'case.workspace': p(['patient', ...CLIN, 'coordinator', 'finance', ...OPS], 'CASE_PARTICIPANT', 'case workspace (role-specific projection)'),
  'case.assignCoordinator': p(OPS, 'OPS_ONLY', 'assign coordinator', { audit: true }),
  'case.assignClinician': p(OPS, 'OPS_ONLY', 'explicit clinician (re)assignment with reason; resets consent + readiness for re-review', { audit: true, stepUp: true }),
  'case.assignFacility': p(OPS, 'OPS_ONLY', 'bind facility / organisation to the case', { audit: true }),
  'scope.grant': p(OPS, 'OPS_ONLY', 'grant or revoke a facility / travel-partner scope', { audit: true, stepUp: true }),
  'representative.grant': p(OPS, 'OPS_ONLY', 'record a verified guardian/representative grant', { audit: true, stepUp: true }),
  'clinical.assessment': p(CLIN, 'ASSIGNED_CLINICIAN', 'record assessment outcome', { audit: true }),
  'clinical.evidence': p(CLIN, 'ASSIGNED_CLINICIAN', 'record authoritative clinical evidence', { audit: true }),
  'clinical.evidenceVerify': p(OPS, 'OPS_ONLY', 'checker: verify identity + credentials/privileges of the recorded evidence (not the recording clinician)', { audit: true, makerChecker: true, stepUp: true }),
  'clinical.consent': p(CLIN, 'ASSIGNED_CLINICIAN', 'attest clinical consent (version specific)', { audit: true }),
  'clinical.consentRevoke': p(['patient', ...CLIN], 'CASE_PARTICIPANT', 'revoke clinical consent', { audit: true }),
  'clinical.readiness': p(CLIN, 'ASSIGNED_CLINICIAN', 'approve medical readiness', { audit: true }),
  'clinical.travelClearance': p(CLIN, 'ASSIGNED_CLINICIAN', 'clinician travel clearance decision', { audit: true }),
  'clinical.procedurePhase': p(CLIN, 'ASSIGNED_CLINICIAN', 'advance procedure phase', { audit: true }),
  'clinical.discharge': p(CLIN, 'ASSIGNED_CLINICIAN', 'set discharge care plan', { audit: true }),
  'clinical.returnHome': p(CLIN, 'ASSIGNED_CLINICIAN', 'return-home clearance', { audit: true }),
  'clinical.followUp': p([...CLIN, 'coordinator'], 'CASE_PARTICIPANT', 'start / complete follow-up', { audit: true }),
  'clinical.secondOpinion': p([...CLIN, 'coordinator'], 'CASE_PARTICIPANT', 'request linked second-opinion case', { audit: true }),
  'case.complication': p(['patient', ...CLIN, 'coordinator', ...OPS], 'CASE_PARTICIPANT', 'escalate complication (never blocked by money)', { audit: true }),
  'case.companion': p(['patient'], 'OWN_CASE', 'register companion without clinical access', { audit: true }),
  'case.interpreter': p(['patient', ...CLIN, 'coordinator', ...OPS], 'CASE_PARTICIPANT', 'interpreter request / assignment', { audit: true }),
  'case.linkOperation': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'link Clinic Operation external ref', { audit: true }),
  'insurance.set': p(['finance', ...OPS], 'OPS_ONLY', 'insurance domain state; AUTHORIZED needs an evidence reference', { audit: true }),
  'quote.issue': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'issue quotation from a published template', { audit: true }),
  'quote.accept': p(['patient'], 'OWN_CASE', 'accept quotation (role derived from ownership / representative grant)', { audit: true }),
  'quote.decline': p(['patient'], 'OWN_CASE', 'decline an issued quotation', { audit: true }),
  'quote.expire': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'expire a quotation past validUntil (server clock)', { audit: true }),
  'payment.fixture': p(OPS, 'OPS_ONLY', 'SYNTHETIC-ONLY deposit fixture (fails closed outside an explicit synthetic environment)', { audit: true, stepUp: true }),
  'ops.controlCenter': p(OPS, 'OPS_ONLY', 'operations control centre'),
  'ai.assist': p(READERS, 'NONE', 'AI admin-assist intent check (role derived from principal)'),
  'finance.scenario': p(['finance', ...OPS], 'NONE', 'illustrative commercial scenario'),
  'finance.refundPreview': p(['finance', ...OPS], 'NONE', 'component refund preview'),
  'finance.economics': p(OPS, 'NONE', 'SIMULATION from a caller snapshot (never authoritative)'),
  'finance.caseEconomics': p(OPS, 'OPS_ONLY', 'authoritative case economics read model (E3)'),
  'partner.hospitalCases': p(['hospital_partner', ...OPS], 'FACILITY_PARTNER', 'facility-scoped queue (no intake, no evidence)'),
  'facility.hold': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'facility hold on a real interval', { audit: true }),
  'facility.holdConfirm': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'confirm facility hold', { audit: true }),
  'facility.holdExpire': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'expire facility hold (server clock)', { audit: true }),
  'facility.holdCancel': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'cancel facility hold', { audit: true }),
  'facility.holdExtend': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'extend facility hold within bounds', { audit: true }),
  'travel.create': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'MANUAL-mode reservation', { audit: true }),
  'travel.expire': p(['coordinator', 'travel_partner', ...OPS], 'TRAVEL_PARTNER', 'expire travel hold (server clock)', { audit: true }),
  'travel.confirm': p(['coordinator', 'travel_partner', ...OPS], 'TRAVEL_PARTNER', 'confirm MANUAL reservation (server clock)', { audit: true }),
  'travel.extend': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'extend accommodation', { audit: true }),
  'travel.partnerQueue': p(['travel_partner', ...OPS], 'TRAVEL_PARTNER', 'logistics-only partner queue'),
  'travel.disruption': p(['coordinator', ...OPS], 'ASSIGNED_COORDINATOR', 'plan disruption (no automatic medical reschedule)', { audit: true }),
};

export const SURGICAL_OP_KEY = 'kx:surgical-op';
export const SurgicalOp = (op: keyof typeof SURGICAL_POLICIES | string) => SetMetadata(SURGICAL_OP_KEY, op);

/** Role gate of the registry. Object-level scope is enforced by the service (it needs the row). Runs after the global auth and flag guards. */
@Injectable()
export class SurgicalPolicyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(ctx: ExecutionContext): boolean {
    const op = this.reflector.get<string | undefined>(SURGICAL_OP_KEY, ctx.getHandler());
    const policy = op ? SURGICAL_POLICIES[op] : undefined;
    if (!policy) throw forbidden('SURGICAL_OPERATION_UNDECLARED', 'operation has no policy');
    const user = ctx.switchToHttp().getRequest().user as AuthUser | undefined;
    if (!user || !user.roles.some((r) => policy.roles.includes(r))) throw forbidden('SURGICAL_ROLE_DENIED', 'role not permitted for this operation');
    if (policy.stepUp) {
      if (!isFreshStepUp(user)) throw new ApiError(401, 'STEP_UP_REQUIRED', 'This action needs a fresh MFA step-up', { acr: STEP_UP_ACR, maxAgeSeconds: STEP_UP_MAX_AGE_S });
    }
    return true;
  }
}

export const hasRole = (u: AuthUser, roles: readonly string[]) => u.roles.some((r) => roles.includes(r));
export const isOps = (u: AuthUser) => hasRole(u, OPS);
export const isClinician = (u: AuthUser) => hasRole(u, CLIN);
