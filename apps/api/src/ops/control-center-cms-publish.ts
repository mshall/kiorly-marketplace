/**
 * ENT-02 — Enterprise CMS publishing depth (Control Center content hub).
 *
 * Extends the existing CMS hub (/control-center/content + SEO / growth landing / plans) with a real
 * Draft → … → Publish → Verify → Rollback workflow. This is NOT a second CMS: it stores editorial
 * documents that the existing SEO/static pipeline can stage, and links back to the hub surfaces.
 *
 * Pure rules only (no Nest, no Prisma, no clock side effects beyond injected `now`).
 */

export const CMS_PUBLISH_ENABLE_ENV = 'CONTROL_CENTER_CMS_PUBLISH_ENABLED';

/** OFF by default: only an explicit true / 1 / on enables the publishing workflow. */
export function cmsPublishEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env[CMS_PUBLISH_ENABLE_ENV] ?? '').trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'on';
}

export function cmsPublishDenial(env: NodeJS.ProcessEnv = process.env): {
  code: 'FEATURE_DISABLED'; key: string; scope: 'env'; message: string;
} | null {
  if (cmsPublishEnabled(env)) return null;
  return {
    code: 'FEATURE_DISABLED',
    key: CMS_PUBLISH_ENABLE_ENV,
    scope: 'env',
    message: `CMS publishing is off (set ${CMS_PUBLISH_ENABLE_ENV}=true to enable)`,
  };
}

// ── roles ──────────────────────────────────────────────────────────────────────────────────────

const BREAK_GLASS = ['platform_owner', 'super_admin'] as const;
/** Read catalogue, drafts, history, staging, compare. */
export const CMS_READ_ROLES: readonly string[] = [
  ...BREAK_GLASS, 'marketplace_super_admin', 'business_super_admin', 'growth_admin', 'marketing', 'kiorly_marketing', 'legal', 'kiorly_legal',
];
/** Create / edit drafts, validate, preview, submit for review, schedule, withdraw own draft. */
export const CMS_WRITE_ROLES: readonly string[] = [
  ...BREAK_GLASS, 'marketplace_super_admin', 'business_super_admin', 'growth_admin', 'marketing', 'kiorly_marketing', 'legal', 'kiorly_legal',
];
/** Approve / reject (maker-checker) and publish / verify / rollback. */
export const CMS_APPROVE_ROLES: readonly string[] = [
  ...BREAK_GLASS, 'marketplace_super_admin', 'business_super_admin', 'legal', 'kiorly_legal',
];

export interface CmsCapabilities { read: boolean; write: boolean; approve: boolean }
export function cmsCapabilities(roles: readonly string[]): CmsCapabilities {
  const has = (list: readonly string[]) => roles.some((r) => list.includes(r));
  return { read: has(CMS_READ_ROLES), write: has(CMS_WRITE_ROLES), approve: has(CMS_APPROVE_ROLES) };
}

// ── content types + templates ──────────────────────────────────────────────────────────────────

export const CMS_CONTENT_TYPES = [
  'MARKETPLACE_PAGE', 'BUSINESS_PAGE', 'VERTICAL_PAGE', 'COUNTRY_PAGE',
  'BANNER', 'FAQ', 'HELP', 'ANNOUNCEMENT', 'LEGAL', 'SEO',
] as const;
export type CmsContentType = (typeof CMS_CONTENT_TYPES)[number];

export const CMS_LOCALES = ['en', 'ar'] as const;
export type CmsLocale = (typeof CMS_LOCALES)[number];

