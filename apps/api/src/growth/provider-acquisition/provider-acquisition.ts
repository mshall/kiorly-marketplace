/**
 * R10-17 — Provider acquisition CRM write lifecycle (pure rules).
 *
 * Growth SoR for provider prospects. Unregistered prospect ≠ authenticated/verified provider.
 * No PHI: org trade name + opaque contact refs only. No competing CRM outside Growth.
 */

export const PAC_ENABLE_ENV = 'GROWTH_PROVIDER_ACQUISITION_CRM_ENABLED';

/** OFF by default (ADR-023). */
export function providerAcquisitionCrmEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env[PAC_ENABLE_ENV] ?? '').trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'on';
}

export function providerAcquisitionCrmDenial(env: NodeJS.ProcessEnv = process.env): {
  code: 'FEATURE_DISABLED';
  key: string;
  scope: 'env';
  message: string;
} | null {
  if (providerAcquisitionCrmEnabled(env)) return null;
  return {
    code: 'FEATURE_DISABLED',
    key: PAC_ENABLE_ENV,
    scope: 'env',
    message: `Provider acquisition CRM is off (set ${PAC_ENABLE_ENV}=true to enable)`,
  };
}

const BREAK_GLASS = ['platform_owner', 'super_admin'] as const;

export const PAC_READ_ROLES: readonly string[] = [
  ...BREAK_GLASS,
  'business_super_admin',
  'kiorly_admin',
  'kiorly_ops',
  'kiorly_sales',
];
export const PAC_WRITE_ROLES: readonly string[] = [...PAC_READ_ROLES];
export const PAC_IMPORT_ROLES: readonly string[] = [
  ...BREAK_GLASS,
  'business_super_admin',
  'kiorly_admin',
  'kiorly_ops',
];

export const PAC_STAGES = [
  'PROSPECT',
  'LEAD_IMPORTED',
  'SOURCE_SET',
  'DUPLICATE_INVESTIGATION',
  'QUALIFYING',
  'QUALIFIED',
  'OWNER_ASSIGNED',
  'CONTACT_RECORDED',
  'DEMO_SCHEDULED',
  'PROPOSAL',
  'OFFER',
  'MIGRATION_ASSESSMENT',
  'CONVERTING',
  'CONVERTED',
  'LOST',
  'RE_ENGAGING',
  'ONBOARDING_HANDOFF',
  /** R11-11 — post-conversion lifecycle (history rows are never deleted). */
  'REGISTERING',
  'REGISTERED',
  'ONBOARDING',
  'ACTIVATED',
] as const;
export type PacStage = (typeof PAC_STAGES)[number];

/** Operator-facing R11-11 lifecycle (maps many write stages onto eight phases). */
export const PAC_LIFECYCLE_PHASES = [
  'PROSPECT',
  'QUALIFICATION',
  'DEMO',
  'PROPOSAL',
  'CONVERSION',
  'REGISTRATION',
  'ONBOARDING',
  'ACTIVATION',
  'LOST',
  'RE_ENGAGING',
] as const;
export type PacLifecyclePhase = (typeof PAC_LIFECYCLE_PHASES)[number];

export const PAC_SOURCES = ['OUTBOUND', 'INBOUND', 'PARTNER', 'IMPORT', 'REFERRAL', 'EVENT', 'OTHER'] as const;
export type PacSource = (typeof PAC_SOURCES)[number];

export const PAC_VERTICALS = ['CLINIC', 'PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL', 'NURSING', 'OTHER'] as const;
export type PacVertical = (typeof PAC_VERTICALS)[number];

export const PAC_REGISTRATION_STATES = ['UNREGISTERED', 'PENDING_VERIFICATION', 'VERIFIED_PROVIDER'] as const;
export type PacRegistrationState = (typeof PAC_REGISTRATION_STATES)[number];

export const PAC_CONTACT_CHANNELS = ['EMAIL_REF', 'PHONE_REF', 'WHATSAPP_REF', 'IN_APP', 'OTHER'] as const;
export const PAC_CONTACT_OUTCOMES = ['NO_ANSWER', 'CONNECTED', 'CALLBACK', 'DECLINED', 'BOUNCED', 'OTHER'] as const;
export const PAC_MIGRATION_STATUSES = ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETE', 'NOT_APPLICABLE'] as const;
export const PAC_DUP_STATUSES = ['OPEN', 'CLEARED', 'CONFIRMED_DUPLICATE', 'SKIPPED'] as const;

