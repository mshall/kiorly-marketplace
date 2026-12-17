/**
 * Shared helpers for the Help Center tooling (Workstream F). Plain ESM, no dependencies, so CI can run it before `npm ci` finishes
 * nothing here touches the network, a database or a secret.
 */
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const ARTICLES_DIR = join(ROOT, "Docs", "help", "articles");
export const FEATURE_MAP = join(ROOT, "Docs", "help", "feature-map.json");
export const APP_TSX = join(ROOT, "apps", "ops", "src", "App.tsx");
export const BUNDLE_TS = join(ROOT, "apps", "api", "src", "help", "content", "help-bundle.generated.ts");
export const MEDIA_TS = join(ROOT, "apps", "api", "src", "help", "content", "help-media.generated.ts");
export const MEDIA_DIR = join(ROOT, "Docs", "help", "media");

/** Languages the architecture knows. Not hard-coded to four: add a code here and a `<code>.md` per article, nothing else changes. */
export const LANGUAGES = {
  en: { dir: "ltr", review: "SOURCE_UNREVIEWED", source: true },
  ar: { dir: "rtl", review: "MACHINE_DRAFT" },
  fr: { dir: "ltr", review: "MACHINE_DRAFT" },
  es: { dir: "ltr", review: "MACHINE_DRAFT" },
};
export const SOURCE_LANGUAGE = "en";

export const KINDS = ["feature", "guide", "faq", "glossary", "troubleshooting", "release-notes"];
export const DOMAINS = ["ui", "financial", "legal", "clinical", "security"];
export const REVIEW_STATUSES = ["SOURCE_UNREVIEWED", "SOURCE_APPROVED", "MACHINE_DRAFT", "HUMAN_REVIEWED", "NATIVE_CRITICAL_APPROVED"];
export const AVAILABILITY = ["available", "flagged", "partial", "planned"];
export const WORKSPACES = ["global", "marketplace", "business", "any"];

/** The 19 sections every feature article carries, in this order. */
export const FEATURE_SECTIONS = [
  "purpose", "who", "permissions", "prerequisites", "where", "navigation", "screen", "fields", "steps", "result",
  "example", "states", "approvals", "errors", "troubleshooting", "undo", "security", "related", "glossary", "verified",
];
export const GUIDE_SECTIONS = ["purpose", "who", "permissions", "where", "steps", "security", "related", "verified"];
export const REFERENCE_SECTIONS = ["purpose"];
export const REQUIRED_SECTIONS = { feature: FEATURE_SECTIONS, guide: GUIDE_SECTIONS, faq: REFERENCE_SECTIONS, glossary: REFERENCE_SECTIONS, troubleshooting: REFERENCE_SECTIONS, "release-notes": REFERENCE_SECTIONS };

const SECTION_RE = /^##\s+(.*?)\s*\{#([a-z][a-z0-9-]*)\}\s*$/;