/** Constrained templates: only these keys may appear; free HTML is refused except sanitized bodyHtml. */
export const CMS_TEMPLATES: Record<CmsContentType, readonly string[]> = {
  MARKETPLACE_PAGE: ['title', 'summary', 'bodyHtml', 'ctaLabel', 'ctaHref', 'seoTitle', 'seoDescription'],
  BUSINESS_PAGE: ['title', 'summary', 'bodyHtml', 'ctaLabel', 'ctaHref', 'seoTitle', 'seoDescription'],
  VERTICAL_PAGE: ['title', 'summary', 'bodyHtml', 'vertical', 'seoTitle', 'seoDescription'],
  COUNTRY_PAGE: ['title', 'summary', 'bodyHtml', 'countryCode', 'seoTitle', 'seoDescription'],
  BANNER: ['title', 'bodyHtml', 'ctaLabel', 'ctaHref', 'priority'],
  FAQ: ['question', 'answerHtml', 'category'],
  HELP: ['title', 'bodyHtml', 'category', 'seoTitle'],
  ANNOUNCEMENT: ['title', 'bodyHtml', 'severity', 'ctaLabel', 'ctaHref'],
  LEGAL: ['title', 'bodyHtml', 'effectiveDate', 'seoTitle'],
  SEO: ['seoTitle', 'seoDescription', 'canonicalPath', 'noindex'],
};

export const CMS_SURFACES = ['marketplace', 'business', 'shared'] as const;
export type CmsSurface = (typeof CMS_SURFACES)[number];

export function defaultSurfaceFor(type: CmsContentType): CmsSurface {
  if (type === 'BUSINESS_PAGE' || type === 'HELP') return 'business';
  if (type === 'LEGAL' || type === 'ANNOUNCEMENT' || type === 'FAQ') return 'shared';
  return 'marketplace';
}

// ── workflow states (Final Directive §37 ENT-02) ───────────────────────────────────────────────

export const CMS_WORKFLOW_STATES = [
  'DRAFT', 'VALIDATED', 'PREVIEWED', 'IN_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED', 'VERIFIED',
  'REJECTED', 'WITHDRAWN', 'SUPERSEDED',
] as const;
export type CmsWorkflowState = (typeof CMS_WORKFLOW_STATES)[number];

/** Human-readable pipeline order for the hub UI (terminal states excluded). */
export const CMS_PIPELINE: readonly CmsWorkflowState[] = [
  'DRAFT', 'VALIDATED', 'PREVIEWED', 'IN_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED', 'VERIFIED',
];

type Transition = { from: readonly CmsWorkflowState[]; to: CmsWorkflowState; action: string; needsApprove?: boolean };

export const CMS_TRANSITIONS: readonly Transition[] = [
  { from: ['DRAFT', 'REJECTED'], to: 'VALIDATED', action: 'validate' },
  { from: ['VALIDATED'], to: 'PREVIEWED', action: 'preview' },
  { from: ['PREVIEWED'], to: 'IN_REVIEW', action: 'submit' },
  { from: ['IN_REVIEW'], to: 'APPROVED', action: 'approve', needsApprove: true },
  { from: ['IN_REVIEW'], to: 'REJECTED', action: 'reject', needsApprove: true },
  { from: ['APPROVED'], to: 'SCHEDULED', action: 'schedule' },
  { from: ['APPROVED', 'SCHEDULED'], to: 'PUBLISHED', action: 'publish', needsApprove: true },
  { from: ['PUBLISHED'], to: 'VERIFIED', action: 'verify', needsApprove: true },
  { from: ['DRAFT', 'VALIDATED', 'PREVIEWED', 'IN_REVIEW', 'APPROVED', 'SCHEDULED'], to: 'WITHDRAWN', action: 'withdraw' },
];

export function canTransition(from: CmsWorkflowState, action: string): Transition | null {
  return CMS_TRANSITIONS.find((t) => t.action === action && (t.from as readonly string[]).includes(from)) ?? null;
}

export function isEditableStatus(status: CmsWorkflowState): boolean {
  return status === 'DRAFT' || status === 'REJECTED';
}

// ── HTML / payload safety ──────────────────────────────────────────────────────────────────────

