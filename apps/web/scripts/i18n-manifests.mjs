// Writes the sidecar `<file>.manifest.json` of every French and Spanish catalogue of the patient web (programme KIORLY_I18N_FR_ES), read by the workspace
// aggregator (platform/i18n/live.ts). Every file is MACHINE_DRAFT; the T3 keys inside it are listed in held-keys.fr-es.json as NEEDS_NATIVE_REVIEW and are
// never served. Run after a catalogue change: `node scripts/i18n-manifests.mjs` (add --check to fail when a manifest is stale, used by the unit test).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contentFingerprint, flattenCatalogue, validateBundleManifest } from "@kiorly/contracts/i18n";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NS = ["apply", "care", "careHub", "continuity", "corporate", "diagnostics", "feedback", "identity", "loyalty", "lp", "medicalTravel", "ob", "passport", "pro", "referral", "reliability", "revenueAssurance", "rxChoice", "rxWallet", "searchDepth", "sponsored", "lang", "siteDomains", "myWebsite"];
const targets = [
  ...NS.map((n) => ({ namespace: n, dir: "src/i18n", name: (l) => `${n}.${l}.json` })),
  { namespace: "main", dir: "src/i18n/locales", name: (l) => `${l}.json` },
  { namespace: "public", dir: "src/public/locales", name: (l) => `${l}.json` },
];
const check = process.argv.includes("--check");
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
let stale = 0, written = 0;
for (const t of targets) {
  const src = path.join(web, t.dir, t.name("en"));
  if (!existsSync(src)) continue;
  const sourceFingerprint = contentFingerprint(flattenCatalogue(read(src)));
  for (const lang of ["fr", "es"]) {
    const file = path.join(web, t.dir, t.name(lang));
    if (!existsSync(file)) continue;
    const flat = flattenCatalogue(read(file));
    const manifest = {
      schema: "kiorly.i18n.bundle/1", surface: "marketplace-web", namespace: t.namespace, locale: lang, version: "0.1.0", sourceLocale: "en", sourceFingerprint,
      fingerprint: contentFingerprint(flat), keyCount: Object.keys(flat).length, review: "MACHINE_DRAFT", reviewedAt: "2026-12-17", clearedDomains: ["ui", "error", "marketing"], minClientContract: 1,
    };
    const v = validateBundleManifest(manifest);
    if (!v.ok) throw new Error(`${file}: ${v.problems.join("; ")}`);
    const out = `${file}.manifest.json`;
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    if (check) { if (!existsSync(out) || readFileSync(out, "utf8") !== text) { stale += 1; console.error(`stale manifest: ${path.relative(web, out)}`); } continue; }
    writeFileSync(out, text); written += 1;
  }
}
if (check) { if (stale) process.exit(1); console.log("manifests current"); } else console.log(`${written} manifests written`);
