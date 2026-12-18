/**
 * PASSPORT V2 s25 (g7): provider growth toolkit. PURE.
 * Tenant metrics always carry a label: MEASURED (counted from this tenant's own records), ESTIMATED (formula with a stated baseline) or UNAVAILABLE (with the reason).
 * Posters and cards carry only a PUBLIC join code (identifies the public organization/branch/language context, nothing else). No patient names are ever rendered.
 */
import { randomBytes } from 'node:crypto';
// eslint-disable-next-line @typescript-eslint/no-var-requires
import * as QRCode from 'qrcode';

export type Label = 'MEASURED' | 'ESTIMATED' | 'UNAVAILABLE';
export interface TenantMetric { id: string; title: string; value: number | null; unit: string; label: Label; formula?: string; baseline?: string; sample?: number; reason?: string }
export const MIN_SAMPLE = 30;
export const K_MIN = 10;
export const DEFAULT_MANUAL_BASELINE_SECONDS = 90;
export const COUNTER_KINDS = ['ELIGIBLE_ARRIVAL', 'SELF_CHECKIN', 'REPEAT_BOOKING', 'DIRECT_REPEAT_BOOKING', 'INVOICE_ISSUED', 'INVOICE_DELIVERED_DIGITAL', 'FOLLOWUP_DUE', 'FOLLOWUP_COMPLETED', 'REGISTRATION_STARTED', 'REGISTRATION_COMPLETED', 'REGISTRATION_ABANDONED'] as const;
export const SAMPLE_KINDS = ['REGISTRATION_SECONDS_PASSPORT', 'REGISTRATION_SECONDS_MANUAL', 'SATISFACTION_1_5'] as const;

