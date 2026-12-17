// Workstream E translation quality gates for the ops app catalogues (apps/ops/src/i18n).
// Pure functions + a loader; run.mjs is the CLI and gates.test.mjs the tests. Node >= 22 (imports the app's .ts helpers directly).
// Evidence label: FIXTURE_TESTED. fr and es stay MACHINE_DRAFT; Tier T3 keys are held back at runtime (critical.ts) and this tool never asks for them to be translated.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const I18N_DIR = path.resolve(here, "../../apps/ops/src/i18n");
export const SRC_DIR = path.resolve(here, "../../apps/ops/src");
const { isCriticalKey } = await import(path.join(I18N_DIR, "critical.ts"));
const { placeholdersOf } = await import(path.join(I18N_DIR, "contract.ts"));
export const GLOSSARY = JSON.parse(readFileSync(path.join(here, "glossary.json"), "utf8"));
export const LANGS = ["ar", "fr", "es"];

/** Dotted leaf paths, array indexes included (same shape the app uses for critical keys). */
export function leaves(o, p = "") {
  if (typeof o === "string") return [[p, o]];
  if (Array.isArray(o)) return o.flatMap((x, i) => leaves(x, p ? `${p}.${i}` : `${i}`));
  if (o && typeof o === "object") return Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k));
  return [];
}
const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));

/** { en: Map, ar: Map, fr: Map, es: Map } of key -> value per catalogue file ("core.json" or "<ns>.json"). */
export function loadCatalogues(dir = I18N_DIR) {
  const files = ["core.json", ...readdirSync(dir).filter((f) => f.endsWith(".json") && !["locales"].includes(f)).sort()];
  const out = {};
  for (const name of files) {
    const rec = { en: null, ar: null, fr: null, es: null };
    if (name === "core.json") { rec.en = readJson(path.join(dir, "locales/en.json")); rec.ar = readJson(path.join(dir, "locales/ar.json")); }
    else { const d = readJson(path.join(dir, name)); rec.en = d.en ?? d; rec.ar = d.ar ?? null; }
    for (const l of ["fr", "es"]) { const f = path.join(dir, l, name); rec[l] = existsSync(f) ? readJson(f) : null; }
    out[name] = Object.fromEntries(Object.entries(rec).map(([l, t]) => [l, t ? new Map(leaves(t)) : null]));
  }
  return out;
}

const finding = (gate, severity, lang, file, key, detail) => ({ id: `${gate}|${lang}|${file}|${key}`, gate, severity, lang, file, key, detail });
const words = (s) => s.trim().split(/\s+/).filter(Boolean);
const norm = (s) => s.toLowerCase().replace(/[.!?:;…]+$/g, "").replace(/\s+/g, " ").trim();
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const EN_STOP = new Set(["the", "and", "to", "of", "for", "is", "are", "with", "your", "you", "this", "that", "from", "will", "be", "not", "an", "or", "in", "on", "by", "has", "have", "can", "at"]);
const DO_NOT_TRANSLATE = new Set(Object.values(GLOSSARY.doNotTranslate ?? {}).flat().map((x) => (typeof x === "string" ? x : x.term ?? "").toLowerCase()));
const BRAND_TITLES = new Set(["Kiorly Control Center", "Kiorly Control Center (Marketplace)"]);
const HELD = (lang, key) => (lang === "fr" || lang === "es") && isCriticalKey(key).critical;

export function gateStructure(cat) { // missing keys, extras, blanks, key-name leakage
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of LANGS) {
    const tr = rec[lang]; if (!tr) { if (lang !== "ar" || file === "core.json") f.push(finding("missing-file", "error", lang, file, "*", "no catalogue file")); continue; }
    for (const [k, v] of rec.en) {
      if (!tr.has(k)) { if (!PLURAL_SUFFIX.test(k)) f.push(finding("missing-key", "error", lang, file, k, "key absent")); continue; }
      if (tr.get(k).trim() === "" && v.trim() !== "") f.push(finding("blank-value", "error", lang, file, k, "empty translation"));
      if (tr.get(k) === k) f.push(finding("key-as-value", "error", lang, file, k, "value equals its key"));
    }
    for (const k of tr.keys()) if (!rec.en.has(k) && !PLURAL_SUFFIX.test(k)) f.push(finding("extra-key", "warn", lang, file, k, "key not in English source"));
  }
  return f;
}

