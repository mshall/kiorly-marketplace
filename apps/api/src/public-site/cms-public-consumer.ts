/**
 * CMS public consumer (WS5 / ENT-02 residual after #219).
 *
 * Reads `CmsPublishStaging` rows written by Control Center publish and turns
 * them into public EN/AR HTML documents for the SEO/CDN pipeline.
 * No second CMS; no admin auth; no AI. Scripts/tracking stay stripped.
 */
import { damPublicImageSrcAllowed } from '@kiorly/platform/ops/ops-public';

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
  /** Constrained page-builder blocks from CMS staging (R10-08). */
  blocks?: unknown[];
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
  if (Array.isArray(o.blocks)) out.blocks = o.blocks;
  return out;
}

export function cmsPublicDocumentTitle(payload: CmsPublicPayload): string {
  return (payload.seoTitle || payload.title || payload.question || 'Kiorly').slice(0, 200);
}

function localePick(v: unknown, locale: CmsPublicLocale): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (typeof o[locale] === 'string') return o[locale] as string;
    if (typeof o.en === 'string') return o.en;
    if (typeof o.ar === 'string') return o.ar;
  }
  return '';
}

/** Render constrained page-builder blocks to safe HTML (no scripts). CLEAN DAM images use a version-aware public src when the service resolved one. */
export function renderCmsBlocksHtml(blocks: unknown, locale: CmsPublicLocale): string {
  if (!Array.isArray(blocks) || !blocks.length) return '';
  const parts: string[] = [];
  for (const raw of blocks.slice(0, 40)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const type = String((raw as { type?: unknown }).type ?? '');
    const props = ((raw as { props?: Record<string, unknown> }).props ?? {}) as Record<string, unknown>;
    if (type === 'hero') {
      const h = escapeText(localePick(props.heading, locale));
      const sub = escapeText(localePick(props.subheading, locale));
      const label = escapeText(localePick(props.ctaLabel, locale));
      const href = localePick(props.ctaHref, locale);
      parts.push(`<section class="cms-hero">${h ? `<h2>${h}</h2>` : ''}${sub ? `<p>${sub}</p>` : ''}${label && href && /^(https:\/\/|\/)/i.test(href) ? `<p><a href="${escapeText(href)}">${label}</a></p>` : ''}</section>`);
    } else if (type === 'heading') {
      const text = escapeText(localePick(props.text, locale));
      const level = props.level === 3 ? 'h3' : 'h2';
      if (text) parts.push(`<${level}>${text}</${level}>`);
    } else if (type === 'richText') {
      const html = sanitizePublicCmsHtml(localePick(props.bodyHtml ?? props.html, locale));
      if (html) parts.push(`<div class="cms-rich">${html}</div>`);
    } else if (type === 'cta' || type === 'button' || type === 'link') {
      const label = escapeText(localePick(props.label, locale));
      const href = localePick(props.href, locale);
      if (label && href && /^(https:\/\/|\/)/i.test(href)) parts.push(`<p class="cms-cta"><a href="${escapeText(href)}">${label}</a></p>`);
    } else if (type === 'image') {
      const alt = escapeText(localePick(props.alt, locale) || (typeof props.altText === 'string' ? props.altText : '') || 'Image');
      const assetId = typeof props.assetId === 'string' ? escapeText(props.assetId) : '';
      const src = damPublicImageSrcAllowed(props.src) ? escapeText(props.src) : '';
      if (src) {
        parts.push(`<figure class="cms-image" data-asset="${assetId}"><img src="${src}" alt="${alt}"/><figcaption>${alt}</figcaption></figure>`);
      } else {
        // Non-CLEAN / unresolved assets stay alt-only placeholders (never invent a URL).
        parts.push(`<figure class="cms-image" data-asset="${assetId}"><figcaption>${alt}</figcaption></figure>`);
      }
    } else if (type === 'faqList' && Array.isArray(props.items)) {
      const items = props.items.slice(0, 30).map((it) => {
        if (!it || typeof it !== 'object') return '';
        const q = escapeText(localePick((it as { question?: unknown }).question, locale));
        const a = sanitizePublicCmsHtml(localePick((it as { answerHtml?: unknown }).answerHtml, locale));
        return q ? `<details><summary>${q}</summary>${a}</details>` : '';
      }).filter(Boolean);
      if (items.length) parts.push(`<section class="cms-faq">${items.join('')}</section>`);
    } else if (type === 'testimonials' && Array.isArray(props.items)) {
      const items = props.items.slice(0, 20).map((it) => {
        if (!it || typeof it !== 'object') return '';
        const quote = escapeText(localePick((it as { quote?: unknown }).quote, locale));
        const author = escapeText(localePick((it as { author?: unknown }).author, locale));
        const role = escapeText(localePick((it as { role?: unknown }).role, locale));
        return quote ? `<blockquote><p>${quote}</p><footer>${author}${role ? ` — ${role}` : ''}</footer></blockquote>` : '';
      }).filter(Boolean);
      if (items.length) parts.push(`<section class="cms-testimonials">${items.join('')}</section>`);
    } else if (type === 'pricing' && Array.isArray(props.items)) {
      const items = props.items.slice(0, 12).map((it) => {
        if (!it || typeof it !== 'object') return '';
        const name = escapeText(localePick((it as { name?: unknown }).name, locale));
        const price = escapeText(localePick((it as { priceLabel?: unknown }).priceLabel, locale));
        const features = sanitizePublicCmsHtml(localePick((it as { features?: unknown }).features, locale));
        const ctaLabel = escapeText(localePick((it as { ctaLabel?: unknown }).ctaLabel, locale));
        const ctaHref = localePick((it as { ctaHref?: unknown }).ctaHref, locale);
        const cta = ctaLabel && ctaHref && /^(https:\/\/|\/)/i.test(ctaHref) ? `<p><a href="${escapeText(ctaHref)}">${ctaLabel}</a></p>` : '';
        return name ? `<div class="cms-price"><h3>${name}</h3><p><strong>${price}</strong></p>${features}${cta}</div>` : '';
      }).filter(Boolean);
      if (items.length) parts.push(`<section class="cms-pricing">${items.join('')}</section>`);
    }
    // seo block is metadata-only — skipped in body
  }
  return parts.join('\n');
}

export function cmsPublicBodyHtml(payload: CmsPublicPayload, locale: CmsPublicLocale = 'en'): string {
  const fromBlocks = renderCmsBlocksHtml(payload.blocks, locale);
  if (fromBlocks) return fromBlocks;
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
  const body = cmsPublicBodyHtml(input.payload, input.locale);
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
