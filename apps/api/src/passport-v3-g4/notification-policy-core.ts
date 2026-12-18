/**
 * PASSPORT V3 section 09 (g4): notification policy for link-carrying pushes. PURE.
 * - Deduplicate: one logical event (person + kind + object + time bucket) is sent once, however many sources report it.
 * - Quiet hours: deferred to the end of the person's window (computed by the platform quiet-hours helper), dropped when the intent would expire first.
 * - Lock screen: a neutral title and body per class; NO health detail, vertical, provider, name, amount or object id; the data payload carries only the opaque intent reference.
 * - Context: a push goes only to bindings of the target persona partition; bindings are cleared on logout or persona change.
 * Nothing here sends: delivery stays with the single MessagingHub (single-communication-layer rule). TEST uses sinks only.
 */
import { createHash } from 'node:crypto';
import { INTENT_REF_RE, entryFor, type IntentKind } from './route-registry-core';

export type NotifyClass = 'UPDATE' | 'ACTION' | 'REMINDER';
export const LOCALES = ['ar', 'en', 'fr', 'es'] as const;
export type Locale = (typeof LOCALES)[number];
/** fr and es are machine drafts until a reviewer approves them (REVIEW_PENDING); they are never sent until the content layer marks them approved. */
export const LOCALE_REVIEW: Record<Locale, 'APPROVED' | 'REVIEW_PENDING'> = { ar: 'APPROVED', en: 'APPROVED', fr: 'REVIEW_PENDING', es: 'REVIEW_PENDING' };

/** Neutral copy. The same words for a lab result, a receipt or a dental plan: the lock screen must not reveal why the person uses care. */
export const LOCK_SCREEN_COPY: Record<NotifyClass, Record<Locale, string>> = {
  UPDATE: { ar: 'عندك تحديث جديد. افتح كيورلي لمشاهدته.', en: 'You have a new update. Open Kiorly to view it.', fr: 'Vous avez une nouvelle mise à jour. Ouvrez Kiorly pour la consulter.', es: 'Tienes una novedad. Abre Kiorly para verla.' },
  ACTION: { ar: 'في حاجة محتاجة رد منك. افتح كيورلي.', en: 'Something needs your attention. Open Kiorly.', fr: 'Une action est attendue de votre part. Ouvrez Kiorly.', es: 'Algo requiere tu atención. Abre Kiorly.' },
  REMINDER: { ar: 'تذكير من كيورلي. افتح التطبيق للتفاصيل.', en: 'A reminder from Kiorly. Open the app for details.', fr: 'Un rappel de Kiorly. Ouvrez l’application pour les détails.', es: 'Un recordatorio de Kiorly. Abre la app para ver los detalles.' },
};
export const BRAND_TITLE: Record<Locale, string> = { ar: 'كيورلي', en: 'Kiorly', fr: 'Kiorly', es: 'Kiorly' };

export interface LockScreenPayload { title: string; body: string; templateId: string; data: { i: string; v: 1 }; collapseId: string }

export function buildLockScreenPayload(kind: IntentKind, locale: Locale, intentRef: string): LockScreenPayload {
  const e = entryFor(kind);
  if (!INTENT_REF_RE.test(intentRef)) throw new Error('intent reference required');
  const l = effectiveLocale(locale);
  return { title: BRAND_TITLE[l], body: LOCK_SCREEN_COPY[e.notify][l], templateId: e.pushTemplate, data: { i: intentRef, v: 1 }, collapseId: `kx:${createHash('sha256').update(intentRef).digest('hex').slice(0, 16)}` };
}