/** Investigation reason codes — never a silent merge key. */
export const PAC_DUP_REASON_CODES = [
  'NAME_NORMALIZED_MATCH',
  'LINKED_ORG_MATCH',
  'CANONICAL_ORG_IDENTITY',
] as const;
export type PacDupReasonCode = (typeof PAC_DUP_REASON_CODES)[number];

export const PAC_LINKED_STAGES: readonly PacStage[] = [
  'CONVERTED',
  'ONBOARDING_HANDOFF',
  'REGISTERING',
  'REGISTERED',
  'ONBOARDING',
  'ACTIVATED',
];

/** Allowed stage transitions (deterministic write lifecycle). */
export const PAC_TRANSITIONS: Record<PacStage, readonly PacStage[]> = {
  PROSPECT: ['SOURCE_SET', 'LEAD_IMPORTED', 'DUPLICATE_INVESTIGATION', 'QUALIFYING', 'LOST'],
  LEAD_IMPORTED: ['SOURCE_SET', 'DUPLICATE_INVESTIGATION', 'QUALIFYING', 'LOST'],
  SOURCE_SET: ['DUPLICATE_INVESTIGATION', 'QUALIFYING', 'LOST'],
  DUPLICATE_INVESTIGATION: ['QUALIFYING', 'LOST', 'PROSPECT'],
  QUALIFYING: ['QUALIFIED', 'LOST', 'DUPLICATE_INVESTIGATION'],
  QUALIFIED: ['OWNER_ASSIGNED', 'CONTACT_RECORDED', 'DEMO_SCHEDULED', 'LOST'],
  OWNER_ASSIGNED: ['CONTACT_RECORDED', 'DEMO_SCHEDULED', 'PROPOSAL', 'LOST'],
  CONTACT_RECORDED: ['DEMO_SCHEDULED', 'PROPOSAL', 'LOST'],
  DEMO_SCHEDULED: ['PROPOSAL', 'OFFER', 'CONTACT_RECORDED', 'LOST'],
  PROPOSAL: ['OFFER', 'MIGRATION_ASSESSMENT', 'LOST'],
  OFFER: ['MIGRATION_ASSESSMENT', 'CONVERTING', 'LOST'],
  MIGRATION_ASSESSMENT: ['CONVERTING', 'OFFER', 'LOST'],
  CONVERTING: ['CONVERTED', 'LOST', 'ONBOARDING_HANDOFF'],
  CONVERTED: ['REGISTERING', 'ONBOARDING_HANDOFF', 'RE_ENGAGING'],
  LOST: ['RE_ENGAGING', 'PROSPECT'],
  RE_ENGAGING: ['QUALIFYING', 'CONTACT_RECORDED', 'DEMO_SCHEDULED', 'LOST'],
  ONBOARDING_HANDOFF: ['REGISTERING', 'ONBOARDING', 'CONVERTED', 'RE_ENGAGING'],
  REGISTERING: ['REGISTERED', 'LOST'],
  REGISTERED: ['ONBOARDING', 'ONBOARDING_HANDOFF', 'LOST'],
  ONBOARDING: ['ACTIVATED', 'LOST'],
  ACTIVATED: ['RE_ENGAGING'],
};

export function canTransition(from: PacStage, to: PacStage): boolean {
  return (PAC_TRANSITIONS[from] ?? []).includes(to);
}

export function assertProspectNotVerifiedProvider(registrationState: string): {
  ok: true;
} | { ok: false; code: 'PROSPECT_IS_NOT_VERIFIED_PROVIDER'; message: string } {
  if (registrationState === 'VERIFIED_PROVIDER') {
    return {
      ok: false,
      code: 'PROSPECT_IS_NOT_VERIFIED_PROVIDER',
      message: 'This row is a verified provider org link — treat as registered provider, not an unregistered prospect',
    };
  }
  return { ok: true };
}

export function registrationStateForStage(stage: PacStage, linkedOrgRef: string | null): PacRegistrationState {
  if ((PAC_LINKED_STAGES as readonly string[]).includes(stage)) {
    return linkedOrgRef ? 'PENDING_VERIFICATION' : 'UNREGISTERED';
  }
  return 'UNREGISTERED';
}

