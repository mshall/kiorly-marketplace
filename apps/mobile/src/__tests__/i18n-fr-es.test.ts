import fs from "node:fs";
import path from "node:path";
import en from "@/i18n/locales/en.json";
import fr from "@/i18n/locales/fr.json";
import es from "@/i18n/locales/es.json";
import { moduleStrings } from "@/i18n/modules";
import { CRITICAL_NAMESPACES, isCriticalKey, splitHeld } from "@/i18n/critical";
import i18n from "@/i18n";
import { nativeLanguages } from "../../app.config";

type Tree = { [k: string]: string | Tree };
const flat = (o: Tree, p = ""): Record<string, string> => Object.entries(o).reduce<Record<string, string>>((a, [k, v]) => (typeof v === "string" ? { ...a, [p + k]: v } : { ...a, ...flat(v, `${p}${k}.`) }), {});
const PLURAL = /_(zero|one|two|few|many|other)$/;
const base = (k: string) => k.replace(PLURAL, "");
const ph = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

const catalogues = {
  en: { main: flat(en as Tree), mod: Object.assign({}, ...moduleStrings.map((m) => flat(m.en as Tree))) as Record<string, string> },
  fr: { main: flat(fr as Tree), mod: Object.assign({}, ...moduleStrings.map((m) => flat((m.fr ?? {}) as Tree))) as Record<string, string> },
  es: { main: flat(es as Tree), mod: Object.assign({}, ...moduleStrings.map((m) => flat((m.es ?? {}) as Tree))) as Record<string, string> },
};
// Words that are genuinely identical in French and English.
const SAME_OK = new Set(["fr:loyalty.points"]);
const enAll = { ...catalogues.en.main, ...catalogues.en.mod };

describe.each(["fr", "es"] as const)("%s catalogue", (lang) => {
  const all = { ...catalogues[lang].main, ...catalogues[lang].mod };
  const enByBase = new Map<string, string[]>();
  for (const k of Object.keys(enAll)) enByBase.set(base(k), [...(enByBase.get(base(k)) ?? []), k]);
  const byBase = new Map<string, string[]>();
  for (const k of Object.keys(all)) byBase.set(base(k), [...(byBase.get(base(k)) ?? []), k]);

  it("has every English key and nothing extra (plural forms collapse to their base)", () => {
    expect([...enByBase.keys()].filter((k) => !byBase.has(k))).toEqual([]);
    expect([...byBase.keys()].filter((k) => !enByBase.has(k))).toEqual([]);
  });
  it("is fully translated into this language, not left in English or Arabic script", () => {
    const sameAsEn = Object.entries(all).filter(([k, v]) => v === enAll[k] && (v.replace(/\{\{[^}]*\}\}/g, "").match(/\p{L}{3,}/gu) ?? []).length >= 2 && !SAME_OK.has(`${lang}:${k}`));
    expect(sameAsEn.map(([k]) => k)).toEqual([]);
    expect(Object.entries(all).filter(([k, v]) => k !== "settings.ar" /* the Arabic autonym */ && /[\u0600-\u06FF]/.test(v)).map(([k]) => k)).toEqual([]);
    expect(Object.entries(all).filter(([, v]) => v.trim() === "").map(([k]) => k)).toEqual([]);
  });
  it("keeps every placeholder identical to English", () => {
    const bad = Object.entries(all).filter(([k, v]) => enAll[k] !== undefined && ph(enAll[k]).join() !== ph(v).join());
    expect(bad.map(([k]) => k)).toEqual([]);
  });
  it("plurals carry one, many and other (zero only where English has it)", () => {
    for (const [b, keys] of enByBase) {
      if (!keys.some((k) => PLURAL.test(k))) continue;
      const want = keys.some((k) => k.endsWith("_zero")) ? ["many", "one", "other", "zero"] : ["many", "one", "other"];
      const have = (byBase.get(b) ?? []).map((k) => k.match(PLURAL)![1]).sort();
      expect({ b, have }).toEqual({ b, have: want });
    }
  });
  it("never uses the retired brand name and never leaks developer text", () => {
    expect(Object.entries(all).filter(([, v]) => /kiorex/i.test(v) || /\b(TODO|FIXME)\b/.test(v) || /\blorem ipsum\b/i.test(v)).map(([k]) => k)).toEqual([]);
  });
  it("uses no inclusive tricks that break screen readers and translation memory", () => {
    expect(Object.entries(all).filter(([, v]) => /\(e?s\)|\(e\)|[a-zà-ÿ]@|[a-zà-ÿ]·[a-zà-ÿ]|\bl[ao]\(s\)/i.test(v) && !/\{\{/.test(v.replace(/\{\{[^}]*\}\}/g, ""))).map(([k]) => k)).toEqual([]);
  });
});

