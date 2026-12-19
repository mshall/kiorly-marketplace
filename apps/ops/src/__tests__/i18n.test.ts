import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ar from "@/i18n/locales/ar.json";
import en from "@/i18n/locales/en.json";
import campaignsNs from "@/i18n/growth.campaigns.json";
import stubsNs from "@/i18n/growth.stubs.json";
import integrationsNs from "@/i18n/growth.integrations.json";
import referralsNs from "@/i18n/growth.referrals.json";
import lifecycleNs from "@/i18n/growth.lifecycle.json";
import whatsappNs from "@/i18n/growth.whatsapp.json";
import experimentsNs from "@/i18n/growth.experiments.json";
import attributionModelsNs from "@/i18n/growth.attributionModels.json";
import sponsoredNs from "@/i18n/growth.sponsoredPromotions.json";
import fraudV2Ns from "@/i18n/growth.fraudV2.json";
import seoAutomationNs from "@/i18n/growth.seoAutomation.json";
import automationNs from "@/i18n/growth.automation.json";
import recommendationsNs from "@/i18n/growth.recommendations.json";
import cohortsNs from "@/i18n/growth.cohorts.json";
import marketWizardNs from "@/i18n/growth.marketWizard.json";
import crossProductNs from "@/i18n/growth.crossProduct.json";
import corporateNs from "@/i18n/growth.corporate.json";
import loyaltyNs from "@/i18n/growth.loyalty.json";
import icNs from "@/i18n/integrationsCenter.json";
import wfaNs from "@/i18n/automation.json";
import payReadyNs from "@/i18n/pay.ready.json";
import comNs from "@/i18n/commissions.json";
import msgChNs from "@/i18n/messaging.channels.json";
import chCfgNs from "@/i18n/channelConfig.json";
import payUnifiedNs from "@/i18n/pay.unified.json";
import siteLeadsNs from "@/i18n/siteLeads.json";
import internalRolesNs from "@/i18n/internalRoles.json";
import payControlNs from "@/i18n/pay.control.json";
import providerOpsNs from "@/i18n/providerOps.json";
import kiorlyMarketsNs from "@/i18n/kiorlyMarkets.json";
import kiorlyPlansNs from "@/i18n/kiorlyPlans.json";
import roleDashNs from "@/i18n/roleDashboards.json";
import kiorlyPricesNs from "@/i18n/kiorlyPrices.json";
import refCatNs from "@/i18n/referenceCatalogues.json";
import labFacNs from "@/i18n/labFacilities.json";
import rxRelayNs from "@/i18n/rxRelay.json";
import imgLinkNs from "@/i18n/imagingLinks.json";
import seoSetNs from "@/i18n/seoSettings.json";
import availabilityNs from "@/i18n/availability.json";
import labHoldNs from "@/i18n/labHolds.json";
import reviewsNs from "@/i18n/reviews.json";
import commsNs from "@/i18n/comms.json";
import resolutionNs from "@/i18n/resolution.json";
import obkNs from "@/i18n/onboardingKpis.json";
import idrNs from "@/i18n/identity.json";
import idgNs from "@/i18n/identityGovernance.json";
import opsCenterNs from "@/i18n/opsCenter.json";
import ccIntelNs from "@/i18n/controlCenterIntel.json";
import helpNs from "@/i18n/help.json";
import qualNs from "@/i18n/qualification.json";
import patientAppNs from "@/i18n/growth.patientApp.json";
import raNs from "@/i18n/revenueAssurance.json";
import relNs from "@/i18n/reliability.json";
import psrNs from "@/i18n/passportShadow.json";

const flat = (o: Record<string, unknown>, p = ""): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
const base = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
const src = path.resolve(__dirname, "..");
const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? (f === "__tests__" || f === "mocks" ? [] : files(p)) : /\.(tsx?)$/.test(f) ? [p] : []; });