export function lifecyclePhaseOf(stage: string): PacLifecyclePhase {
  const s = stage.toUpperCase();
  if (s === 'LOST') return 'LOST';
  if (s === 'RE_ENGAGING') return 'RE_ENGAGING';
  if (s === 'ACTIVATED') return 'ACTIVATION';
  if (s === 'ONBOARDING' || s === 'ONBOARDING_HANDOFF') return 'ONBOARDING';
  if (s === 'REGISTERING' || s === 'REGISTERED') return 'REGISTRATION';
  if (s === 'CONVERTING' || s === 'CONVERTED') return 'CONVERSION';
  if (s === 'PROPOSAL' || s === 'OFFER' || s === 'MIGRATION_ASSESSMENT') return 'PROPOSAL';
  if (s === 'DEMO_SCHEDULED') return 'DEMO';
  if (s === 'QUALIFYING' || s === 'QUALIFIED' || s === 'OWNER_ASSIGNED' || s === 'CONTACT_RECORDED') return 'QUALIFICATION';
  return 'PROSPECT';
}

export function allowedActionsFor(stage: string): PacStage[] {
  const s = stage.toUpperCase() as PacStage;
  return [...(PAC_TRANSITIONS[s] ?? [])];
}

export interface PacDupCandidateInput {
  id: string;
  displayName: string;
  stage: string;
  registrationState: string;
  linkedOrgRef: string | null;
}

export interface PacDupCandidate extends PacDupCandidateInput {
  reasonCodes: PacDupReasonCode[];
}

/**
 * Rank duplicate *candidates* with reason codes. Name / org identity never merge rows.
 * Phone and email are out of CRM scope (no PHI) and are never match keys.
 */
export function rankDuplicateCandidates(opts: {
  displayName: string;
  linkedOrgRef?: string | null;
  canonicalOrgId?: string | null;
  rows: readonly PacDupCandidateInput[];
}): PacDupCandidate[] {
  const norm = normalizeDisplayName(opts.displayName);
  const linked = opts.linkedOrgRef?.trim() || null;
  const canonical = opts.canonicalOrgId?.trim() || null;
  const out: PacDupCandidate[] = [];
  for (const row of opts.rows) {
    const reasons: PacDupReasonCode[] = [];
    if (norm && normalizeDisplayName(row.displayName) === norm) reasons.push('NAME_NORMALIZED_MATCH');
    if (linked && row.linkedOrgRef && row.linkedOrgRef === linked) reasons.push('LINKED_ORG_MATCH');
    if (canonical && row.linkedOrgRef && row.linkedOrgRef === canonical) reasons.push('CANONICAL_ORG_IDENTITY');
    if (!reasons.length) continue;
    out.push({ ...row, reasonCodes: reasons });
  }
  return out;
}