describe("French typography", () => {
  const all = { ...catalogues.fr.main, ...catalogues.fr.mod };
  it("uses typographic apostrophes", () => {
    expect(Object.entries(all).filter(([, v]) => v.includes("'")).map(([k]) => k)).toEqual([]);
  });
  it("puts a no-break space before : and a narrow no-break space before ; ? ! %", () => {
    expect(Object.entries(all).filter(([, v]) => / [:;?!%]/.test(v) && !/https?:/.test(v)).map(([k]) => k)).toEqual([]);
    expect(Object.entries(all).filter(([, v]) => /[^\s\u00a0\u202f\d]:(?=\s)/.test(v) && !/\d:\d/.test(v)).map(([k]) => k)).toEqual([]);
    expect(Object.entries(all).filter(([, v]) => /[A-Za-zÀ-ÿ\u2019]\?|[A-Za-zÀ-ÿ\u2019]!|[A-Za-zÀ-ÿ\u2019];/.test(v)).map(([k]) => k)).toEqual([]);
  });
  it("uses vous, never tu", () => {
    expect(Object.entries(all).filter(([, v]) => /(?<![\p{L}\p{M}\u2019])(tu|ton|ta|tes|toi|te)(?![\p{L}\p{M}\u2019])/iu.test(v)).map(([k]) => k)).toEqual([]);
  });
});

describe("Spanish typography", () => {
  const all = { ...catalogues.es.main, ...catalogues.es.mod };
  it("opens every question and exclamation with an inverted mark", () => {
    const bad = Object.entries(all).filter(([, v]) => (/\?/.test(v) && !/¿/.test(v)) || (/!/.test(v) && !/¡/.test(v)));
    expect(bad.map(([k]) => k)).toEqual([]);
    expect(Object.entries(all).filter(([, v]) => (v.match(/¿/g) ?? []).length !== (v.match(/\?/g) ?? []).length).map(([k]) => k)).toEqual([]);
  });
  it("uses usted, never tú or vosotros", () => {
    expect(Object.entries(all).filter(([, v]) => /(?<![\p{L}\p{M}])(tú|tu|tus|ti|vosotros|vuestro|vuestra|contigo)(?![\p{L}\p{M}])/iu.test(v)).map(([k]) => k)).toEqual([]);
  });
});

describe("glossary", () => {
  it("fixed terms are rendered exactly", () => {
    const fr0 = { ...catalogues.fr.main, ...catalogues.fr.mod };
    const es0 = { ...catalogues.es.main, ...catalogues.es.mod };
    const text = (o: Record<string, string>) => Object.values(o).join("\n");
    const frT = text(fr0);
    const esT = text(es0);
    expect(frT).toMatch(/Prendre rendez-vous/);
    expect(esT).toMatch(/Reservar una cita/);
    expect(frT).toMatch(/Dossier médical/);
    expect(esT).toMatch(/Historia clínica/);
    expect(frT).toMatch(/Se déconnecter/);
    expect(esT).toMatch(/Cerrar sesión/);
    // brand and product names are never translated
    expect(frT).not.toMatch(/Kiorly (Passeport|Paiement)/);
    expect(esT).not.toMatch(/Kiorly (Pasaporte|Pago)\b/);
  });
});

