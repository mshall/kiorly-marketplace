import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ar from "@/i18n/locales/ar.json";
import en from "@/i18n/locales/en.json";
import referralAr from "@/i18n/referral.ar.json";
import referralEn from "@/i18n/referral.en.json";
import corporateAr from "@/i18n/corporate.ar.json";
import corporateEn from "@/i18n/corporate.en.json";
import loyaltyAr from "@/i18n/loyalty.ar.json";
import dxAr from "@/i18n/diagnostics.ar.json";
import dxEn from "@/i18n/diagnostics.en.json";
import rxcAr from "@/i18n/rxChoice.ar.json";
import rxcEn from "@/i18n/rxChoice.en.json";
import rxwAr from "@/i18n/rxWallet.ar.json";
import rxwEn from "@/i18n/rxWallet.en.json";
import passportAr from "@/i18n/passport.ar.json";
import passportEn from "@/i18n/passport.en.json";
import loyaltyEn from "@/i18n/loyalty.en.json";
import lpAr from "@/i18n/lp.ar.json";
import lpEn from "@/i18n/lp.en.json";
import obAr from "@/i18n/ob.ar.json";
import obEn from "@/i18n/ob.en.json";
import sponsoredAr from "@/i18n/sponsored.ar.json";
import sponsoredEn from "@/i18n/sponsored.en.json";
import continuityAr from "@/i18n/continuity.ar.json";
import continuityEn from "@/i18n/continuity.en.json";
import careAr from "@/i18n/care.ar.json";
import careEn from "@/i18n/care.en.json";
import fbAr from "@/i18n/feedback.ar.json";
import fbEn from "@/i18n/feedback.en.json";
import applyAr from "@/i18n/apply.ar.json";
import applyEn from "@/i18n/apply.en.json";
import relAr from "@/i18n/reliability.ar.json";
import relEn from "@/i18n/reliability.en.json";
import careHubAr from "@/i18n/careHub.ar.json";
import careHubEn from "@/i18n/careHub.en.json";
import mtAr from "@/i18n/medicalTravel.ar.json";
import mtEn from "@/i18n/medicalTravel.en.json";

import raAr from "@/i18n/revenueAssurance.ar.json";
import raEn from "@/i18n/revenueAssurance.en.json";
import proAr from "@/i18n/pro.ar.json";
import proEn from "@/i18n/pro.en.json";
import idnAr from "@/i18n/identity.ar.json";
import idnEn from "@/i18n/identity.en.json";
import srAr from "@/i18n/searchDepth.ar.json";
import srEn from "@/i18n/searchDepth.en.json";
import psrAr from "@/i18n/patientSiteRequests.ar.json";
import psrEn from "@/i18n/patientSiteRequests.en.json";
import langAr from "@/i18n/lang.ar.json";
import langEn from "@/i18n/lang.en.json";
import { AR as orgAr, EN as orgEn } from "@/features/patient-organizer/organizer-strings";
import sdAr from "@/i18n/siteDomains.ar.json";
import sdEn from "@/i18n/siteDomains.en.json";
import mwAr from "@/i18n/myWebsite.ar.json";
import mwEn from "@/i18n/myWebsite.en.json";
import swlAr from "@/i18n/siteRequests.ar.json";
import swlEn from "@/i18n/siteRequests.en.json";

const flat = (o: Record<string, unknown>, p = ""): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
const base = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
const src = path.resolve(__dirname, "..");
const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? (f === "__tests__" || f === "mocks" || f === "test" ? [] : files(p)) : /\.(tsx?)$/.test(f) ? [p] : []; });


describe("i18n", () => {
  const A = new Set(flat({ ...ar, lang: langAr, sd: sdAr, mw: mwAr, swl: swlAr, psr: psrAr, sr: srAr, referral: referralAr, sponsored: sponsoredAr, continuity: continuityAr, care: careAr, corporate: corporateAr, loyalty: loyaltyAr, dx: dxAr, rxc: rxcAr, rxw: rxwAr, passport: passportAr, lp: lpAr, fb: fbAr, apply: applyAr, rel: relAr, careHub: careHubAr, pro: proAr, idn: idnAr, mt: mtAr, ra: raAr, entry: obAr.entry, welcome: obAr.welcome, home: { ...ar.home, ...obAr.home } }).map(base)); const E = new Set(flat({ ...en, lang: langEn, sd: sdEn, mw: mwEn, swl: swlEn, psr: psrEn, sr: srEn, referral: referralEn, sponsored: sponsoredEn, continuity: continuityEn, care: careEn, corporate: corporateEn, loyalty: loyaltyEn, dx: dxEn, rxc: rxcEn, rxw: rxwEn, passport: passportEn, lp: lpEn, fb: fbEn, apply: applyEn, rel: relEn, careHub: careHubEn, pro: proEn, idn: idnEn, mt: mtEn, ra: raEn, entry: obEn.entry, welcome: obEn.welcome, home: { ...en.home, ...obEn.home } }).map(base)); // GRW-P2-B3: namespace referral.* lives in its own files
  for (const k of Object.keys(orgAr)) A.add(`organizer.${k}`); for (const k of Object.keys(orgEn)) E.add(`organizer.${k}`); // V7-B: the organizer registers its own bundle (fr and es are machine drafts; ar/en parity is checked above)
  it("ar and en have the same keys (plural suffixes aside)", () => {
    expect([...E].filter((k) => !A.has(k))).toEqual([]); expect([...A].filter((k) => !E.has(k))).toEqual([]);
  });
  it("every static t('key') used in source exists in both locales (the public site has its own catalogue and test)", () => {
    const used = new Set<string>();
    for (const f of files(src).filter((x) => !/[\\/]src[\\/]public[\\/]/.test(x))) for (const m of readFileSync(f, "utf8").matchAll(/\bt\(\s*["']([a-zA-Z0-9_.]+)["']/g)) used.add(m[1]);
    expect([...used].filter((k) => !E.has(k) || !A.has(k))).toEqual([]);
  });
  it("Arabic has the full plural set for counted strings", () => {
    const keys = flat(ar); for (const c of ["zero", "one", "two", "few", "many", "other"]) expect(keys).toContain(`results.count_${c}`);
  });
});
