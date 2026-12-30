/**
 * PASSPORT V2 s22 (g7): low-bandwidth operation. PURE.
 *
 * Scope: narrowly scoped encrypted drafts and queued SAFE actions with visible states. Broad offline replication is DEFERRED (P2, demand trigger in the progress file).
 * The queue never claims an authority outcome: an offline grant, identity verification, payment, slot or final session redemption is never queued, never shown as done,
 * and authority is re-evaluated on the server at reconnect from the signed session, not from anything the device remembers.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

/** Actions that may wait on a device: they only record intent or draft content for a human to finish. */
export const SAFE_ACTION_KINDS = ['DRAFT_NOTE', 'REGISTRATION_DRAFT', 'CHECKIN_DRAFT', 'DOCUMENT_UPLOAD_DRAFT', 'HOME_VISIT_NOTE', 'FOLLOWUP_REQUEST'] as const;
export type SafeActionKind = (typeof SAFE_ACTION_KINDS)[number];
/** Actions that must never be accepted from a queue; the server answers NOT_QUEUEABLE. */
export const NEVER_QUEUED = ['GRANT_CONSENT', 'VERIFY_IDENTITY', 'TAKE_PAYMENT', 'CONFIRM_PAYMENT', 'HOLD_SLOT', 'CONFIRM_BOOKING', 'REDEEM_SESSION', 'RELEASE_RESULT', 'ACCEPT_ASSIGNMENT', 'SHARE_DOCUMENT'] as const;

export const QUEUE_STATES = ['DRAFT', 'PENDING', 'SYNCING', 'SYNCED', 'CONFLICT', 'REJECTED', 'EXPIRED', 'CANCELED'] as const;
export type QueueState = (typeof QUEUE_STATES)[number];
const NEXT: Record<QueueState, readonly QueueState[]> = {
  DRAFT: ['PENDING', 'CANCELED', 'EXPIRED'],
  PENDING: ['SYNCING', 'CANCELED', 'EXPIRED'],
  SYNCING: ['SYNCED', 'CONFLICT', 'REJECTED', 'EXPIRED', 'PENDING'], // PENDING = network failed mid-flight, retry later
  SYNCED: [],
  CONFLICT: ['PENDING', 'CANCELED'], // after the person chose a resolution against the new revision
  REJECTED: [],
  EXPIRED: [],
  CANCELED: [],
};
export const canMove = (from: QueueState, to: QueueState): boolean => NEXT[from].includes(to);
export const isTerminal = (s: QueueState): boolean => NEXT[s].length === 0;

export const MAX_LOCAL_TTL_MS = 72 * 3_600_000;
export const DEFAULT_LOCAL_TTL_MS = 24 * 3_600_000;
export const MAX_BATCH = 20;
export const MAX_ATTEMPTS = 6;
export const MAX_PAYLOAD_BYTES = 256 * 1024;

export type QueueDecision = { decision: 'ADMIT' | 'DUPLICATE' | 'REJECT' | 'CONFLICT' | 'EXPIRE'; code: string; message: string };

export interface ReconnectFacts {
  now: Date;
  item: { kind: string; ownerSub: string; assignmentRef: string | null; contextRef: string; baseRevision: number; expiresAt: Date; idempotencyKey: string; payloadHash: string };
  session: { sub: string; sessionLocked?: boolean };
  /** Effective seats of the signed session at reconnect time (server derived). */
  seats: { id?: string; role: string; effective: boolean; branches?: readonly string[] | null; organizations?: readonly string[] | null; kinds?: readonly string[] | null }[];
  /** Server-side state of the target the action refers to. */
  target: { exists: boolean; revision: number; closed: boolean; branchRef: string | null; orgRef: string | null; consentRevoked?: boolean } | null;
  /** Earlier admission with the same idempotency key, if any. */
  prior: { payloadHash: string; state: QueueState; admissionRef: string | null } | null;
}