export function gateUntranslated(cat) { // English left in ar/fr/es
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of LANGS) {
    const tr = rec[lang]; if (!tr) continue;
    for (const [k, v] of tr) {
      if (HELD(lang, k)) continue;
      const en = rec.en.get(k); if (en === undefined) continue;
      const plain = v.replace(/\{\{[^}]*\}\}|<[^>]+>/g, " ");
      const w = words(plain).filter((x) => /[A-Za-z]{2,}/.test(x));
      if (w.length < 3) continue;
      if (/^[\w.\-/{}: ]+$/.test(v) && !/\s/.test(v)) continue;
      if (DO_NOT_TRANSLATE.has(v.toLowerCase())) continue;
      if (BRAND_TITLES.has(v)) continue; // the product name stays as written
      if (v === en && /[a-z]{3}/.test(v)) { f.push(finding("untranslated-identical", "error", lang, file, k, `identical to English: ${v.slice(0, 80)}`)); continue; }
      const stop = words(plain.toLowerCase()).filter((x) => EN_STOP.has(x.replace(/[^a-z]/g, ""))).length;
      if (lang === "ar" && /^[^؀-ۿ]+$/.test(plain) && w.length >= 3) f.push(finding("untranslated-latin-only", "warn", lang, file, k, `no Arabic script: ${v.slice(0, 80)}`));
      else if (lang !== "ar" && stop >= 2 && stop / words(plain).length >= 0.3) f.push(finding("untranslated-english-sentence", "warn", lang, file, k, `English function words: ${v.slice(0, 80)}`));
    }
  }
  return f;
}

export function gatePlaceholders(cat) { // {{x}} must match the source exactly; also ICU {x}
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of LANGS) {
    const tr = rec[lang]; if (!tr) continue;
    for (const [k, en] of rec.en) { const v = tr.get(k); if (v === undefined) continue; const a = placeholdersOf(en).join(), b = placeholdersOf(v).join(); if (lang === "ar" && /_(zero|one|two)$/.test(k) && b === "") continue; /* Arabic singular, dual and zero forms may spell the number out ("يوم واحد") */ if (a !== b) f.push(finding("placeholder-mismatch", "error", lang, file, k, `source [${a}] vs [${b}]`)); }
  }
  return f;
}

export function gatePlurals(cat) {
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of ["en", ...LANGS]) {
    const m = rec[lang]; if (!m) continue;
    const keys = new Set(m.keys());
    for (const k of keys) {
      const mm = k.match(/^(.*)_(zero|one|two|few|many)$/); if (!mm) continue;
      if (!keys.has(`${mm[1]}_other`)) f.push(finding("plural-no-other", "error", lang, file, k, "plural group without _other"));
      if ((lang === "fr" || lang === "es") && mm[2] === "one" && keys.has(`${mm[1]}_other`) && !keys.has(`${mm[1]}_many`)) f.push(finding("plural-no-many", "warn", lang, file, mm[1], "fr/es need _many for millions"));
    }
    if (lang === "ar") for (const k of keys) { const mm = k.match(/^(.*)_one$/); if (mm && keys.has(`${mm[1]}_other`) && !(keys.has(`${mm[1]}_two`) && keys.has(`${mm[1]}_few`))) f.push(finding("plural-ar-incomplete", "warn", lang, file, mm[1], "Arabic has six plural forms; missing _two/_few falls back to _other")); }
    // a count placeholder with a fixed noun and no plural group
  }
  return f;
}

// Only real markup counts: <b>, <br/>, <0>..<9> (react-i18next Trans) and a few inline tags. `<clinic>` in a sentence is a readable placeholder, not markup.
const TAG = /<\/?(?:b|i|u|em|strong|br|a|p|span|code|link|mark|small|sup|sub|[0-9]+)(?:\s[^>]*)?\/?>/g;
const tagSeq = (s) => (s.match(TAG) ?? []).map((t) => t.replace(/\s+/g, ""));
export function markupBalanced(s) { const st = []; for (const t of s.match(TAG) ?? []) { if (t.endsWith("/>")) continue; const n = t.replace(/[<>/\s]/g, ""); if (t.startsWith("</")) { if (st.pop() !== n) return false; } else st.push(n); } return st.length === 0; }
export function gateMarkup(cat) {
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of LANGS) {
    const tr = rec[lang]; if (!tr) continue;
    for (const [k, v] of tr) {
      const en = rec.en.get(k); if (en === undefined) continue;
      if (tagSeq(en).join() !== tagSeq(v).join()) f.push(finding("markup-mismatch", "error", lang, file, k, `tags ${tagSeq(en).join("")} vs ${tagSeq(v).join("")}`));
      else if (!markupBalanced(v)) f.push(finding("markup-unbalanced", "error", lang, file, k, v.slice(0, 80)));
      if ((v.match(/\{\{/g) ?? []).length !== (v.match(/\}\}/g) ?? []).length) f.push(finding("markup-braces", "error", lang, file, k, v.slice(0, 80)));
      if (/&(nbsp|amp|lt|gt);/.test(v) && !/&(nbsp|amp|lt|gt);/.test(en)) f.push(finding("markup-entity", "warn", lang, file, k, "HTML entity not in source"));
    }
  }
  return f;
}

