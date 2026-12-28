/**
 * Daily cost-cap alert copy and recipient parsing (founder 7 Dec 2026: default 10_000 EGP / day).
 * Channels: EMAIL, SMS, WhatsApp via MessagingHub. Recipients from env (never hard-coded phones in git).
 *
 *   COST_CAP_ALERT_EMAILS=ops@example.com,cfo@example.com
 *   COST_CAP_ALERT_PHONES=+2010…,+9715…   (E.164, used for SMS and WhatsApp)
 *   COST_CAP_WARN_BP=8000                 (optional; default 80%)
 */
export type CapAlertKind = 'WARN' | 'TRIPPED';

export type CapAlertCopy = { subject: string; body: string; templateId: string };

/** EGP display: minor units with 2 decimals (piastres). */
export function formatEgpFromMinor(minor: number): string {
  return (Math.max(0, minor) / 100).toLocaleString('en-EG', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

export function parseAlertEmails(raw = process.env.COST_CAP_ALERT_EMAILS): string[] {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))
    .slice(0, 20);
}

export function parseAlertPhones(raw = process.env.COST_CAP_ALERT_PHONES): string[] {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\+[1-9]\d{6,14}$/.test(s))
    .slice(0, 20);
}

export function warnAtBp(raw = process.env.COST_CAP_WARN_BP): number {
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 1 && n <= 10_000) return Math.floor(n);
  return 8000; // 80%
}

export function crossedThreshold(prevMinor: number, nextMinor: number, capMinor: number, bp: number): boolean {
  if (capMinor <= 0) return false;
  const thr = Math.ceil((capMinor * bp) / 10_000);
  return prevMinor < thr && nextMinor >= thr;
}

export function alertCopy(o: {
  kind: CapAlertKind;
  market: string;
  costMinor: number;
  capMinor: number;
  locale?: 'ar' | 'en';
}): CapAlertCopy {
  const locale = o.locale ?? 'en';
  const used = formatEgpFromMinor(o.costMinor);
  const cap = formatEgpFromMinor(o.capMinor);
  const pct = o.capMinor > 0 ? Math.min(100, Math.round((o.costMinor / o.capMinor) * 100)) : 0;
  if (o.kind === 'WARN') {
    return locale === 'ar'
      ? {
          templateId: 'ops.cost_cap.warn',
          subject: `تنبيه: اقتراب سقف التكلفة اليومي — ${o.market}`,
          body: `تنبيه كيورلي: سوق ${o.market} وصل إلى حوالي ${pct}% من سقف التكلفة اليومي (${used} من ${cap} ج.م). عند 100% يتحول المساعد إلى المسار الحتمي حتى منتصف الليل (توقيت القاهرة). راجع الميزانية في لوحة النمو.`,
        }
      : {
          templateId: 'ops.cost_cap.warn',
          subject: `Warning: daily cost cap nearing — ${o.market}`,
          body: `Kiorly alert: market ${o.market} reached ~${pct}% of the daily cost cap (${used} of ${cap} EGP). At 100% the WhatsApp assistant falls back to the deterministic booking machine until midnight Cairo time. Review budgets in the Growth ops console.`,
        };
  }
  return locale === 'ar'
    ? {
        templateId: 'ops.cost_cap.tripped',
        subject: `توقف: تم بلوغ سقف التكلفة اليومي — ${o.market}`,
        body: `تنبيه كيورلي: سوق ${o.market} بلغ سقف التكلفة اليومي (${used} / ${cap} ج.م). تم إيقاف مسار الذكاء الاصطناعي لبقية اليوم؛ الردود الحتمية فقط. يمكن لمسؤول المنصة إعادة الضابط يدوياً إن لزم.`,
      }
    : {
        templateId: 'ops.cost_cap.tripped',
        subject: `Breaker: daily cost cap reached — ${o.market}`,
        body: `Kiorly alert: market ${o.market} hit the daily cost cap (${used} / ${cap} EGP). The AI assistant path is off for the rest of the Cairo day; deterministic replies only. A platform super admin can reset the breaker if needed.`,
      };
}