/** The single reconnect rule: order matters, the first failing rule decides. */
export function decideOnReconnect(f: ReconnectFacts): QueueDecision {
  const { item } = f;
  if ((NEVER_QUEUED as readonly string[]).includes(item.kind)) return { decision: 'REJECT', code: 'NOT_QUEUEABLE', message: 'This action needs a live, authorised moment and cannot wait on a device' };
  if (!(SAFE_ACTION_KINDS as readonly string[]).includes(item.kind)) return { decision: 'REJECT', code: 'KIND_UNKNOWN', message: 'Unknown queued action' };
  if (f.prior) {
    if (f.prior.payloadHash !== item.payloadHash) return { decision: 'REJECT', code: 'IDEMPOTENCY_KEY_REUSED', message: 'The same key arrived with different content' };
    return { decision: 'DUPLICATE', code: 'ALREADY_ADMITTED', message: 'This action was already admitted; the earlier outcome stands' };
  }
  if (f.now.getTime() > item.expiresAt.getTime()) return { decision: 'EXPIRE', code: 'LOCAL_EXPIRY', message: 'The queued action outlived its local expiry and was not applied' };
  if (f.session.sessionLocked) return { decision: 'REJECT', code: 'SESSION_LOCKED', message: 'Unlock the session before the queue is sent' };
  if (f.session.sub !== item.ownerSub) return { decision: 'REJECT', code: 'IDENTITY_MISMATCH', message: 'The queue belongs to a different signed-in person; it was not sent' };
  const seat = f.seats.find((s) => s.effective && (item.assignmentRef ? s.id === item.assignmentRef : true));
  if (!seat) return { decision: 'REJECT', code: item.assignmentRef ? 'ASSIGNMENT_EXPIRED' : 'NO_ACTIVE_SEAT', message: 'The assignment this was prepared under is no longer effective' };
  if (seat.kinds && !seat.kinds.includes(item.kind)) return { decision: 'REJECT', code: 'PERMISSION_CHANGED', message: 'Your permissions no longer include this action' };
  if (!f.target || !f.target.exists) return { decision: 'REJECT', code: 'TARGET_UNKNOWN', message: 'The record this refers to is not available to you' };
  if (f.target.consentRevoked) return { decision: 'REJECT', code: 'CONSENT_REVOKED', message: 'Access to this record was withdrawn' };
  if (f.target.closed) return { decision: 'REJECT', code: 'TARGET_CLOSED', message: 'The visit, request or assignment is closed' };
  if (seat.branches && seat.branches.length && f.target.branchRef && !seat.branches.includes(f.target.branchRef)) return { decision: 'REJECT', code: 'WRONG_BRANCH', message: 'The record belongs to a branch outside your assignment' };
  if (seat.organizations && seat.organizations.length && f.target.orgRef && !seat.organizations.includes(f.target.orgRef)) return { decision: 'REJECT', code: 'WRONG_ORGANIZATION', message: 'The record belongs to another organization' };
  if (item.baseRevision < f.target.revision) return { decision: 'CONFLICT', code: 'REVISION_CHANGED', message: 'The record changed while you were offline; review before sending' };
  return { decision: 'ADMIT', code: 'ADMITTED', message: 'Admitted for the owning product to apply; authority was re-checked just now' };
}

/** Retry schedule for foreground recovery: exponential with a cap, deterministic jitter by attempt so tests are stable. */
export const retryDelayMs = (attempt: number): number => Math.min(5 * 60_000, 2_000 * 2 ** Math.max(0, attempt - 1)) + (attempt * 137) % 500;
/** What to send first when the app returns to the foreground: oldest first, only PENDING, only inside expiry, bounded. */
export function nextBatch<T extends { state: QueueState; createdAt: Date; expiresAt: Date; attempts: number; nextAttemptAt?: Date | null }>(items: readonly T[], now: Date): T[] {
  return items
    .filter((i) => i.state === 'PENDING' && i.expiresAt > now && i.attempts < MAX_ATTEMPTS && (!i.nextAttemptAt || i.nextAttemptAt <= now))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).slice(0, MAX_BATCH);
}

