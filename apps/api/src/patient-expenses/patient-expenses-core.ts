/**
 * V7-E pure rules for the private patient expense ledger. No I/O. Money is integer minor units (2 decimals) per currency; currencies are never converted or added together.
 * A private ledger entry is a patient-entered estimate; it never feeds, and is never fed by, provider invoices, settled payments or institutional books.
 */
export const KINDS = ['EXPENSE', 'REIMBURSEMENT', 'REFUND', 'INSURANCE_CONTRIBUTION'] as const;
export type Kind = (typeof KINDS)[number];
export const ADVANCED_KINDS: readonly Kind[] = ['REIMBURSEMENT', 'REFUND', 'INSURANCE_CONTRIBUTION'];
export const CATEGORIES = ['CONSULTATION', 'MEDICATION', 'LAB', 'IMAGING', 'DENTAL', 'THERAPY', 'NURSING', 'PROCEDURE', 'EQUIPMENT', 'TRAVEL', 'INSURANCE_PREMIUM', 'OTHER'] as const;
/**
 * Disclosed currency policy. A currency is accepted only if listed here with its policy. Every policy so far is NO_CONVERSION: totals are per currency,
 * nothing is converted, no rate is ever applied. Adding a currency means adding a row here with a disclosed policy.
 */
export const CURRENCY_POLICY: Record<string, { policy: 'NO_CONVERSION'; decimals: 2 }> = {
  EGP: { policy: 'NO_CONVERSION', decimals: 2 },
};
export const MAX_AMOUNT_MINOR = 1_000_000_000;
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
export const RECEIPT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type EntryState = 'ACTIVE' | 'POSSIBLE_DUPLICATE' | 'VOIDED';
export type PayState = 'PAID' | 'OUTSTANDING';

export interface Entry {
  id: string; person: string; kind: Kind; category: string; providerKey: string | null; amountMinor: number; currency: string; occurredOn: string;
  paymentState: PayState; state: EntryState; receiptSha256: string | null; relatedExpenseId?: string | null; dupReviewed?: boolean; createdAt?: Date | string;
}