export interface TenantFacts {
  linkedPatients: number; invitations: number; activated: number;
  counters: Partial<Record<(typeof COUNTER_KINDS)[number], number>>;
  samples: { passportSeconds: number[]; manualSeconds: number[]; satisfaction: number[] };
  messagingCostMinor: number | null;
  profile: { filled: number; required: number } | null;
}
export const median = (xs: readonly number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

export function tenantMetrics(f: TenantFacts): TenantMetric[] {
  const c = f.counters, out: TenantMetric[] = [];
  const rate = (id: string, title: string, n: number | undefined, d: number | undefined, nName: string, dName: string) => {
    if (d === undefined || d === 0) out.push({ id, title, value: null, unit: 'percent', label: 'UNAVAILABLE', reason: `no ${dName} recorded for this tenant in the period` });
    else out.push({ id, title, value: pct(n ?? 0, d), unit: 'percent', label: 'MEASURED', formula: `${nName} / ${dName}`, sample: d });
  };
  out.push({ id: 'linked_patients', title: 'Linked patients', value: f.linkedPatients, unit: 'people', label: 'MEASURED', formula: 'distinct verified links to this organization', baseline: 'none' });
  rate('invitation_activation', 'Invitation to activation', f.activated, f.invitations, 'activated people', 'invitations');
  rate('self_check_in', 'Self check-in among eligible arrivals', c.SELF_CHECKIN, c.ELIGIBLE_ARRIVAL, 'self check-ins', 'eligible arrivals');
  rate('direct_rebooking', 'Repeat bookings made directly', c.DIRECT_REPEAT_BOOKING, c.REPEAT_BOOKING, 'direct repeat bookings', 'repeat bookings');
  rate('digital_invoice_delivery', 'Digital invoices delivered', c.INVOICE_DELIVERED_DIGITAL, c.INVOICE_ISSUED, 'digitally delivered invoices', 'issued invoices');
  rate('followup_completion', 'Follow-ups completed', c.FOLLOWUP_COMPLETED, c.FOLLOWUP_DUE, 'follow-ups completed', 'follow-ups due');
  rate('registration_friction', 'Registrations abandoned (friction)', c.REGISTRATION_ABANDONED, c.REGISTRATION_STARTED, 'registrations abandoned', 'registrations started');
  out.push(f.profile && f.profile.required > 0
    ? { id: 'profile_completeness', title: 'Profile completeness', value: pct(f.profile.filled, f.profile.required), unit: 'percent', label: 'MEASURED', formula: 'filled required fields / required fields', sample: f.profile.required }
    : { id: 'profile_completeness', title: 'Profile completeness', value: null, unit: 'percent', label: 'UNAVAILABLE', reason: 'no profile configured' });
  out.push(f.messagingCostMinor === null || f.invitations === 0
    ? { id: 'communication_cost', title: 'Communication cost per invitation', value: null, unit: 'minor currency units', label: 'UNAVAILABLE', reason: f.invitations === 0 ? 'no invitations in the period' : 'no cost lines attributed to this tenant' }
    : { id: 'communication_cost', title: 'Communication cost per invitation', value: Math.round(f.messagingCostMinor / f.invitations), unit: 'minor currency units', label: 'MEASURED', formula: 'attributed messaging cost / invitations', sample: f.invitations });
  const sat = f.samples.satisfaction;
  out.push(sat.length < K_MIN
    ? { id: 'private_satisfaction', title: 'Private satisfaction (1 to 5)', value: null, unit: 'score', label: 'UNAVAILABLE', reason: `fewer than ${K_MIN} responses; withheld so no individual can be identified`, sample: sat.length }
    : { id: 'private_satisfaction', title: 'Private satisfaction (1 to 5)', value: Math.round((sat.reduce((a, b) => a + b, 0) / sat.length) * 100) / 100, unit: 'score', label: 'MEASURED', formula: 'mean of private responses', sample: sat.length });
  out.push(timeSaving(f));
  return out;
}

/** Time saved = (manual median - Passport median) x Passport-assisted registrations. Measured only when both medians come from at least MIN_SAMPLE timed registrations of this tenant. */
export function timeSaving(f: TenantFacts): TenantMetric {
  const p = median(f.samples.passportSeconds), m = median(f.samples.manualSeconds);
  const done = f.counters.REGISTRATION_COMPLETED ?? 0;
  const formula = '(median manual seconds - median Passport seconds) x completed Passport registrations';
  if (p === null) return { id: 'time_saved_seconds', title: 'Registration time saved', value: null, unit: 'seconds', label: 'UNAVAILABLE', formula, reason: 'no timed Passport registrations yet' };
  const measured = f.samples.passportSeconds.length >= MIN_SAMPLE && f.samples.manualSeconds.length >= MIN_SAMPLE && m !== null;
  const base = measured ? m! : DEFAULT_MANUAL_BASELINE_SECONDS;
  const saved = Math.max(0, base - p) * done;
  return { id: 'time_saved_seconds', title: 'Registration time saved', value: Math.round(saved), unit: 'seconds', label: measured ? 'MEASURED' : 'ESTIMATED', formula, baseline: measured ? `tenant median manual ${m}s (n=${f.samples.manualSeconds.length}), Passport median ${p}s (n=${f.samples.passportSeconds.length})` : `ASSUMED manual baseline ${DEFAULT_MANUAL_BASELINE_SECONDS}s because fewer than ${MIN_SAMPLE} timed manual and Passport samples exist; Passport median ${p}s (n=${f.samples.passportSeconds.length})`, sample: f.samples.passportSeconds.length };
}

// ───────────── join codes, QR, print ─────────────
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alike characters
export const JOIN_CODE = /^[abcdefghjkmnpqrstuvwxyz23456789]{10}$/;
export const newJoinCode = (): string => { const b = randomBytes(10); return Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join(''); };
export const LOCALES = ['ar', 'en', 'fr', 'es'] as const;
export type Locale = (typeof LOCALES)[number];
export const joinUrl = (base: string, code: string): string => `${base.replace(/\/+$/, '')}/p/join/${code}`;
/** The code must resolve to public context only; any redirect target is checked against the platform host allowlist. */
export const redirectAllowed = (target: string, allowedHosts: readonly string[]): boolean => { try { const u = new URL(target); return u.protocol === 'https:' && allowedHosts.includes(u.host); } catch { return false; } };

export const PRINT_SIZES = { A4: { wMm: 210, hMm: 297, qrMm: 110 }, A5: { wMm: 148, hMm: 210, qrMm: 80 }, CARD: { wMm: 85.6, hMm: 54, qrMm: 30 }, DISPLAY: { wMm: 508, hMm: 286, qrMm: 180 } } as const;
export type PrintSize = keyof typeof PRINT_SIZES;
export const MIN_MODULE_MM = 0.5;
export function qrMatrix(url: string): { size: number; get: (x: number, y: number) => boolean } {
  const q = QRCode.create(url, { errorCorrectionLevel: 'M' }); const n = q.modules.size;
  return { size: n, get: (x, y) => q.modules.get(x, y) === 1 || (q.modules.get(x, y) as unknown) === true };
}
/** Scan quality check: module size in millimetres including the 4-module quiet zone. Fails the poster build instead of printing something unscannable. */
export function printCheck(url: string, size: PrintSize): { ok: boolean; modules: number; moduleMm: number; quietZoneMm: number; reason?: string } {
  const spec = PRINT_SIZES[size]; const n = qrMatrix(url).size; const moduleMm = spec.qrMm / (n + 8);
  return { ok: moduleMm >= MIN_MODULE_MM, modules: n, moduleMm: Math.round(moduleMm * 1000) / 1000, quietZoneMm: Math.round(moduleMm * 4 * 100) / 100, ...(moduleMm >= MIN_MODULE_MM ? {} : { reason: `module ${moduleMm.toFixed(2)}mm is below ${MIN_MODULE_MM}mm` }) };
}

export const POSTER_TEXT: Record<Locale, { title: (org: string) => string; step1: string; step2: string; step3: string; voluntary: string; powered: string; branch: string }> = {
  en: { title: (o) => `Link your records with ${o}`, step1: 'Scan the code', step2: 'Confirm it is you', step3: 'Choose what to share', voluntary: 'Optional. You can still register at the desk.', powered: 'Powered by Kiorly', branch: 'Branch' },
  ar: { title: (o) => `اربط سجلاتك مع ${o}`, step1: 'امسح الرمز', step2: 'أكد أنك صاحب الحساب', step3: 'اختر ما تريد مشاركته', voluntary: 'اختياري. يمكنك التسجيل عند الاستقبال.', powered: 'بدعم من كيورلي', branch: 'الفرع' },
  fr: { title: (o) => `Reliez vos dossiers avec ${o}`, step1: 'Scannez le code', step2: 'Confirmez votre identité', step3: 'Choisissez ce que vous partagez', voluntary: 'Facultatif. Vous pouvez toujours vous inscrire à l’accueil.', powered: 'Propulsé par Kiorly', branch: 'Site' },
  es: { title: (o) => `Vincule sus registros con ${o}`, step1: 'Escanee el código', step2: 'Confirme que es usted', step3: 'Elija qué compartir', voluntary: 'Opcional. También puede registrarse en recepción.', powered: 'Con tecnología de Kiorly', branch: 'Sede' },
};
export const TRANSLATION_STATUS: Record<Locale, 'NATIVE_DRAFT' | 'REVIEW_PENDING'> = { en: 'NATIVE_DRAFT', ar: 'REVIEW_PENDING', fr: 'REVIEW_PENDING', es: 'REVIEW_PENDING' };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export interface PosterInput { orgDisplayName: string; branchName: string | null; locale: Locale; size: PrintSize; url: string; brandColor?: string }
/** SVG in physical units (mm). Text for Arabic is right-to-left with text-anchor end. No patient data; only public names and the public join URL. */
export function renderPosterSvg(p: PosterInput): { svg: string; check: ReturnType<typeof printCheck> } {
  const spec = PRINT_SIZES[p.size]; const check = printCheck(p.url, p.size);
  if (!check.ok) throw new Error(`POSTER_UNSCANNABLE: ${check.reason}`);
  const t = POSTER_TEXT[p.locale]; const rtl = p.locale === 'ar'; const m = qrMatrix(p.url); const n = m.size; const mod = spec.qrMm / (n + 8);
  const W = spec.wMm, H = spec.hMm, small = p.size === 'CARD'; const color = /^#[0-9a-fA-F]{6}$/.test(p.brandColor ?? '') ? p.brandColor! : '#1d3a8a';
  const fs = (k: number) => Math.round(W * k * 100) / 100; const x0 = (W - spec.qrMm) / 2, y0 = small ? H * 0.34 : H * 0.28;
  const anchor = rtl ? 'end' : 'start'; const tx = rtl ? W - W * 0.06 : W * 0.06;
  let rects = ''; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m.get(x, y)) rects += `<rect x="${(x0 + (x + 4) * mod).toFixed(3)}" y="${(y0 + (y + 4) * mod).toFixed(3)}" width="${mod.toFixed(3)}" height="${mod.toFixed(3)}"/>`;
  const steps = [t.step1, t.step2, t.step3].map((s, i) => `<g><circle cx="${(rtl ? W - W * 0.09 : W * 0.09).toFixed(2)}" cy="${(y0 + spec.qrMm + H * (small ? 0.04 : 0.06) + i * H * (small ? 0.05 : 0.055)).toFixed(2)}" r="${fs(0.02)}" fill="${color}"/><text x="${(rtl ? W - W * 0.09 : W * 0.09).toFixed(2)}" y="${(y0 + spec.qrMm + H * (small ? 0.04 : 0.06) + i * H * (small ? 0.05 : 0.055) + fs(0.007)).toFixed(2)}" font-size="${fs(0.022)}" fill="#fff" text-anchor="middle">${i + 1}</text><text x="${(rtl ? W - W * 0.14 : W * 0.14).toFixed(2)}" y="${(y0 + spec.qrMm + H * (small ? 0.04 : 0.06) + i * H * (small ? 0.05 : 0.055) + fs(0.007)).toFixed(2)}" font-size="${fs(0.03)}" text-anchor="${anchor}">${esc(s)}</text></g>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}" direction="${rtl ? 'rtl' : 'ltr'}" lang="${p.locale}" role="img" aria-label="${esc(t.title(p.orgDisplayName))}"><rect width="${W}" height="${H}" fill="#fff"/><rect width="${W}" height="${(H * 0.03).toFixed(2)}" fill="${color}"/><text x="${tx.toFixed(2)}" y="${(H * 0.12).toFixed(2)}" font-size="${fs(0.05)}" font-weight="700" text-anchor="${anchor}" font-family="Noto Naskh Arabic, Noto Sans, sans-serif">${esc(t.title(p.orgDisplayName))}</text>${p.branchName ? `<text x="${tx.toFixed(2)}" y="${(H * 0.17).toFixed(2)}" font-size="${fs(0.03)}" text-anchor="${anchor}">${esc(t.branch)}: ${esc(p.branchName)}</text>` : ''}<g fill="#000">${rects}</g>${steps}<text x="${tx.toFixed(2)}" y="${(H * 0.955).toFixed(2)}" font-size="${fs(0.02)}" text-anchor="${anchor}">${esc(t.voluntary)}</text><text x="${(rtl ? W * 0.06 : W - W * 0.06).toFixed(2)}" y="${(H * 0.985).toFixed(2)}" font-size="${fs(0.018)}" text-anchor="${rtl ? 'start' : 'end'}" fill="#555">${esc(t.powered)}</text></svg>`;
  return { svg, check };
}

// ───────────── staff training ─────────────
export const TRAINING_MODULES = ['REGISTRATION_AT_DESK', 'HELPING_A_PATIENT_LINK', 'WHEN_THE_PATIENT_SAYS_NO'] as const;
export const TRAINING: Record<(typeof TRAINING_MODULES)[number], Record<Locale, string[]>> = {
  REGISTRATION_AT_DESK: {
    en: ['Ask whether the patient already has a Kiorly Passport.', 'If yes, scan their code or search with their consent; never ask for their password or codes.', 'If no, register the usual way. Passport is optional.'],
    ar: ['اسأل المريض إن كان لديه جواز كيورلي.', 'إن كان لديه، امسح رمزه أو ابحث بموافقته، ولا تطلب كلمة المرور أو الرموز أبدًا.', 'إن لم يكن، سجّل بالطريقة المعتادة. الجواز اختياري.'],
    fr: ['Demandez si le patient a déjà un Passeport Kiorly.', 'Si oui, scannez son code ou cherchez avec son accord; ne demandez jamais mot de passe ni codes.', 'Sinon, inscrivez-le comme d’habitude. Le Passeport est facultatif.'],
    es: ['Pregunte si el paciente ya tiene un Pasaporte Kiorly.', 'Si es así, escanee su código o busque con su permiso; nunca pida contraseñas ni códigos.', 'Si no, regístrelo como siempre. El Pasaporte es opcional.'],
  },
  HELPING_A_PATIENT_LINK: {
    en: ['Show the branch poster and let the patient scan it on their own phone.', 'Wait while they confirm their identity; you never see their codes.', 'Check the screen shows the right organization and branch before they continue.'],
    ar: ['اعرض ملصق الفرع ودع المريض يمسحه بهاتفه.', 'انتظر حتى يؤكد هويته؛ لن ترى رموزه أبدًا.', 'تأكد أن الشاشة تعرض المنشأة والفرع الصحيحين قبل المتابعة.'],
    fr: ['Montrez l’affiche du site et laissez le patient la scanner avec son téléphone.', 'Attendez qu’il confirme son identité; vous ne voyez jamais ses codes.', 'Vérifiez que l’écran affiche le bon établissement et le bon site.'],
    es: ['Muestre el cartel de la sede y deje que el paciente lo escanee con su teléfono.', 'Espere a que confirme su identidad; usted nunca ve sus códigos.', 'Compruebe que la pantalla muestra la organización y la sede correctas.'],
  },
  WHEN_THE_PATIENT_SAYS_NO: {
    en: ['Accept the answer without pressure; care does not depend on it.', 'Do not offer discounts or favours for sharing or linking.', 'Register manually and note nothing about the refusal in the clinical record.'],
    ar: ['اقبل الإجابة دون ضغط؛ الرعاية لا تعتمد عليها.', 'لا تعرض خصومات أو مزايا مقابل المشاركة أو الربط.', 'سجّل يدويًا ولا تدوّن شيئًا عن الرفض في السجل الطبي.'],
    fr: ['Acceptez la réponse sans pression; les soins n’en dépendent pas.', 'Ne proposez ni remises ni faveurs pour le partage ou le lien.', 'Inscrivez manuellement et ne notez rien sur le refus dans le dossier clinique.'],
    es: ['Acepte la respuesta sin presión; la atención no depende de ella.', 'No ofrezca descuentos ni favores por compartir o vincular.', 'Registre manualmente y no anote el rechazo en la historia clínica.'],
  },
};
const COERCION = /(discount|free\b|reward|gift|prize|bonus|mandatory|must link|required to|otherwise|خصم|مجان|هدي|جائز|إجباري|ملزم|remise|gratuit|cadeau|obligatoire|descuento|gratis|regalo|obligatorio)/i;
/** Tenant-written invitation or poster text may not tie anything to sharing or linking, nor make it a condition of care. */
export const checkInvitationCopy = (text: string): { ok: true } | { ok: false; code: 'COERCIVE_OR_INCENTIVE_COPY'; message: string } => COERCION.test(text) ? { ok: false, code: 'COERCIVE_OR_INCENTIVE_COPY', message: 'Copy may not offer incentives or make linking a condition of care' } : { ok: true };
export const DISPLAY_NAME = /^[\p{L}\p{N} .,&'’()\-]{2,80}$/u;