// ───────────── encrypted draft envelope (device side helper, also used to test the server never needs the key) ─────────────
export interface DraftEnvelope { v: 1; alg: 'A256GCM'; iv: string; ct: string; tag: string; owner: string; context: string; exp: number }
export type DraftOpen = { ok: true; plaintext: string } | { ok: false; code: 'EXPIRED' | 'OWNER_MISMATCH' | 'CONTEXT_MISMATCH' | 'TAMPERED_OR_WRONG_KEY' | 'TOO_LARGE' };
const aad = (o: string, c: string, exp: number) => Buffer.from(`kx-draft/1|${o}|${c}|${exp}`);
/** The draft key is derived from a per-session secret held in memory only; logging out or locking drops the secret, which makes every stored draft unreadable. */
export const deriveDraftKey = (sessionSecret: Buffer, owner: string, context: string): Buffer => Buffer.from(hkdfSync('sha256', sessionSecret, Buffer.from('kx-draft-salt/1'), Buffer.from(`${owner}|${context}`), 32));
export function sealDraft(key: Buffer, plaintext: string, owner: string, context: string, now: Date, ttlMs = DEFAULT_LOCAL_TTL_MS): DraftEnvelope {
  if (Buffer.byteLength(plaintext) > MAX_PAYLOAD_BYTES) throw new Error('DRAFT_TOO_LARGE');
  const exp = now.getTime() + Math.min(ttlMs, MAX_LOCAL_TTL_MS); const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(aad(owner, context, exp));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { v: 1, alg: 'A256GCM', iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64'), owner, context, exp };
}
export function openDraft(key: Buffer, env: DraftEnvelope, owner: string, context: string, now: Date): DraftOpen {
  if (env.owner !== owner) return { ok: false, code: 'OWNER_MISMATCH' };
  if (env.context !== context) return { ok: false, code: 'CONTEXT_MISMATCH' };
  if (now.getTime() > env.exp) return { ok: false, code: 'EXPIRED' };
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'), { authTagLength: 16 }); d.setAAD(aad(env.owner, env.context, env.exp)); d.setAuthTag(Buffer.from(env.tag, 'base64'));
    return { ok: true, plaintext: Buffer.concat([d.update(Buffer.from(env.ct, 'base64')), d.final()]).toString('utf8') };
  } catch { return { ok: false, code: 'TAMPERED_OR_WRONG_KEY' }; }
}
export const payloadHashOf = (canonicalJson: string): string => createHash('sha256').update(canonicalJson).digest('hex');

// ───────────── visible state wording (ar/en/fr/es; fr and es are machine drafts: REVIEW_PENDING) ─────────────
export const STATE_LABELS: Record<QueueState, Record<'ar' | 'en' | 'fr' | 'es', string>> = {
  DRAFT: { ar: 'مسودة على هذا الجهاز', en: 'Draft on this device', fr: 'Brouillon sur cet appareil', es: 'Borrador en este dispositivo' },
  PENDING: { ar: 'في انتظار الاتصال', en: 'Waiting for connection', fr: 'En attente de connexion', es: 'Esperando conexión' },
  SYNCING: { ar: 'جارٍ الإرسال', en: 'Sending', fr: 'Envoi en cours', es: 'Enviando' },
  SYNCED: { ar: 'تم الإرسال والتحقق من الصلاحية', en: 'Sent and authority checked', fr: 'Envoyé et droits vérifiés', es: 'Enviado y permisos verificados' },
  CONFLICT: { ar: 'تغيّر السجل، راجع قبل الإرسال', en: 'Record changed, review before sending', fr: 'Dossier modifié, vérifier avant envoi', es: 'El registro cambió, revise antes de enviar' },
  REJECTED: { ar: 'لم يُقبل: تغيّرت الصلاحية', en: 'Not accepted: authority changed', fr: 'Refusé : droits modifiés', es: 'No aceptado: cambió la autorización' },
  EXPIRED: { ar: 'انتهت صلاحية المسودة المحلية', en: 'Local draft expired', fr: 'Brouillon local expiré', es: 'El borrador local caducó' },
  CANCELED: { ar: 'أُلغيت', en: 'Canceled', fr: 'Annulé', es: 'Cancelado' },
};
export const TRANSLATION_REVIEW: Record<'ar' | 'en' | 'fr' | 'es', 'NATIVE_DRAFT' | 'REVIEW_PENDING'> = { en: 'NATIVE_DRAFT', ar: 'REVIEW_PENDING', fr: 'REVIEW_PENDING', es: 'REVIEW_PENDING' };
export const NEVER_ASSUMED_NOTICE: Record<'ar' | 'en' | 'fr' | 'es', string> = {
  ar: 'لا يُعتبر أي إذن أو تحقق هوية أو دفع أو موعد أو استخدام جلسة ناجحًا قبل تأكيد الخادم.',
  en: 'No consent, identity check, payment, slot or session use counts as done until the server confirms it.',
  fr: 'Aucun consentement, contrôle d’identité, paiement, créneau ou utilisation de séance ne compte avant confirmation du serveur.',
  es: 'Ningún consentimiento, verificación de identidad, pago, cita o uso de sesión cuenta hasta que el servidor lo confirme.',
};