const ALLOWED_TAGS = new Set(['p', 'br', 'strong', 'em', 'ul', 'ol', 'li', 'h2', 'h3', 'a']);
const FORBIDDEN_ATTR = /on\w+|style|srcdoc|formaction|xlink:href/i;
const TRACKING_HINT = /google-analytics|googletagmanager|facebook\.net|hotjar|segment\.|mixpanel|doubleclick|gtag\(|fbq\(/i;

export interface CmsIssue { path: string; code: string; message: string }

/** Strip scripts, event handlers, tracking hosts, and non-allowlisted tags. Returns sanitized HTML + issues. */
export function sanitizeConstrainedHtml(input: unknown, path: string): { html: string; issues: CmsIssue[] } {
  const issues: CmsIssue[] = [];
  if (input == null || input === '') return { html: '', issues };
  if (typeof input !== 'string') {
    issues.push({ path, code: 'HTML_NOT_STRING', message: 'body must be a string' });
    return { html: '', issues };
  }
  if (TRACKING_HINT.test(input) || /<script[\s>]/i.test(input) || /javascript:/i.test(input)) {
    issues.push({ path, code: 'UNSAFE_HTML', message: 'scripts, javascript: URLs and tracking snippets are not allowed' });
  }
  // remove script/style/iframe/object/embed entirely
  let html = input
    .replace(/<\s*(script|style|iframe|object|embed|link|meta|base|form|input|button|textarea|select)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|link|meta|base|form|input|button|textarea|select)[^>]*\/?\s*>/gi, '');
  // drop event-handler / style attributes
  html = html.replace(/\s([a-zA-Z_:][-a-zA-Z0-9_:]*)\s*=\s*(".*?"|'.*?'|[^\s>]+)/g, (m, name: string) => {
    if (FORBIDDEN_ATTR.test(name)) return '';
    if (String(name).toLowerCase() === 'href') {
      const v = m.split('=').slice(1).join('=').trim().replace(/^['"]|['"]$/g, '');
      if (!/^(https:\/\/|\/[a-z0-9/_-]*)/i.test(v)) {
        issues.push({ path, code: 'UNSAFE_HREF', message: 'links must be https:// or a site-relative path' });
        return '';
      }
    }
    return m;
  });
  // unwrap disallowed tags (keep inner text)
  html = html.replace(/<\/?([a-z0-9]+)(\s[^>]*)?>/gi, (full, tag: string) => {
    if (ALLOWED_TAGS.has(tag.toLowerCase())) return full;
    issues.push({ path, code: 'TAG_STRIPPED', message: `tag <${tag}> is not in the constrained template allow-list` });
    return '';
  });
  if (html.length > 20_000) {
    issues.push({ path, code: 'HTML_TOO_LONG', message: 'HTML must be at most 20000 characters' });
    html = html.slice(0, 20_000);
  }
  return { html: html.trim(), issues: issues.filter((i) => i.code !== 'TAG_STRIPPED' || issues.some((x) => x.code === 'UNSAFE_HTML')) };
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COUNTRY_RE = /^[A-Z]{2}$/;
const VERTICALS = new Set(['clinic', 'pharmacy', 'lab', 'dental', 'radiology', 'nurse', 'marketplace']);
const SEVERITIES = new Set(['info', 'warning', 'critical']);
const HTTPS_OR_PATH = /^(https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[\w./-]*)?|\/[a-z0-9][a-z0-9/_-]*)?$/i;

export interface CmsLocalePayload {
  title?: string;
  summary?: string;
  bodyHtml?: string;
  question?: string;
  answerHtml?: string;
  ctaLabel?: string;
  ctaHref?: string;
  seoTitle?: string;
  seoDescription?: string;
  canonicalPath?: string;
  noindex?: boolean;
  vertical?: string;
  countryCode?: string;
  category?: string;
  priority?: number;
  severity?: string;
  effectiveDate?: string;
}

export interface CmsDocumentPayload {
  locales: Partial<Record<CmsLocale, CmsLocalePayload>>;
}

/** Validate + normalize a document payload against the constrained template for its type. */
export function validateCmsPayload(type: CmsContentType, raw: unknown): { ok: boolean; issues: CmsIssue[]; payload: CmsDocumentPayload } {
  const issues: CmsIssue[] = [];
  const allowed = new Set(CMS_TEMPLATES[type]);
  const locales: CmsDocumentPayload['locales'] = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: 'payload', code: 'PAYLOAD_OBJECT', message: 'payload must be an object with locales.en / locales.ar' }], payload: { locales: {} } };
  }
  const locIn = (raw as { locales?: unknown }).locales;
  if (!locIn || typeof locIn !== 'object' || Array.isArray(locIn)) {
    return { ok: false, issues: [{ path: 'locales', code: 'LOCALES_REQUIRED', message: 'locales.en and/or locales.ar required' }], payload: { locales: {} } };
  }
  for (const locale of CMS_LOCALES) {
    const block = (locIn as Record<string, unknown>)[locale];
    if (block == null) continue;
    if (typeof block !== 'object' || Array.isArray(block)) {
      issues.push({ path: `locales.${locale}`, code: 'LOCALE_OBJECT', message: 'locale block must be an object' });
      continue;
    }
    const out: CmsLocalePayload = {};
    for (const [k, v] of Object.entries(block as Record<string, unknown>)) {
      if (!allowed.has(k)) {
        issues.push({ path: `locales.${locale}.${k}`, code: 'FIELD_NOT_IN_TEMPLATE', message: `field "${k}" is not allowed on template ${type}` });
        continue;
      }
      if (k === 'bodyHtml' || k === 'answerHtml') {
        const { html, issues: hi } = sanitizeConstrainedHtml(v, `locales.${locale}.${k}`);
        issues.push(...hi.filter((i) => i.code !== 'TAG_STRIPPED'));
        if (hi.some((i) => i.code === 'UNSAFE_HTML' || i.code === 'UNSAFE_HREF' || i.code === 'HTML_NOT_STRING')) continue;
        (out as Record<string, unknown>)[k] = html;
        continue;
      }
      if (k === 'noindex') {
        if (typeof v !== 'boolean') issues.push({ path: `locales.${locale}.noindex`, code: 'BOOL_REQUIRED', message: 'noindex must be boolean' });
        else out.noindex = v;
        continue;
      }
      if (k === 'priority') {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 100) issues.push({ path: `locales.${locale}.priority`, code: 'PRIORITY_RANGE', message: 'priority must be 0..100' });
        else out.priority = n;
        continue;
      }
      if (typeof v !== 'string') {
        issues.push({ path: `locales.${locale}.${k}`, code: 'STRING_REQUIRED', message: `${k} must be a string` });
        continue;
      }
      const s = v.trim();
      if (k === 'ctaHref' || k === 'canonicalPath') {
        if (s && !HTTPS_OR_PATH.test(s)) issues.push({ path: `locales.${locale}.${k}`, code: 'BAD_URL', message: `${k} must be https:// or a site-relative path` });
        else (out as Record<string, string>)[k] = s.slice(0, 500);
        continue;
      }
      if (k === 'countryCode') {
        const cc = s.toUpperCase();
        if (!COUNTRY_RE.test(cc)) issues.push({ path: `locales.${locale}.countryCode`, code: 'COUNTRY_CODE', message: 'countryCode must be ISO-3166 alpha-2' });
        else out.countryCode = cc;
        continue;
      }
      if (k === 'vertical') {
        if (!VERTICALS.has(s.toLowerCase())) issues.push({ path: `locales.${locale}.vertical`, code: 'VERTICAL', message: `vertical must be one of ${[...VERTICALS].join(', ')}` });
        else out.vertical = s.toLowerCase();
        continue;
      }
      if (k === 'severity') {
        if (!SEVERITIES.has(s.toLowerCase())) issues.push({ path: `locales.${locale}.severity`, code: 'SEVERITY', message: 'severity must be info|warning|critical' });
        else out.severity = s.toLowerCase();
        continue;
      }
      if (k === 'effectiveDate') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) issues.push({ path: `locales.${locale}.effectiveDate`, code: 'DATE', message: 'effectiveDate must be YYYY-MM-DD' });
        else out.effectiveDate = s;
        continue;
      }
      const max = k === 'seoDescription' || k === 'summary' ? 320 : k === 'question' || k === 'title' || k === 'seoTitle' ? 160 : 120;
      if (s.length > max) issues.push({ path: `locales.${locale}.${k}`, code: 'TOO_LONG', message: `${k} max ${max} characters` });
      else (out as Record<string, string>)[k] = s;
    }
    // required fields per type (at least title or question)
    if (type === 'FAQ') {
      if (!out.question) issues.push({ path: `locales.${locale}.question`, code: 'REQUIRED', message: 'question is required' });
      if (!out.answerHtml) issues.push({ path: `locales.${locale}.answerHtml`, code: 'REQUIRED', message: 'answerHtml is required' });
    } else if (type === 'SEO') {
      if (!out.seoTitle && !out.seoDescription) issues.push({ path: `locales.${locale}`, code: 'REQUIRED', message: 'seoTitle or seoDescription required' });
    } else if (!out.title) {
      issues.push({ path: `locales.${locale}.title`, code: 'REQUIRED', message: 'title is required' });
    }
    locales[locale] = out;
  }
  if (!locales.en && !locales.ar) issues.push({ path: 'locales', code: 'LOCALES_EMPTY', message: 'at least one of locales.en or locales.ar is required' });
  // blocking issues exclude TAG_STRIPPED-only noise (already filtered)
  const blocking = issues.filter((i) => i.code !== 'TAG_STRIPPED');
  return { ok: blocking.length === 0, issues: blocking, payload: { locales } };
}

