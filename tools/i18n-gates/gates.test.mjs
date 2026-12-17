// node --test tools/i18n-gates/gates.test.mjs  (also run by `npm run i18n:gates`)
import test from "node:test";
import assert from "node:assert/strict";
import { gateStructure, gateUntranslated, gatePlaceholders, gatePlurals, gateMarkup, gateBranding, gateNavTerms, gateGlossary, gateOverflow, gateRtl, gateLinks, runAll, markupBalanced, physicalDirectionUses } from "./gates.mjs";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const M = (o) => new Map(Object.entries(o));
const cat = (en, tr = {}) => ({ "x.json": { en: M(en), ar: M(tr.ar ?? en), fr: M(tr.fr ?? en), es: M(tr.es ?? en) } });
const ids = (f) => f.map((x) => `${x.gate}:${x.lang}:${x.key}`);

test("missing, blank and key-as-value are errors", () => {
  const f = gateStructure(cat({ "a.b": "Hello", "a.c": "World" }, { fr: { "a.b": "", "a.c": "a.c" }, es: { "a.b": "Hola" } }));
  assert.ok(ids(f).includes("blank-value:fr:a.b")); assert.ok(ids(f).includes("key-as-value:fr:a.c")); assert.ok(ids(f).includes("missing-key:es:a.c"));
});
test("untranslated English is caught in ar, fr and es; product names and held T3 keys are not", () => {
  const en = { "page.hint": "Open the queue to review every pending request", "pay.hint": "Open the queue to review every pending request", "page.brand": "Kiorly Control Center" };
  const f = gateUntranslated(cat(en, { fr: { ...en }, ar: { "page.hint": en["page.hint"], "pay.hint": "x y z", "page.brand": en["page.brand"] }, es: { "page.hint": "Abra la cola", "pay.hint": en["pay.hint"], "page.brand": en["page.brand"] } }));
  const i = ids(f);
  assert.ok(i.includes("untranslated-identical:fr:page.hint")); assert.ok(i.includes("untranslated-identical:ar:page.hint"));
  assert.ok(!i.some((x) => x.includes("page.brand")), "brand title stays");
  assert.ok(!i.includes("untranslated-identical:fr:pay.hint"), "T3 key pay.* is held, not required");
});
test("English function words inside a Spanish value are flagged, Spanish 'no hay' is not", () => {
  const f = gateUntranslated(cat({ "p.a": "Not yet any messages", "p.b": "No messages yet" }, { es: { "p.a": "Open the queue and review your items", "p.b": "Aún no hay mensajes" } }));
  assert.ok(ids(f).includes("untranslated-english-sentence:es:p.a")); assert.ok(!ids(f).includes("untranslated-english-sentence:es:p.b"));
});
test("placeholder drift is an error; Arabic singular forms may spell the number", () => {
  const en = { "k.n_one": "{{count}} day", "k.n_other": "{{count}} days", "k.x": "Hi {{name}}" };
  const f = gatePlaceholders(cat(en, { ar: { "k.n_one": "يوم واحد", "k.n_other": "{{count}} أيام", "k.x": "مرحبا {{nam}}" } }));
  assert.deepEqual(ids(f), ["placeholder-mismatch:ar:k.x"]);
});
test("plural groups need _other; fr/es need _many; Arabic completeness is a warning", () => {
  const f = gatePlurals({ "x.json": { en: M({ "d_one": "a", "d_other": "b" }), ar: M({ "d_one": "a", "d_other": "b", "e_one": "x" }), fr: M({ "d_one": "a", "d_other": "b" }), es: M({}) } });
  const i = ids(f);
  assert.ok(i.includes("plural-no-other:ar:e_one")); assert.ok(i.includes("plural-no-many:fr:d")); assert.ok(i.includes("plural-ar-incomplete:ar:d"));
});
test("markup: tag set must match, <clinic> placeholder text is ignored", () => {
  assert.equal(markupBalanced("a <b>x</b> <br/>"), true); assert.equal(markupBalanced("a <b>x"), false);
  const f = gateMarkup(cat({ "m.a": "Click <b>here</b>", "m.b": 'Say "sponsored by <clinic>"' }, { fr: { "m.a": "Cliquez ici", "m.b": "Dites <cabinet>" } }));
  assert.deepEqual(ids(f).filter((x) => x.includes(":fr:")), ["markup-mismatch:fr:m.a"]);
});
test("legacy Kiorex branding is an error in every language, including Arabic script", () => {
  const f = gateBranding(cat({ "b.a": "Welcome to Kiorex" }, { ar: { "b.a": "مرحبا في كيوركس" }, fr: { "b.a": "OK" }, es: { "b.a": "OK" } }));
  assert.deepEqual(ids(f).sort(), ["legacy-branding:ar:b.a", "legacy-branding:en:b.a"]);
});
test("nav terms: a quoted nav label must use the translated nav label", () => {
  const c = { "core.json": { en: M({ "nav.fees": "Fee statements", "x.hint": "Open Fee statements to download" }), ar: M({ "nav.fees": "كشوف الرسوم", "x.hint": "افتح كشوف الرسوم" }), fr: M({ "nav.fees": "Relevés de frais", "x.hint": "Ouvrez Factures de frais" }), es: M({ "nav.fees": "Extractos de tarifas", "x.hint": "Abra Extractos de tarifas" }) } };
  assert.deepEqual(ids(gateNavTerms(c)), ["nav-term-drift:fr:x.hint"]);
});
test("glossary: forbidden form for discharge (sign-out confusion) is an error", () => {
  const f = gateGlossary(cat({ "ui.leave": "Discharge" }, { fr: { "ui.leave": "Déconnexion" }, es: { "ui.leave": "Alta médica" }, ar: { "ui.leave": "خروج المريض" } }));
  assert.ok(ids(f).includes("glossary-never-use:fr:ui.leave"));
  assert.ok(!ids(f).some((x) => x.includes(":es:")));
});
test("expansion risk flags a fr title that is far longer than the source", () => {
  const f = gateOverflow(cat({ "a.title": "Reports ready to review soon" }, { fr: { "a.title": "Rapports prêts à être examinés prochainement par toute l’équipe de gestion" } }));
  assert.deepEqual(ids(f), ["expansion-risk:fr:a.title"]);
});
test("rtl: unbalanced bidi controls and overrides are errors", () => {
  const f = gateRtl(cat({ "r.a": "x", "r.b": "y" }, { ar: { "r.a": "⁧نص", "r.b": "‮نص‬" } }));
  assert.deepEqual(ids(f).sort(), ["rtl-bidi-unbalanced:ar:r.a", "rtl-override:ar:r.b"]);
});
test("links: URLs and known routes must be identical to the source", () => {
  const f = gateLinks(cat({ "l.a": "See https://kiorly.com/help and /flags", "l.b": "Go to /fees" }, { fr: { "l.a": "Voir https://kiorly.com/aide et /flags", "l.b": "Allez à /fees" } }), new Set(["/flags", "/fees"]));
  assert.deepEqual(ids(f).filter((x) => x.includes(":fr:")), ["link-mismatch:fr:l.a"]);
});
test("no physical left/right utilities in the ops source (RTL): only the symmetric dialog centring remains", () => {
  const uses = physicalDirectionUses().filter((p) => !(p.file === "components/ui/dialog.tsx" && p.sample.join() === "left-[50%]"));
  assert.deepEqual(uses, [], "use ms-/me-/ps-/pe-/text-start/text-end/inset-s-/inset-e- so Arabic mirrors correctly");
});

test("the real ops catalogues have no error findings beyond the baseline", () => {
  const base = new Set(existsSync(path.join(here, "baseline.json")) ? JSON.parse(readFileSync(path.join(here, "baseline.json"), "utf8")).ids : []);
  const bad = runAll().filter((f) => f.severity === "error" && !base.has(f.id));
  assert.deepEqual(bad.map((f) => `${f.gate} ${f.lang} ${f.file} ${f.key} ${f.detail}`), []);
});