describe("i18n", () => {
  // the per-package namespaced files (GRW-P2-X1: growth.<pkg>.json, shape {en, ar}) are merged into the catalogue at start-up
  const A = new Set([...flat(ar), ...flat(patientAppNs.ar), ...flat(campaignsNs.ar), ...flat(stubsNs.ar), ...flat(integrationsNs.ar), ...flat(referralsNs.ar), ...flat(lifecycleNs.ar), ...flat(whatsappNs.ar), ...flat(experimentsNs.ar), ...flat(attributionModelsNs.ar), ...flat(sponsoredNs.ar), ...flat(fraudV2Ns.ar), ...flat(seoAutomationNs.ar), ...flat(automationNs.ar), ...flat(recommendationsNs.ar), ...flat(cohortsNs.ar), ...flat(marketWizardNs.ar), ...flat(crossProductNs.ar), ...flat(corporateNs.ar), ...flat(loyaltyNs.ar), ...flat(payReadyNs.ar), ...flat(comNs.ar), ...flat(msgChNs.ar), ...flat(chCfgNs.ar), ...flat(payUnifiedNs.ar), ...flat(siteLeadsNs.ar), ...flat(icNs.ar), ...flat(wfaNs.ar), ...flat(kiorlyMarketsNs.ar), ...flat(kiorlyPlansNs.ar), ...flat(kiorlyPricesNs.ar), ...flat(refCatNs.ar), ...flat(labFacNs.ar), ...flat(rxRelayNs.ar), ...flat(labHoldNs.ar), ...flat(imgLinkNs.ar), ...flat(commsNs.ar), ...flat(resolutionNs.ar), ...flat(roleDashNs.ar), ...flat(internalRolesNs.ar), ...flat(seoSetNs.ar), ...flat(availabilityNs.ar), ...flat(payControlNs.ar), ...flat(providerOpsNs.ar), ...flat(relNs.ar), ...flat(reviewsNs.ar), ...flat(obkNs.ar), ...flat(idrNs.ar), ...flat(idgNs.ar), ...flat(qualNs.ar), ...flat(raNs.ar), ...flat(opsCenterNs.ar), ...flat(ccIntelNs.ar), ...flat(helpNs.ar), ...flat(psrNs.ar)].map(base)); const E = new Set([...flat(en), ...flat(patientAppNs.en), ...flat(campaignsNs.en), ...flat(stubsNs.en), ...flat(integrationsNs.en), ...flat(referralsNs.en), ...flat(lifecycleNs.en), ...flat(whatsappNs.en), ...flat(experimentsNs.en), ...flat(attributionModelsNs.en), ...flat(sponsoredNs.en), ...flat(fraudV2Ns.en), ...flat(seoAutomationNs.en), ...flat(automationNs.en), ...flat(recommendationsNs.en), ...flat(cohortsNs.en), ...flat(marketWizardNs.en), ...flat(crossProductNs.en), ...flat(corporateNs.en), ...flat(loyaltyNs.en), ...flat(payReadyNs.en), ...flat(comNs.en), ...flat(msgChNs.en), ...flat(chCfgNs.en), ...flat(payUnifiedNs.en), ...flat(siteLeadsNs.en), ...flat(icNs.en), ...flat(wfaNs.en), ...flat(kiorlyMarketsNs.en), ...flat(kiorlyPlansNs.en), ...flat(kiorlyPricesNs.en), ...flat(refCatNs.en), ...flat(labFacNs.en), ...flat(rxRelayNs.en), ...flat(labHoldNs.en), ...flat(imgLinkNs.en), ...flat(commsNs.en), ...flat(resolutionNs.en), ...flat(roleDashNs.en), ...flat(internalRolesNs.en), ...flat(seoSetNs.en), ...flat(availabilityNs.en), ...flat(payControlNs.en), ...flat(providerOpsNs.en), ...flat(relNs.en), ...flat(reviewsNs.en), ...flat(obkNs.en), ...flat(idrNs.en), ...flat(idgNs.en), ...flat(qualNs.en), ...flat(raNs.en), ...flat(opsCenterNs.en), ...flat(ccIntelNs.en), ...flat(helpNs.en), ...flat(psrNs.en)].map(base));
  it("ar and en have the same keys (plural suffixes aside)", () => {
    expect([...E].filter((k) => !A.has(k))).toEqual([]); expect([...A].filter((k) => !E.has(k))).toEqual([]);
  });
  it("every static t('key') used in source exists in both locales", () => {
    const used = new Set<string>();
    for (const f of files(src)) for (const m of readFileSync(f, "utf8").matchAll(/\bt\(\s*["']([a-zA-Z0-9_.]+)["']/g)) used.add(m[1]);
    expect([...used].filter((k) => !E.has(k) || !A.has(k))).toEqual([]);
  });
});

describe("i18n merge of namespaced catalogues", () => {
  it("adds keys, deep-merges objects, never overwrites or reorders the main catalogue", async () => {
    const { merge } = await import("@/i18n");
    const main = { a: "main", nested: { x: "1", y: "2" }, list: ["m"] };
    const out = merge(main, { a: "other", b: "new", nested: { y: "no", z: "3" }, list: ["o"] }, { c: "c" });
    expect(out).toEqual({ a: "main", nested: { x: "1", y: "2", z: "3" }, list: ["m"], b: "new", c: "c" });
    expect(Object.keys(out).slice(0, 3)).toEqual(["a", "nested", "list"]);
    expect(main).toEqual({ a: "main", nested: { x: "1", y: "2" }, list: ["m"] });
  });
});