export function assertSlug(slug: unknown): string {
  const s = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  if (!SLUG_RE.test(s) || s.length < 2 || s.length > 80) {
    throw Object.assign(new Error('slug must be 2..80 kebab-case characters'), { code: 'INVALID_SLUG' });
  }
  return s;
}

export function assertContentType(type: unknown): CmsContentType {
  const t = String(type ?? '').toUpperCase();
  if (!(CMS_CONTENT_TYPES as readonly string[]).includes(t)) {
    throw Object.assign(new Error(`type must be one of ${CMS_CONTENT_TYPES.join(', ')}`), { code: 'INVALID_TYPE' });
  }
  return t as CmsContentType;
}

export function assertSurface(surface: unknown, type: CmsContentType): CmsSurface {
  if (surface == null || surface === '') return defaultSurfaceFor(type);
  const s = String(surface).toLowerCase();
  if (!(CMS_SURFACES as readonly string[]).includes(s)) {
    throw Object.assign(new Error(`surface must be one of ${CMS_SURFACES.join(', ')}`), { code: 'INVALID_SURFACE' });
  }
  return s as CmsSurface;
}

/** Field-level comparison of two locale payloads (for history / review UI). */
export function comparePayloads(a: CmsDocumentPayload, b: CmsDocumentPayload): Array<{ path: string; before: unknown; after: unknown }> {
  const diffs: Array<{ path: string; before: unknown; after: unknown }> = [];
  for (const locale of CMS_LOCALES) {
    const left = (a.locales[locale] ?? {}) as Record<string, unknown>;
    const right = (b.locales[locale] ?? {}) as Record<string, unknown>;
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const k of keys) {
      if (JSON.stringify(left[k] ?? null) !== JSON.stringify(right[k] ?? null)) {
        diffs.push({ path: `locales.${locale}.${k}`, before: left[k] ?? null, after: right[k] ?? null });
      }
    }
  }
  return diffs;
}

export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`;
}

/** Hub catalogue: existing reused surfaces + this workflow (no second CMS). */
export const CMS_HUB_LINKS = [
  { id: 'seo', path: '/seo', kind: 'existing' as const },
  { id: 'kiorly-plans', path: '/kiorly-plans', kind: 'existing' as const },
  { id: 'landing-pages', path: '/growth/landing-pages', kind: 'existing' as const },
  { id: 'growth-seo', path: '/growth/seo', kind: 'existing' as const },
  { id: 'cms-publish', path: '/control-center/content', kind: 'workflow' as const },
] as const;