export function gateBranding(cat) { // legacy Kiorex in any user-facing value, in any language
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of ["en", ...LANGS]) {
    const m = rec[lang]; if (!m) continue;
    for (const [k, v] of m) if (/kiorex|كيوركس|كيورِكس|Kyorex/i.test(v)) f.push(finding("legacy-branding", "error", lang, file, k, v.slice(0, 80)));
  }
  return f;
}

/** Nav labels (core nav.*) quoted in other strings must use the translated label of the same language. Also two different labels must not translate identically. */
export function gateNavTerms(cat) {
  const f = [];
  const core = cat["core.json"]; if (!core) return f;
  const nav = [...core.en].filter(([k]) => /^nav\.[A-Za-z0-9]+$/.test(k) && words(core.en.get(k)).length >= 1 && core.en.get(k).length >= 5);
  for (const lang of LANGS) {
    const tr = core[lang]; if (!tr) continue;
    const seen = new Map();
    for (const [k, en] of nav) { const v = tr.get(k); if (!v || HELD(lang, k)) continue; const key = norm(v); if (seen.has(key) && core.en.get(seen.get(key)) !== en && norm(en) !== norm(core.en.get(seen.get(key)))) f.push(finding("nav-label-collision", "warn", lang, "core.json", k, `same as ${seen.get(key)}: ${v}`)); else seen.set(key, k); }
    for (const [file, rec] of Object.entries(cat)) {
      const t = rec[lang]; if (!t) continue;
      for (const [k, en] of rec.en) {
        if (k.startsWith("nav.") || HELD(lang, k)) continue;
        const v = t.get(k); if (!v || v === en) continue;
        for (const [nk, label] of nav) {
          if (label.length < 8 || !new RegExp(`(?:^|[^A-Za-z])${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^A-Za-z]|$)`).test(en)) continue;
          const trLabel = tr.get(nk); if (!trLabel || trLabel === label) continue;
          if (!norm(v).includes(norm(trLabel))) f.push(finding("nav-term-drift", "warn", lang, file, k, `"${label}" should read "${trLabel}" (nav.${nk.split(".")[1]})`));
        }
      }
    }
  }
  return f;
}