/** Normalize org/clinic trade names for duplicate investigation (not person names). */
export function normalizeDisplayName(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export interface PacCreateInput {
  displayName: string;
  market?: string;
  vertical?: string;
  source?: string;
  sourceDetail?: string;
  contactPrefChannel?: string | null;
  notes?: string;
  ownerSub?: string | null;
  importBatchRef?: string | null;
  stage?: PacStage;
}

export function planCreate(input: PacCreateInput): {
  ok: true;
  row: {
    displayName: string;
    market: string;
    vertical: PacVertical;
    source: PacSource;
    sourceDetail: string | null;
    contactPrefChannel: string | null;
    notes: string;
    ownerSub: string | null;
    importBatchRef: string | null;
    stage: PacStage;
    registrationState: 'UNREGISTERED';
  };
} | { ok: false; code: string; message: string } {
  const displayName = (input.displayName ?? '').trim();
  if (displayName.length < 2 || displayName.length > 160) {
    return { ok: false, code: 'DISPLAY_NAME_INVALID', message: 'displayName must be 2..160 characters' };
  }
  /** Market must come from the request or market-registry DEFAULT_MARKET — never a hard-coded country literal here. */
  const market = (input.market ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(market)) {
    return { ok: false, code: 'MARKET_INVALID', message: 'market must be a two-letter market code from the request or market pack' };
  }
  const vertical = (input.vertical ?? 'CLINIC').toUpperCase();
  if (!(PAC_VERTICALS as readonly string[]).includes(vertical)) {
    return { ok: false, code: 'VERTICAL_INVALID', message: `vertical must be one of ${PAC_VERTICALS.join(', ')}` };
  }
  const source = (input.source ?? 'OUTBOUND').toUpperCase();
  if (!(PAC_SOURCES as readonly string[]).includes(source)) {
    return { ok: false, code: 'SOURCE_INVALID', message: `source must be one of ${PAC_SOURCES.join(', ')}` };
  }
  const stage = input.stage ?? (source === 'IMPORT' ? 'LEAD_IMPORTED' : 'PROSPECT');
  if (!(PAC_STAGES as readonly string[]).includes(stage)) {
    return { ok: false, code: 'STAGE_INVALID', message: 'stage is invalid' };
  }
  const channel = input.contactPrefChannel ? String(input.contactPrefChannel).toUpperCase() : null;
  if (channel && !(PAC_CONTACT_CHANNELS as readonly string[]).includes(channel)) {
    return { ok: false, code: 'CONTACT_CHANNEL_INVALID', message: 'contactPrefChannel is invalid' };
  }
  return {
    ok: true,
    row: {
      displayName,
      market,
      vertical: vertical as PacVertical,
      source: source as PacSource,
      sourceDetail: input.sourceDetail?.trim().slice(0, 200) || null,
      contactPrefChannel: channel,
      notes: (input.notes ?? '').slice(0, 2000),
      ownerSub: input.ownerSub?.trim().slice(0, 80) || null,
      importBatchRef: input.importBatchRef?.trim().slice(0, 80) || null,
      stage,
      registrationState: 'UNREGISTERED',
    },
  };
}

export function planPatch(
  current: {
    stage: string;
    registrationState: string;
    linkedOrgRef: string | null;
    revision: number;
  },
  body: Record<string, unknown>,
): {
  ok: true;
  patch: Record<string, unknown>;
  historyTo?: PacStage;
  note?: string;
} | { ok: false; code: string; message: string; status?: number } {
  const expectedRev = body.revision;
  if (typeof expectedRev === 'number' && expectedRev !== current.revision) {
    return { ok: false, code: 'REVISION_CONFLICT', message: 'Prospect changed since you loaded it', status: 409 };
  }

  const patch: Record<string, unknown> = {};
  let historyTo: PacStage | undefined;
  let note: string | undefined;

  if (typeof body.stage === 'string') {
    const to = body.stage.toUpperCase() as PacStage;
    if (!(PAC_STAGES as readonly string[]).includes(to)) {
      return { ok: false, code: 'STAGE_INVALID', message: 'stage is invalid' };
    }
    if (!canTransition(current.stage as PacStage, to)) {
      return { ok: false, code: 'STAGE_TRANSITION_DENIED', message: `Cannot move ${current.stage} → ${to}` };
    }
    const nextLinked =
      typeof body.linkedOrgRef === 'string' ? body.linkedOrgRef.trim() || null : current.linkedOrgRef;
    if ((to === 'CONVERTED' || (PAC_LINKED_STAGES as readonly string[]).includes(to)) && !nextLinked) {
      return { ok: false, code: 'LINKED_ORG_REQUIRED', message: 'Conversion and post-conversion stages require linkedOrgRef (existing org identity)' };
    }
    patch.stage = to;
    historyTo = to;
    if (to === 'LOST') {
      patch.lostAt = true; // service sets Date
      if (typeof body.lostReason === 'string' && body.lostReason.trim()) patch.lostReason = body.lostReason.trim().slice(0, 120);
      else return { ok: false, code: 'LOST_REASON_REQUIRED', message: 'lostReason is required when marking LOST' };
    }
    if (to === 'CONVERTED') patch.convertedAt = true;
    if (to === 'RE_ENGAGING') patch.reEngagedAt = true;
    if (to === 'ONBOARDING_HANDOFF' || to === 'ONBOARDING') patch.onboardingHandoffAt = true;
  }

  if (typeof body.linkedOrgRef === 'string') {
    const ref = body.linkedOrgRef.trim();
    if (ref && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(ref)) {
      return { ok: false, code: 'ORG_REF_INVALID', message: 'linkedOrgRef is invalid' };
    }
    patch.linkedOrgRef = ref || null;
  }
  if (typeof body.ownerSub === 'string') patch.ownerSub = body.ownerSub.trim().slice(0, 80) || null;
  if (typeof body.source === 'string') {
    const s = body.source.toUpperCase();
    if (!(PAC_SOURCES as readonly string[]).includes(s)) return { ok: false, code: 'SOURCE_INVALID', message: 'source is invalid' };
    patch.source = s;
    if (!historyTo && current.stage === 'PROSPECT') {
      patch.stage = 'SOURCE_SET';
      historyTo = 'SOURCE_SET';
    }
  }
  if (typeof body.contactPrefChannel === 'string') {
    const c = body.contactPrefChannel.toUpperCase();
    if (!(PAC_CONTACT_CHANNELS as readonly string[]).includes(c)) {
      return { ok: false, code: 'CONTACT_CHANNEL_INVALID', message: 'contactPrefChannel is invalid' };
    }
    patch.contactPrefChannel = c;
  }
  if (typeof body.contactOutcome === 'string') {
    const o = body.contactOutcome.toUpperCase();
    if (!(PAC_CONTACT_OUTCOMES as readonly string[]).includes(o)) {
      return { ok: false, code: 'CONTACT_OUTCOME_INVALID', message: 'contactOutcome is invalid' };
    }
    patch.contactOutcome = o;
    if (!historyTo && ['QUALIFIED', 'OWNER_ASSIGNED'].includes(current.stage)) {
      patch.stage = 'CONTACT_RECORDED';
      historyTo = 'CONTACT_RECORDED';
    }
  }
  if (typeof body.demoAt === 'string' || body.demoAt === null) {
    patch.demoAt = body.demoAt;
    if (body.demoAt && !historyTo && canTransition(current.stage as PacStage, 'DEMO_SCHEDULED')) {
      patch.stage = 'DEMO_SCHEDULED';
      historyTo = 'DEMO_SCHEDULED';
    }
  }
  if (typeof body.proposalRef === 'string') {
    patch.proposalRef = body.proposalRef.trim().slice(0, 120) || null;
    if (patch.proposalRef && !historyTo && canTransition(current.stage as PacStage, 'PROPOSAL')) {
      patch.stage = 'PROPOSAL';
      historyTo = 'PROPOSAL';
    }
  }
  if (typeof body.offerRef === 'string') {
    patch.offerRef = body.offerRef.trim().slice(0, 120) || null;
    if (patch.offerRef && !historyTo && canTransition(current.stage as PacStage, 'OFFER')) {
      patch.stage = 'OFFER';
      historyTo = 'OFFER';
    }
  }
  if (typeof body.migrationAssessmentStatus === 'string') {
    const m = body.migrationAssessmentStatus.toUpperCase();
    if (!(PAC_MIGRATION_STATUSES as readonly string[]).includes(m)) {
      return { ok: false, code: 'MIGRATION_STATUS_INVALID', message: 'migrationAssessmentStatus is invalid' };
    }
    patch.migrationAssessmentStatus = m;
    if (m !== 'NOT_STARTED' && !historyTo && canTransition(current.stage as PacStage, 'MIGRATION_ASSESSMENT')) {
      patch.stage = 'MIGRATION_ASSESSMENT';
      historyTo = 'MIGRATION_ASSESSMENT';
    }
  }
  if (typeof body.duplicateInvestigationStatus === 'string') {
    const d = body.duplicateInvestigationStatus.toUpperCase();
    if (!(PAC_DUP_STATUSES as readonly string[]).includes(d)) {
      return { ok: false, code: 'DUP_STATUS_INVALID', message: 'duplicateInvestigationStatus is invalid' };
    }
    patch.duplicateInvestigationStatus = d;
  }
  if (typeof body.duplicateOfId === 'string' || body.duplicateOfId === null) {
    patch.duplicateOfId = typeof body.duplicateOfId === 'string' ? body.duplicateOfId.trim().slice(0, 80) || null : null;
  }
  if (typeof body.followUpAt === 'string' || body.followUpAt === null) patch.followUpAt = body.followUpAt;
  if (typeof body.notes === 'string') patch.notes = body.notes.slice(0, 2000);
  if (typeof body.note === 'string') note = body.note.slice(0, 500);

  if (Object.keys(patch).length === 0) {
    return { ok: false, code: 'NO_PATCH', message: 'No recognized fields to update' };
  }

  const nextReg = registrationStateForStage(
    (patch.stage as PacStage) ?? (current.stage as PacStage),
    (patch.linkedOrgRef as string | null | undefined) !== undefined
      ? (patch.linkedOrgRef as string | null)
      : current.linkedOrgRef,
  );
  // Conversion links an org but does not invent verification — stays PENDING until IdP/onboarding.
  patch.registrationState = nextReg === 'VERIFIED_PROVIDER' ? 'PENDING_VERIFICATION' : nextReg;

  return { ok: true, patch, historyTo, note };
}