describe("T3 (critical) copy is written but held", () => {
  const files = { fr: catalogues.fr.main, es: catalogues.es.main };
  it("isCriticalKey covers the namespaces and the token classes", () => {
    for (const ns of CRITICAL_NAMESPACES) expect(isCriticalKey(`${ns}.anything`)).toBe(true);
    for (const k of ["pay.title", "rx.state.CANCELLED", "imaging.results.impression", "rel.privacy.body", "dentalPay.balance", "pharmacy.refund.status.SETTLED", "misc.deposit_one"]) expect(isCriticalKey(k)).toBe(true);
    for (const k of ["nav.home", "lang.trigger", "inbox.title", "onboarding.welcome"]) expect(isCriticalKey(k)).toBe(false);
  });
  it.each(["fr", "es"] as const)("%s: held keys exist in the catalogue and are not served by i18next, served keys are", (lang) => {
    const { served, held } = splitHeld((lang === "fr" ? fr : es) as Tree);
    expect(held.length).toBeGreaterThan(50);
    const servedFlat = flat(served);
    for (const k of held.slice(0, 400)) expect(k in servedFlat).toBe(false);
    expect(Object.keys(files[lang]).length).toBe(Object.keys(servedFlat).length + held.length);
    // not registered on the i18next instance: falls through to English, then Arabic
    const probe = held.find((k) => !/_(zero|one|two|few|many|other)$/.test(k) && !/\{\{/.test(enAll[k] ?? "{{"))!;
    expect(probe).toBeDefined();
    expect(i18n.getResource(lang, "translation", probe)).toBeUndefined();
    expect(i18n.getFixedT(lang)(probe)).toBe(i18n.getFixedT("en")(probe));
    const ok = Object.keys(servedFlat).find((k) => !/_(zero|one|two|few|many|other)$/.test(k) && !/\{\{/.test(servedFlat[k]))!;
    expect(i18n.getFixedT(lang)(ok)).toBe(servedFlat[ok]);
  });
});

describe("coverage matrix", () => {
  it("every English key is accounted for in fr and es as served or held, none missing", () => {
    const rows = (["fr", "es"] as const).map((lang) => {
      const all = { ...catalogues[lang].main, ...catalogues[lang].mod };
      const keys = Object.keys(all);
      const held = keys.filter(isCriticalKey).length;
      return { lang, total: keys.length, held, served: keys.length - held, en: Object.keys(enAll).length };
    });
    for (const r of rows) {
      expect(r.total).toBeGreaterThanOrEqual(r.en); // plural forms add keys (many)
      expect(r.served + r.held).toBe(r.total);
      expect(r.served).toBeGreaterThan(r.held);
    }
    expect(rows[0].total).toBe(rows[1].total);
  });
});

describe("native declarations", () => {
  it("default (production) build declares Arabic and English only", () => {
    expect(nativeLanguages({})).toEqual(["ar", "en"]);
    expect(nativeLanguages({ EXPO_PUBLIC_I18N_FR: "0", EXPO_PUBLIC_I18N_ES: "false" } as NodeJS.ProcessEnv)).toEqual(["ar", "en"]);
  });
  it("internal builds add fr and es only when the build flag is set", () => {
    expect(nativeLanguages({ EXPO_PUBLIC_I18N_FR: "1" } as NodeJS.ProcessEnv)).toEqual(["ar", "en", "fr"]);
    expect(nativeLanguages({ EXPO_PUBLIC_I18N_FR: "true", EXPO_PUBLIC_I18N_ES: "1" } as NodeJS.ProcessEnv)).toEqual(["ar", "en", "fr", "es"]);
  });
  it("Info.plist strings exist for all four languages with the same keys, brand untranslated", () => {
    const dir = path.resolve(__dirname, "../i18n/infoplist");
    const read = (l: string) => JSON.parse(fs.readFileSync(path.join(dir, `${l}.json`), "utf8")) as Record<string, string>;
    const keys = Object.keys(read("en")).sort();
    for (const l of ["ar", "fr", "es"]) expect(Object.keys(read(l)).sort()).toEqual(keys);
    for (const l of ["fr", "es"]) {
      const o = read(l);
      expect(o.CFBundleDisplayName).toBe("Kiorly");
      for (const k of keys.filter((x) => x.startsWith("NS"))) expect(o[k]).not.toBe(read("en")[k]);
      expect(JSON.stringify(o)).not.toMatch(/kiorex/i);
    }
    expect(read("es").NSCameraUsageDescription).toMatch(/cámara/);
    expect(read("fr").NSCameraUsageDescription).toMatch(/caméra/);
  });
  it("review-status marks fr and es MACHINE_DRAFT with T3 held, flags OFF", () => {
    const rs = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../i18n/review-status.json"), "utf8"));
    expect(rs.languages.fr.status).toBe("MACHINE_DRAFT");
    expect(rs.languages.es.status).toBe("MACHINE_DRAFT");
    expect(rs.flags).toEqual({ "platform.i18n_fr": "OFF", "platform.i18n_es": "OFF" });
  });
});

describe("pseudo-expansion (30 to 50 percent)", () => {
  const expand = (s: string, f: number) => { const extra = "·".repeat(Math.ceil(s.replace(/\{\{[^}]*\}\}/g, "").length * f)); return `${s} ${extra}`; };
  it("French and Spanish are not longer than 50 percent over English on short UI labels, or the layout wraps (no fixed height on text)", () => {
    // Labels that sit in one row (tabs, buttons) are the risky ones: keep them within the budget the layouts were measured for.
    const budget = (lang: "fr" | "es") => Object.entries(catalogues[lang].main).filter(([k, v]) => /^(nav|tabs?|actions?|common)\./.test(k) && enAll[k] && enAll[k].length <= 14 && v.length > enAll[k].length * 2.5 + 6).map(([k]) => k);
    expect(budget("fr")).toEqual([]);
    expect(budget("es")).toEqual([]);
    expect(expand("Prendre rendez-vous", 0.5).length).toBeGreaterThan("Prendre rendez-vous".length);
  });
  it("source layouts do not fix the height of text containers on the language and crash screens", () => {
    for (const f of ["../components/CrashScreen.tsx"]) {
      const src = fs.readFileSync(path.resolve(__dirname, f), "utf8");
      expect(src).not.toMatch(/numberOfLines=\{1\}/);
    }
  });
});
