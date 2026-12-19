/**
 * D-69 (explicit opt-in diagnostics with declared scope, redaction, expiration and minimum necessary data collection)
 * and D-44 (default deny) for the Diagnostic Wallet public share link.
 *
 * Pure policy, no database: the service passes the stored share/consent rows in, so every refusal and every
 * redaction rule is unit-testable on its own.
 */
export const SHARE_CONSENT_SCOPE = 'LAB_RESULTS' as const;
export const SHAREABLE_KINDS = ['LAB_STRUCTURED', 'LAB_RESULT', 'UPLOAD'] as const;

/** Missing, null or false consent is a denial: only an explicit granted=true row opts in. */
export function shareOptInGranted(consent: { granted?: boolean | null } | null | undefined): boolean {
  return consent?.granted === true;
}

/** A share link exists only until its declared expiry, and never after the owner revoked it. */
export function shareTimeValid(s: { revokedAt?: Date | null; expiresAt: Date } | null | undefined, now: Date): boolean {
  return !!s && !s.revokedAt && s.expiresAt > now;
}

/**
 * Declared scope on read: the chosen record ids, owned by the share owner, in the same profile the share was
 * created for (self or one dependant), still ACTIVE and of a shareable kind. A record moved to another profile
 * after the share was created therefore falls out of the link.
 */
export function shareRecordWhere(s: { ownerSub: string; dependantId?: string | null; recordIds?: unknown }) {
  const ids = Array.isArray(s.recordIds) ? s.recordIds.filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
  return {
    id: { in: ids },
    sub: s.ownerSub,
    dependantId: s.dependantId ?? null,
    status: 'ACTIVE',
    kind: { in: [...SHAREABLE_KINDS] as string[] },
  };
}

export interface PublicShareResult {
  analyteName: string;
  value: number | string;
  unit?: string;
  refLow?: number | null;
  refHigh?: number | null;
  refText?: string;
  flag?: string;
  method?: string;
  normalised?: { value: number; unit: string };
}

export interface PublicShareLab { name: string; branch?: string }

export interface PublicShareItem {
  /** Opaque ordinal of this response, never the internal SharedRecord id. */
  id: string;
  kind: string;
  verifyStatus: string | null;
  withdrawn: boolean;
  withdrawnReason: string | null;
  performingLab: PublicShareLab | null;
  results: PublicShareResult[];
}

const str = (v: unknown, max = 200): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * Minimum necessary for a shared result: the measured value and what a clinician needs to read it
 * (name, unit, interval, flag, method, derived normalised copy). Internal identifiers, codes and
 * provenance ids are never copied, even when the stored payload carries them.
 */
export function redactShareResults(results: unknown): PublicShareResult[] {
  if (!Array.isArray(results)) return [];
  const out: PublicShareResult[] = [];
  for (const raw of results) {
    if (!raw || typeof raw !== 'object') continue;
    const x = raw as Record<string, unknown>;
    if (typeof x.value !== 'number' && typeof x.value !== 'string') continue;
    const row: PublicShareResult = { analyteName: str(x.analyteName) ?? '', value: x.value };
    const unit = str(x.unit, 60); if (unit !== undefined) row.unit = unit;
    if (x.refLow === null) row.refLow = null; else if (num(x.refLow) !== undefined) row.refLow = num(x.refLow);
    if (x.refHigh === null) row.refHigh = null; else if (num(x.refHigh) !== undefined) row.refHigh = num(x.refHigh);
    const refText = str(x.refText); if (refText !== undefined) row.refText = refText;
    const flag = str(x.flag, 60); if (flag !== undefined) row.flag = flag;
    const method = str(x.method); if (method !== undefined) row.method = method;
    const n = x.normalised && typeof x.normalised === 'object' ? (x.normalised as Record<string, unknown>) : null;
    if (n && num(n.value) !== undefined && typeof n.unit === 'string') row.normalised = { value: num(n.value)!, unit: n.unit.slice(0, 60) };
    out.push(row);
  }
  return out;
}

/**
 * One redacted public share item: allow-listed display fields only, no internal record id, dependant id,
 * title, file metadata or patient identity. Withdrawn reports keep provenance but never expose values.
 */
export function redactShareItem(
  record: { kind?: string | null; verifyStatus?: string | null; withdrawnReason?: string | null },
  content: unknown,
  index: number,
): PublicShareItem {
  const kind = typeof record.kind === 'string' ? record.kind : '';
  const withdrawn = record.verifyStatus === 'WITHDRAWN';
  const c = content && typeof content === 'object' ? (content as Record<string, unknown>) : null;
  const srcLab = c?.performingLab && typeof c.performingLab === 'object' ? (c.performingLab as Record<string, unknown>) : null;
  const name = str(srcLab?.name);
  const branch = str(srcLab?.branch);
  const performingLab: PublicShareLab | null = name !== undefined ? { name, ...(branch !== undefined ? { branch } : {}) } : null;
  return {
    id: `item-${index + 1}`,
    kind,
    verifyStatus: record.verifyStatus ?? (kind === 'UPLOAD' ? 'UNVERIFIED' : null),
    withdrawn,
    withdrawnReason: withdrawn ? (str(record.withdrawnReason, 60) ?? 'OTHER') : null,
    performingLab,
    results: withdrawn || kind !== 'LAB_STRUCTURED' ? [] : redactShareResults(c?.results),
  };
}