/** Defence in depth: whatever a caller assembled, refuse a payload that carries more than the neutral shape. */
export function lockScreenViolations(p: unknown): string[] {
  const out: string[] = []; const o = p as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return ['payload is not an object'];
  const allowed = ['title', 'body', 'templateId', 'data', 'collapseId'];
  for (const k of Object.keys(o)) if (!allowed.includes(k)) out.push(`field not allowed: ${k}`);
  const d = o.data as Record<string, unknown> | undefined;
  if (!d || typeof d !== 'object') out.push('data missing');
  else {
    for (const k of Object.keys(d)) if (k !== 'i' && k !== 'v') out.push(`data field not allowed: ${k}`);
    if (typeof d.i !== 'string' || !INTENT_REF_RE.test(d.i)) out.push('data.i must be an opaque intent reference');
  }
  const copies = new Set<string>(Object.values(LOCK_SCREEN_COPY).flatMap((m) => Object.values(m)));
  if (typeof o.body !== 'string' || !copies.has(o.body)) out.push('body is not one of the neutral lock-screen texts');
  if (typeof o.title !== 'string' || !(Object.values(BRAND_TITLE) as string[]).includes(o.title)) out.push('title is not the brand');
  return out;
}

// ───────────────────────── dedupe ─────────────────────────
/** Window in which a repeat of the same logical event is a duplicate, per class. */
export const DEDUPE_WINDOW_MS: Record<NotifyClass, number> = { UPDATE: 6 * 3_600_000, ACTION: 3 * 3_600_000, REMINDER: 24 * 3_600_000 };
export function dedupeKey(sub: string, kind: IntentKind, objectRef: string, at: Date): string {
  const w = DEDUPE_WINDOW_MS[entryFor(kind).notify];
  const bucket = Math.floor(at.getTime() / w);
  return createHash('sha256').update(`${sub}|${kind}|${objectRef}|${bucket}`).digest('hex');
}

// ───────────────────────── send decision ─────────────────────────
export interface QuietWindow { startHour: number; endHour: number; /** whole minutes offset of the local zone from UTC, used when no IANA zone helper is injected */ tzOffsetMinutes: number }
export interface SendFacts {
  kind: IntentKind; locale: Locale; at: Date; intentExpiresAt: Date;
  alreadySent: boolean;
  /** Person has push enabled for this class (their preference; the inbox is independent). */
  pushEnabled: boolean;
  quiet: QuietWindow | null;
  /** End of the quiet window containing `at` (platform helper `quietEnd`), or null outside it. Injected so this module stays pure. */
  quietEndsAt: (at: Date) => Date | null;
  /** A live push binding exists for the target persona partition. */
  hasBinding: boolean;
}
export type SendDecision =
  | { action: 'SEND' }
  | { action: 'DEFER'; until: Date }
  | { action: 'SUPPRESS'; reason: 'DUPLICATE' | 'PUSH_DISABLED' | 'NO_BINDING' | 'EXPIRED_WHILE_QUIET' | 'INTENT_EXPIRED' };

/** Order: expired, duplicate, disabled, no binding, quiet hours. A deferral is re-decided at the new time (the dedupe key still blocks a second send). */
export function decideSend(f: SendFacts): SendDecision {
  if (f.intentExpiresAt.getTime() <= f.at.getTime()) return { action: 'SUPPRESS', reason: 'INTENT_EXPIRED' };
  if (f.alreadySent) return { action: 'SUPPRESS', reason: 'DUPLICATE' };
  if (!f.pushEnabled) return { action: 'SUPPRESS', reason: 'PUSH_DISABLED' };
  if (!f.hasBinding) return { action: 'SUPPRESS', reason: 'NO_BINDING' };
  const until = f.quiet ? f.quietEndsAt(f.at) : null;
  if (until) return until.getTime() >= f.intentExpiresAt.getTime() ? { action: 'SUPPRESS', reason: 'EXPIRED_WHILE_QUIET' } : { action: 'DEFER', until };
  return { action: 'SEND' };
}

/** A REVIEW_PENDING language falls back to English for the push (never an unreviewed machine text on a lock screen). */
export const effectiveLocale = (l: Locale): Locale => (LOCALE_REVIEW[l] === 'APPROVED' ? l : 'en');
