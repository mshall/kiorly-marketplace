// Gate for the real-provider stack (W202, #514): before any browser starts, prove through the SAME single origin the web app uses (gateway.mjs) that the real provider lists the SYNTHETIC
// provider lst_doc (the nurse and physio listings stay behind their category gates) and serves a slot for lst_doc. seed.mjs already made the provider pull them from the stack's fake Clinic (admin provider sync); this only checks, and
// prints the /search request and response so a failure shows what the browser would have received. Only when UI_REAL_PROVIDER_DIR is set.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (!process.env.UI_REAL_PROVIDER_DIR) { console.log("[ui] UI_REAL_PROVIDER_DIR not set: fake provider peer, nothing to verify"); process.exit(0); }
const here = path.dirname(fileURLToPath(import.meta.url));
const s = JSON.parse(readFileSync(path.join(here, ".state", "issuer-key.json"), "utf8"));
const get = async (p) => { const r = await fetch(`${s.api}${p}`); const t = await r.text(); console.log(`[ui] GET ${p} -> ${r.status} ${t.slice(0, 400).replace(/\s+/g, " ")}`); return { r, j: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };
let ids = [];
const t0 = Date.now();
while (Date.now() - t0 < 60_000) {
  const { r, j } = await get("/api/v1/search/providers?pageSize=50");
  ids = r.ok ? (j?.items ?? j?.data ?? []).map((x) => x.id) : [];
  if (ids.includes("lst_doc")) break;
  await new Promise((x) => setTimeout(x, 2000));
}
console.log("[ui] providers listed through /search:", ids.join(",") || "(none)");
if (!ids.includes("lst_doc")) { console.error("[ui] the real provider did not list lst_doc"); process.exit(1); }
const { r: sr, j: sj } = await get("/api/v1/providers/lst_doc/slots?typeId=typ_doc");
const slots = Array.isArray(sj) ? sj : (sj?.slots ?? sj?.items ?? sj?.data ?? []);
if (!sr.ok || !slots.length) { console.error("[ui] the real provider returned no slot for lst_doc"); process.exit(1); }
console.log("[ui] slots for lst_doc:", slots.length);