/** Parse one article markdown file: `# Title`, optional `> summary`, then `## Heading {#id}` sections. Pure. */
export function parseArticleMarkdown(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let title = ""; let summary = ""; const sections = []; let cur = null; const errors = [];
  for (const line of lines) {
    const h = SECTION_RE.exec(line);
    if (h) { cur = { id: h[2], heading: h[1], body: [] }; sections.push(cur); continue; }
    if (/^##\s/.test(line)) { errors.push(`section heading without {#id}: ${line}`); continue; }
    if (!cur) {
      if (!title && /^#\s+/.test(line)) title = line.replace(/^#\s+/, "").trim();
      else if (/^>\s?/.test(line)) summary += (summary ? " " : "") + line.replace(/^>\s?/, "").trim();
      continue;
    }
    cur.body.push(line);
  }
  return { title, summary, sections: sections.map((s) => ({ id: s.id, heading: s.heading, body: s.body.join("\n").trim() })), errors };
}

export function listArticleDirs() {
  if (!existsSync(ARTICLES_DIR)) return [];
  return readdirSync(ARTICLES_DIR).filter((d) => statSync(join(ARTICLES_DIR, d)).isDirectory()).sort();
}

export function readJson(p) { return JSON.parse(readFileSync(p, "utf8")); }

const ID_RE = /^[a-z][a-z0-9-]{2,60}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VER_RE = /^\d+\.\d+\.\d+$/;

/** Validate one article (meta + parsed languages). Returns an array of error strings. Pure. */
export function validateArticle(dirName, meta, parsedByLang, capabilityKeys = null) {
  const e = []; const at = (m) => e.push(`${dirName}: ${m}`);
  if (meta.articleId !== dirName) at(`articleId "${meta.articleId}" must equal the directory name`);
  if (!ID_RE.test(String(meta.articleId))) at("articleId must be kebab-case");
  if (!meta.featureId || !/^[A-Z][A-Z0-9.-]+$/.test(meta.featureId)) at("featureId must look like CC.PROVIDER-REGISTRY");
  if (!KINDS.includes(meta.kind)) at(`kind must be one of ${KINDS.join(", ")}`);
  if (!WORKSPACES.includes(meta.workspace)) at(`workspace must be one of ${WORKSPACES.join(", ")}`);
  if (!Array.isArray(meta.requires?.capabilities) || meta.requires.capabilities.length === 0) at("requires.capabilities must list at least one capability (authorization is capability-based, never role-name-based)");
  else if (capabilityKeys) for (const c of meta.requires.capabilities) if (!capabilityKeys.includes(c)) at(`unknown capability "${c}"`);
  for (const k of ["products", "verticals", "markets"]) if (meta.requires?.[k] !== undefined && !Array.isArray(meta.requires[k])) at(`requires.${k} must be an array`);
  if (!Array.isArray(meta.supportedRoles)) at("supportedRoles must be an array (informational only; authorization uses capabilities)");
  if (!AVAILABILITY.includes(meta.availability?.status)) at(`availability.status must be one of ${AVAILABILITY.join(", ")}`);
  if (meta.availability?.status === "flagged" && !meta.availability.envFlag) at("availability.envFlag is required when status is flagged");
  if (!VER_RE.test(String(meta.version))) at("version must be x.y.z");
  if (!DATE_RE.test(String(meta.lastVerified))) at("lastVerified must be YYYY-MM-DD");
  if (!meta.lastVerifiedAppVersion) at("lastVerifiedAppVersion is required");
  if (meta.route !== null && !(typeof meta.route === "string" && meta.route.startsWith("/"))) at("route must be a path starting with / or null");
  if (!(meta.testScenarioId === null || /^HELP-[A-Z0-9-]+$/.test(String(meta.testScenarioId)))) at("testScenarioId must be HELP-... or null");
  if (!DOMAINS.includes(meta.domain)) at(`domain must be one of ${DOMAINS.join(", ")}`);
  if (typeof meta.humanReviewRequired !== "boolean") at("humanReviewRequired must be a boolean");
  if (meta.domain !== "ui" && meta.humanReviewRequired !== true) at(`domain ${meta.domain} must set humanReviewRequired=true`);
  if (!["draft", "in_review", "approved", "published", "archived"].includes(meta.status)) at("status must be draft|in_review|approved|published|archived");
  if (!Array.isArray(meta.languages) || !meta.languages.includes(SOURCE_LANGUAGE)) at(`languages must include ${SOURCE_LANGUAGE}`);
  const have = Object.keys(parsedByLang).sort();
  if (JSON.stringify(have) !== JSON.stringify([...(meta.languages ?? [])].sort())) at(`languages ${JSON.stringify(meta.languages)} do not match the files ${JSON.stringify(have)}`);
  const req = REQUIRED_SECTIONS[meta.kind] ?? [];
  const src = parsedByLang[SOURCE_LANGUAGE];
  for (const [lang, p] of Object.entries(parsedByLang)) {
    if (!(lang in LANGUAGES)) at(`language ${lang} is not registered in tools/help/lib.mjs LANGUAGES`);
    for (const m of p.errors) at(`${lang}: ${m}`);
    if (!p.title) at(`${lang}: missing # title`);
    if (!p.summary) at(`${lang}: missing > summary`);
    const ids = p.sections.map((s) => s.id);
    for (const id of req) if (!ids.includes(id)) at(`${lang}: missing section {#${id}}`);
    if (new Set(ids).size !== ids.length) at(`${lang}: duplicate section ids`);
    for (const s of p.sections) if (!s.body) at(`${lang}: section {#${s.id}} is empty`);
    if (src && lang !== SOURCE_LANGUAGE && JSON.stringify(ids) !== JSON.stringify(src.sections.map((s) => s.id))) at(`${lang}: section ids/order differ from en`);
    // Secrets and personal data never belong in help content.
    const all = `${p.title}\n${p.summary}\n${p.sections.map((s) => s.body).join("\n")}`;
    if (/(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/.test(all)) at(`${lang}: looks like an API key`);
    if (/\b[\w.+-]+@(?!example\.(?:com|org)|synthetic\.invalid)[\w-]+\.[a-z]{2,}\b/i.test(all)) at(`${lang}: contains an e-mail address that is not a synthetic placeholder`);
    if (/\+?\d[\d ()-]{9,}\d/.test(all.replace(/\d{4}-\d{2}-\d{2}/g, "")) && /\+20\d{9,}/.test(all)) at(`${lang}: contains a phone number`);
  }
  for (const [lang, rs] of Object.entries(meta.reviewStatus ?? {})) if (!REVIEW_STATUSES.includes(rs) || !(lang in parsedByLang)) at(`reviewStatus.${lang} invalid`);
  for (const lang of Object.keys(parsedByLang)) if (!meta.reviewStatus?.[lang]) at(`reviewStatus.${lang} missing`);
  for (const lang of Object.keys(parsedByLang)) if (lang !== SOURCE_LANGUAGE && meta.reviewStatus?.[lang] !== "MACHINE_DRAFT" && meta.reviewStatus?.[lang] !== "HUMAN_REVIEWED" && meta.reviewStatus?.[lang] !== "NATIVE_CRITICAL_APPROVED") at(`reviewStatus.${lang} must be MACHINE_DRAFT until a person reviews it`);
  return e;
}

/** Extract absolute route patterns from apps/ops/src/App.tsx (nested <Route> children are joined with their parent path). */
export function extractOpsRoutes(source = readFileSync(APP_TSX, "utf8")) {
  const src = source.replace(/element=\{[^}]*\}/g, "element");
  const routes = new Set(); const stack = [];
  const re = /<Route\b([^>]*?)(\/?)>|<\/Route>/g; let m;
  while ((m = re.exec(src))) {
    if (m[0] === "</Route>") { stack.pop(); continue; }
    const attrs = m[1] ?? ""; const self = m[2] === "/";
    const p = /\bpath="([^"]*)"/.exec(attrs)?.[1];
    const parent = stack.filter(Boolean).join("/");
    const seg = p === undefined ? undefined : p.replace(/^\/+/, "");
    const full = seg === undefined ? parent : [parent, seg].filter(Boolean).join("/");
    if (full && !full.startsWith("auth/") && full !== "*") routes.add("/" + full);
    if (!self) stack.push(seg ?? "");
  }
  return [...routes].sort();
}
