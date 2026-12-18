/** V7-B pure rules: categories, source labels, file safety, search. No I/O, no Nest. */
export const CATEGORIES = ['EXTERNAL_REPORT', 'LAB_RESULT', 'PRESCRIPTION_IMAGE', 'IMAGING_REPORT', 'INSURANCE_CARD', 'PERSONAL_NOTE', 'MEDICATION_LIST', 'FAMILY_DOCUMENT', 'OTHER'] as const;
export type Category = (typeof CATEGORIES)[number];
/** Categories that carry text typed by the patient instead of a file. */
export const TEXT_CATEGORIES: readonly Category[] = ['PERSONAL_NOTE', 'MEDICATION_LIST'];
export const SOURCES = ['PATIENT_ENTERED', 'IMPORTED', 'PROVIDER_ISSUED', 'CORRECTED'] as const;
export type Source = (typeof SOURCES)[number];
/** What a patient may declare for themselves. PROVIDER_ISSUED and CORRECTED are set by systems, never by a patient request. */
export const PATIENT_DECLARABLE_SOURCES: readonly Source[] = ['PATIENT_ENTERED', 'IMPORTED'];
export const CONNECTION_STATES = ['SAVED_PRIVATELY', 'CONNECTION_REQUESTED', 'VERIFIED_CONNECTION'] as const;
export type Connection = (typeof CONNECTION_STATES)[number];
export const SELF = 'SELF';
export const MAX_TEXT = 20_000;
export const CHUNK_MAX_BYTES = 1024 * 1024;
export const UPLOAD_TTL_MS = 24 * 3600_000;

const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 4).toString('latin1') === '%PDF',
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
};
export const ALLOWED_MIME = Object.keys(SIGNATURES);
/** PDF names that run code or fetch things; a patient's lab report has none of them. */
const ACTIVE_PDF = /\/(JavaScript|JS|Launch|OpenAction|EmbeddedFile|RichMedia|SubmitForm|URI)\b/;

export type FileVerdict = { ok: true } | { ok: false; reason: 'MIME_MISMATCH' | 'ACTIVE_CONTENT' | 'EMPTY' | 'UNSUPPORTED_TYPE' };
/** Decides whether the bytes may be kept for viewing. A failure is quarantined (bytes are not kept), never silently accepted. */
export function inspectFile(mimeType: string, bytes: Buffer): FileVerdict {
  const sig = SIGNATURES[mimeType];
  if (!sig) return { ok: false, reason: 'UNSUPPORTED_TYPE' };
  if (!bytes.length) return { ok: false, reason: 'EMPTY' };
  if (!sig(bytes)) return { ok: false, reason: 'MIME_MISMATCH' };
  if (mimeType === 'application/pdf' && ACTIVE_PDF.test(bytes.toString('latin1'))) return { ok: false, reason: 'ACTIVE_CONTENT' };
  return { ok: true };
}

/** Removes path parts and control characters; the stored name is display-only and never reaches a URL, a log or analytics. */
export const safeFileName = (n: string): string => n.replace(/[\\/\0\r\n]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';

export const cleanText = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** Label shown on every item. Uploading never raises trust: VERIFIED is only reachable through a provider-owned process that this module does not expose. */
export function trustLabel(i: { source: string; verifyStatus: string; uploaderSub: string; sub: string }): { origin: Source; verification: 'UNVERIFIED' | 'VERIFIED_BY_PROVIDER'; uploadedBy: 'SELF' | 'OTHER' } {
  return { origin: (SOURCES as readonly string[]).includes(i.source) ? (i.source as Source) : 'PATIENT_ENTERED', verification: i.verifyStatus === 'VERIFIED_BY_PROVIDER' ? 'VERIFIED_BY_PROVIDER' : 'UNVERIFIED', uploadedBy: i.uploaderSub === i.sub ? 'SELF' : 'OTHER' };
}

/** Provider-issued and corrected records are originals the patient cannot erase; they can be archived. */
export const isDeletable = (i: { source: string; status: string }): boolean => i.status !== 'DELETED' && (i.source === 'PATIENT_ENTERED' || i.source === 'IMPORTED');

export const norm = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[ً-ٟـ]/g, '').replace(/\s+/g, ' ').trim();
export const normPhone = (s: string): string => s.replace(/\D+/g, '').replace(/^0020|^20/, '0');

export type SearchRow = { title: string; fileName?: string | null; tags: string[]; category: string; contactName?: string | null };
export function matchesQuery(r: SearchRow, q: string): boolean {
  const n = norm(q);
  if (!n) return true;
  const hay = norm([r.title, r.fileName ?? '', r.tags.join(' '), r.category, r.contactName ?? ''].join(' '));
  return n.split(' ').every((t) => hay.includes(t));
}

export function contactTransition(from: Connection, action: 'REQUEST' | 'VERIFY' | 'REVERSE'): Connection | null {
  if (action === 'REQUEST') return from === 'SAVED_PRIVATELY' ? 'CONNECTION_REQUESTED' : null;
  if (action === 'VERIFY') return from === 'CONNECTION_REQUESTED' ? 'VERIFIED_CONNECTION' : null;
  return from === 'SAVED_PRIVATELY' ? null : 'SAVED_PRIVATELY';
}