const wordRe = (w) => new RegExp(`(?<![\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "iu");
export function gateGlossary(cat) {
  const f = [];
  const bySource = new Map();
  for (const t of GLOSSARY.terms) for (const s of t.enSource ?? []) bySource.set(norm(s), t);
  for (const [file, rec] of Object.entries(cat)) for (const lang of LANGS) {
    const tr = rec[lang]; if (!tr) continue;
    for (const [k, en] of rec.en) {
      const v = tr.get(k); if (!v || HELD(lang, k)) continue;
      const t = bySource.get(norm(en));
      const hinted = GLOSSARY.terms.filter((x) => (x.keyHints ?? []).some((h) => new RegExp(h).test(k.toLowerCase())));
      if (t && !norm(v).includes(norm(t[lang]))) f.push(finding("glossary-term", t.origin === "FOUNDER_SEED" ? "error" : "warn", lang, file, k, `"${en}" must carry ${t.id}="${t[lang]}", got "${v.slice(0, 60)}"`));
      for (const term of new Set([t, ...hinted].filter(Boolean))) for (const bad of term.neverUse?.[lang] ?? []) if (wordRe(bad).test(v)) f.push(finding("glossary-never-use", "error", lang, file, k, `forbidden "${bad}" for ${term.id}: ${v.slice(0, 60)}`));
    }
  }
  return f;
}

export function gateOverflow(cat, { ratio = 1.9, minLen = 28 } = {}) { // static proxy; the browser spec measures real overflow with a pseudo-expanded locale
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of ["fr", "es"]) {
    const tr = rec[lang]; if (!tr) continue;
    for (const [k, v] of tr) { const en = rec.en.get(k); if (!en || HELD(lang, k) || /^(title|label|cta|button|action|heading|name|short|tab|nav)/i.test(k.split(".").pop() ?? "") === false) continue; if (v.length >= minLen && v.length / Math.max(en.length, 1) > ratio) f.push(finding("expansion-risk", "warn", lang, file, k, `${en.length}->${v.length} chars`)); }
  }
  return f;
}

export function gateRtl(cat) { // Arabic values: balanced bidi controls, no stray LTR mark runs, no Western-digit-only mixed with Arabic digits in one string
  const f = [];
  for (const [file, rec] of Object.entries(cat)) { const tr = rec.ar; if (!tr) continue;
    for (const [k, v] of tr) {
      const open = (v.match(/[⁦⁧⁨‪‫‭‮]/g) ?? []).length, close = (v.match(/[⁩‬]/g) ?? []).length;
      if (open !== close) f.push(finding("rtl-bidi-unbalanced", "error", "ar", file, k, "unbalanced bidi control characters"));
      if (/[؀-ۿ]/.test(v) && /[٠-٩]/.test(v) && /[0-9]/.test(v)) f.push(finding("rtl-mixed-digits", "warn", "ar", file, k, "Arabic-Indic and Western digits in one string"));
      if (/[؀-ۿ]/.test(v) && /[‭‮]/.test(v)) f.push(finding("rtl-override", "error", "ar", file, k, "bidi override forces direction"));
    } }
  return f;
}

const urlsOf = (s) => (s.match(/https?:\/\/[^\s)"'<>]+|(?<![\w/])\/[a-z][a-z0-9-]*(?:\/[a-z0-9:_-]+)*/g) ?? []).filter((u) => u.length > 2).sort();
export function gateLinks(cat, knownRoutes = null) {
  const f = [];
  for (const [file, rec] of Object.entries(cat)) for (const lang of LANGS) {
    const tr = rec[lang]; if (!tr) continue;
    for (const [k, en] of rec.en) {
      const v = tr.get(k); if (!v) continue;
      const a = urlsOf(en).filter((u) => u.startsWith("http") || (knownRoutes && knownRoutes.has(u))), b = urlsOf(v).filter((u) => u.startsWith("http") || (knownRoutes && knownRoutes.has(u)));
      if (a.join() !== b.join()) f.push(finding("link-mismatch", "error", lang, file, k, `source [${a.join(" ")}] vs [${b.join(" ")}]`));
      if (/\]\(\s*\)|href=["']\s*["']|\(https?:\/\/\)/.test(v)) f.push(finding("link-broken", "error", lang, file, k, v.slice(0, 80)));
    }
  }
  return f;
}

export function appRoutes() {
  const src = readFileSync(path.join(SRC_DIR, "App.tsx"), "utf8");
  const s = new Set(); for (const m of src.matchAll(/<Route path="([^"*]+)"/g)) s.add("/" + m[1].replace(/^\//, "")); return s;
}

export const ALL_GATES = [gateStructure, gateUntranslated, gatePlaceholders, gatePlurals, gateMarkup, gateBranding, gateNavTerms, gateGlossary, gateOverflow, gateRtl];
export function runAll(cat = loadCatalogues()) {
  const routes = appRoutes();
  return [...ALL_GATES.flatMap((g) => g(cat)), ...gateLinks(cat, routes), ...gateUsedKeys(cat)];
}

/** Physical (non-logical) direction utilities that break RTL. Source gate, counts per file. */
export function physicalDirectionUses(root = SRC_DIR) {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!["__tests__", "test", "node_modules"].includes(e.name)) walk(p); } else if (/\.tsx$/.test(e.name)) {
    const src = readFileSync(p, "utf8");
    const re = /(?<![\w-])(?:[a-z0-9:\[\]&>~+*=-]+:)?(?:(?:ml|mr|pl|pr)-(?:\d|\[|auto|px)[\w./\[\]%-]*|text-left|text-right|float-left|float-right|border-l(?![\w-])|border-r(?![\w-])|rounded-(?:l|r|tl|tr|bl|br)(?:-[\w]+)?|(?:left|right)-(?:\d|\[)[\w./\[\]%-]*)(?![\w-])/g;
    const hits = [...src.matchAll(re)].map((m) => m[0]); if (hits.length) out.push({ file: path.relative(root, p), n: hits.length, sample: [...new Set(hits)].slice(0, 6) });
  } } };
  walk(root); return out;
}

/** Static t("a.b") calls in the app source must exist in the English catalogue (a miss renders the raw key to the user). */
export function gateUsedKeys(cat, root = SRC_DIR) {
  const have = new Set(); for (const rec of Object.values(cat)) for (const k of rec.en.keys()) { have.add(k); have.add(k.replace(PLURAL_SUFFIX, "")); }
  const f = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!["__tests__", "test", "node_modules"].includes(e.name)) walk(p); } else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) {
    const src = readFileSync(p, "utf8");
    for (const m of src.matchAll(/(?<![\w.])t\(\s*["'`]([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)["'`]/g)) if (!have.has(m[1]) && !have.has(`${m[1]}.0`) && !m[1].includes("${")) f.push(finding("used-key-missing", "error", "en", path.relative(root, p), m[1], "t() key not in the English catalogue"));
  } } };
  walk(root); return f;
}
