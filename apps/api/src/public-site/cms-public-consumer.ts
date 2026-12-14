/**
 * CMS public consumer (WS5 / ENT-02 residual after #219).
 *
 * Reads `CmsPublishStaging` rows written by Control Center publish and turns
 * them into public EN/AR HTML documents for the SEO/CDN pipeline.
 * No second CMS; no admin auth; no AI. Scripts/tracking stay stripped.
 */

export const CMS_PUBLIC_LOCALES = ['en', 'ar'] as const;
export type CmsPublicLocale = (typeof CMS_PUBLIC_LOCALES)[number];

export type CmsStagingRow = {
  contentKey: string;
  documentId: string;
  version: number;
  locale: string;
  surface: string;
  type: string;
  market: string;
  slug: string;
  payload: unknown;
  checksum: string;
  publishedAt: Date | string;
  expiresAt: Date | string | null;
  verifiedAt?: Date | string | null;
};

export type CmsPublicPayload = {
  title?: string;
  summary?: string;
  bodyHtml?: string;
  question?: string;
  answerHtml?: string;
  seoTitle?: string;
  seoDescription?: string;
  ctaLabel?: string;
  ctaHref?: string;
  category?: string;
  effectiveDate?: string;
};

/** Same contentKey shape the publish path writes. */
export function cmsContentKey(input: {
  surface: string;
  type: string;
  market: string;
  slug: string;
  locale: string;
}): string {
  return `${input.surface}/${String(input.type).toLowerCase()}/${input.market}/${input.slug}/${input.locale}`;
}

export function parseCmsContentKey(key: string): {
  surface: string;
  type: string;
  market: string;
  slug: string;
  locale: string;
} | null {
  const parts = key.split('/');
  if (parts.length !== 5) return null;
  const [surface, type, market, slug, locale] = parts;
  if (!surface || !type || !market || !slug || !locale) return null;
  if (!/^[a-z]+$/.test(surface) || !/^[a-z_]+$/.test(type) || !/^[A-Z]{2}$/.test(market)) return null;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  if (!CMS_PUBLIC_LOCALES.includes(locale as CmsPublicLocale)) return null;
  return { surface, type, market, slug, locale };
}

export function isCmsStagingLive(row: Pick<CmsStagingRow, 'expiresAt'>, now = new Date()): boolean {
  if (row.expiresAt == null) return true;
  const t = row.expiresAt instanceof Date ? row.expiresAt.getTime() : new Date(row.expiresAt).getTime();
  if (!Number.isFinite(t)) return false;
  return t > now.getTime();
}

/** Defense-in-depth strip before public HTML (mirrors constrained CMS allow-list intent). */
export function sanitizePublicCmsHtml(input: unknown): string {
  if (input == null || input === '') return '';
  if (typeof input !== 'string') return '';
  // Strip dangerous elements first; refuse entirely if tracking / javascript: remains.
  let html = input
    .replace(/<\s*(script|style|iframe|object|embed|link|meta|base|form|input|button|textarea|select)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|link|meta|base|form|input|button|textarea|select)[^>]*\/?\s*>/gi, '');
  if (/google-analytics|googletagmanager|facebook\.net|hotjar|segment\.|mixpanel|doubleclick|gtag\(|fbq\(|javascript:/i.test(html)) {
    return '';
  }
  html = html.replace(/\s(on\w+|style|srcdoc|formaction)\s*=\s*(".*?"|'.*?'|[^\s>]+)/gi, '');
  const allowed = new Set(['p', 'br', 'strong', 'em', 'ul', 'ol', 'li', 'h2', 'h3', 'a']);
  html = html.replace(/<\/?([a-z0-9]+)(\s[^>]*)?>/gi, (full, tag: string) => (allowed.has(tag.toLowerCase()) ? full : ''));
  return html.trim().slice(0, 20_000);
}

export function asCmsPublicPayload(raw: unknown): CmsPublicPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const out: CmsPublicPayload = {};
  for (const k of ['title', 'summary', 'question', 'seoTitle', 'seoDescription', 'ctaLabel', 'ctaHref', 'category', 'effectiveDate'] as const) {
    if (typeof o[k] === 'string') out[k] = o[k] as string;
  }
  if (typeof o.bodyHtml === 'string') out.bodyHtml = sanitizePublicCmsHtml(o.bodyHtml);
  if (typeof o.answerHtml === 'string') out.answerHtml = sanitizePublicCmsHtml(o.answerHtml);
  return out;
}

export function cmsPublicDocumentTitle(payload: CmsPublicPayload): string {
  return (payload.seoTitle || payload.title || payload.question || 'Kiorly').slice(0, 200);
}

export function cmsPublicBodyHtml(payload: CmsPublicPayload): string {
  if (payload.bodyHtml) return payload.bodyHtml;
  if (payload.answerHtml) {
    const q = payload.question ? `<h2>${escapeText(payload.question)}</h2>` : '';
    return `${q}${payload.answerHtml}`;
  }
  if (payload.summary) return `<p>${escapeText(payload.summary)}</p>`;
  return '';
}

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Minimal bilingual HTML document for CDN / Lighthouse verification (EN or AR). */
export function renderCmsPublicHtml(input: {
  locale: CmsPublicLocale;
  market: string;
  type: string;
  slug: string;
  payload: CmsPublicPayload;
  publishedAt: string;
  version: number;
}): string {
  const dir = input.locale === 'ar' ? 'rtl' : 'ltr';
  const title = escapeText(cmsPublicDocumentTitle(input.payload));
  const desc = escapeText((input.payload.seoDescription || input.payload.summary || '').slice(0, 300));
  const body = cmsPublicBodyHtml(input.payload);
  const brand = input.locale === 'ar' ? 'كيورلي' : 'Kiorly';
  return `<!DOCTYPE html>
<html lang="${input.locale}" dir="${dir}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title}</title>
${desc ? `<meta name="description" content="${desc}"/>` : ''}
<meta name="kx-cms-type" content="${escapeText(input.type)}"/>
<meta name="kx-cms-slug" content="${escapeText(input.slug)}"/>
<meta name="kx-cms-market" content="${escapeText(input.market)}"/>
<meta name="kx-cms-version" content="${input.version}"/>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;padding:2rem;line-height:1.6;color:#111;background:#f7f7f5}
  main{max-width:44rem;margin:0 auto}
  header{margin-bottom:1.5rem}
  .brand{font-size:1.25rem;font-weight:700;letter-spacing:-0.02em}
  .meta{color:#555;font-size:0.875rem}
  article :is(h2,h3){margin-top:1.25rem}
  a{color:#0b57d0}
</style>
</head>
<body>
<main>
<header>
  <div class="brand">${brand}</div>
  <p class="meta">${escapeText(input.type)} · ${escapeText(input.market)} · ${escapeText(input.publishedAt.slice(0, 10))}</p>
  <h1>${title}</h1>
</header>
<article>${body}</article>
</main>
</body>
</html>
`;
}