export const isIsoDate = (s: unknown): s is string => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s >= '1990-01-01' && s <= '2100-12-31';
};
export const normalizeProvider = (s: string | null | undefined): string | null => {
  const k = (s ?? '').normalize('NFKD').replace(/[̀-ًͯ-ٟـ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
  return k ? k : null;
};
export const isAmount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= MAX_AMOUNT_MINOR;
export const currencyAllowed = (c: unknown): c is string => typeof c === 'string' && Object.prototype.hasOwnProperty.call(CURRENCY_POLICY, c);

export type DupReason = 'SAME_RECEIPT' | 'SAME_DETAILS';
/**
 * Possible duplicates of `c` among `existing` (same owner only; the caller scopes it). Voided and already-reviewed-as-distinct entries are ignored.
 * SAME_RECEIPT: identical receipt bytes (sha-256). SAME_DETAILS: same person, kind, date, amount, currency and (when both give one) the same normalized provider.
 */
export function findDuplicates(c: Pick<Entry, 'person' | 'kind' | 'amountMinor' | 'currency' | 'occurredOn' | 'providerKey' | 'receiptSha256'>, existing: Entry[]): { id: string; reason: DupReason }[] {
  const out: { id: string; reason: DupReason }[] = [];
  for (const e of existing) {
    if (e.state === 'VOIDED') continue;
    if (c.receiptSha256 && e.receiptSha256 === c.receiptSha256) { out.push({ id: e.id, reason: 'SAME_RECEIPT' }); continue; }
    const providerOk = !c.providerKey || !e.providerKey || c.providerKey === e.providerKey;
    if (providerOk && e.person === c.person && e.kind === c.kind && e.amountMinor === c.amountMinor && e.currency === c.currency && e.occurredOn === c.occurredOn) out.push({ id: e.id, reason: 'SAME_DETAILS' });
  }
  return out;
}

/** An entry counts toward totals only when it is ACTIVE. A possible duplicate is held out until the patient reviews it; a voided entry never counts. */
export const counts = (e: Pick<Entry, 'state'>): boolean => e.state === 'ACTIVE';

export interface Totals {
  currency: string; grossPaidMinor: number; reimbursedMinor: number; refundedMinor: number; netMinor: number;
  insuranceContributionMinor: number; outstandingMinor: number; heldAsPossibleDuplicateMinor: number; count: number;
  byCategory: Record<string, number>;
}
const empty = (currency: string): Totals => ({ currency, grossPaidMinor: 0, reimbursedMinor: 0, refundedMinor: 0, netMinor: 0, insuranceContributionMinor: 0, outstandingMinor: 0, heldAsPossibleDuplicateMinor: 0, count: 0, byCategory: {} });

/**
 * Totals per currency.
 * gross paid       = counted EXPENSE entries that are PAID
 * outstanding      = counted EXPENSE entries not yet paid (instalments and similar): reported, NEVER in paid totals
 * reimbursed/refunded = counted REIMBURSEMENT / REFUND entries
 * net out of pocket   = gross paid - reimbursed - refunded (insurance contributions are what an insurer paid directly: shown, never subtracted again)
 * possible duplicates are excluded from every figure and reported separately.
 */
export function totalsByCurrency(entries: Entry[]): Totals[] {
  const m = new Map<string, Totals>();
  for (const e of entries) {
    if (e.state === 'VOIDED') continue;
    const t = m.get(e.currency) ?? empty(e.currency); m.set(e.currency, t);
    if (!counts(e)) { t.heldAsPossibleDuplicateMinor += e.amountMinor; continue; }
    t.count += 1;
    if (e.kind === 'EXPENSE') {
      if (e.paymentState === 'PAID') { t.grossPaidMinor += e.amountMinor; t.byCategory[e.category] = (t.byCategory[e.category] ?? 0) + e.amountMinor; } else t.outstandingMinor += e.amountMinor;
    } else if (e.kind === 'REIMBURSEMENT') t.reimbursedMinor += e.amountMinor;
    else if (e.kind === 'REFUND') t.refundedMinor += e.amountMinor;
    else t.insuranceContributionMinor += e.amountMinor;
  }
  for (const t of m.values()) t.netMinor = t.grossPaidMinor - t.reimbursedMinor - t.refundedMinor;
  return [...m.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export const inPeriod = (e: Pick<Entry, 'occurredOn'>, p: { year: number; month?: number }): boolean => {
  const y = Number(e.occurredOn.slice(0, 4)), mo = Number(e.occurredOn.slice(5, 7));
  return y === p.year && (p.month === undefined || mo === p.month);
};

/** Twelve month buckets of a year (per currency) for the yearly view. */
export function monthlyBreakdown(entries: Entry[], year: number) {
  return Array.from({ length: 12 }, (_, i) => ({ month: i + 1, totals: totalsByCurrency(entries.filter((e) => inPeriod(e, { year, month: i + 1 }))) }));
}

/** Per person (family) breakdown. The caller passes only the persons the viewer is authorized to see; nobody else is ever derivable from the output. */
export function byPerson(entries: Entry[], visible: Set<string>) {
  const people = [...new Set(entries.map((e) => e.person))].filter((p) => visible.has(p)).sort();
  return people.map((person) => ({ person, totals: totalsByCurrency(entries.filter((e) => e.person === person)) }));
}

/** Split a total into n instalments in minor units; the remainder goes one minor unit at a time to the first instalments. Sum is always exact. */
export function splitInstalments(totalMinor: number, n: number): number[] {
  const base = Math.floor(totalMinor / n), rem = totalMinor - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}
export function addMonthsIso(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = y * 12 + (m - 1) + months, ny = Math.floor(t / 12), nm = (t % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** CSV cell safe against spreadsheet formula injection and quoting. */
export function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const minorToDecimal = (n: number): string => `${n < 0 ? '-' : ''}${Math.floor(Math.abs(n) / 100)}.${String(Math.abs(n) % 100).padStart(2, '0')}`;

export function receiptTypeOk(mime: string, b: Buffer): boolean {
  if (mime === 'application/pdf') return b.subarray(0, 4).toString('latin1') === '%PDF';
  if (mime === 'image/png') return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  return false;
}
