import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import commsNs from "@/i18n/comms.json";
import channelsNs from "@/i18n/messaging.channels.json";
import { placeholdersOf } from "@/i18n/contract";

/**
 * Q-142, probe groups 6 and 7 (P12-02, P12-29): the communications screens (templates, communications, channel status) carry
 * the same copy in Arabic and English. Each namespace is checked on its own, so a key that exists only in another file cannot hide a gap.
 */
type Tree = { [k: string]: unknown };
const leaves = (o: unknown, p = ""): Array<[string, string]> =>
  typeof o === "string" ? [[p, o]] : o && typeof o === "object" ? Object.entries(o as Tree).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [];
const ARABIC = /[\u0600-\u06FF]/;
const NAMESPACES = { "comms.json": commsNs, "messaging.channels.json": channelsNs } as const;

/** Communication states and template or sender decision statuses the comms API returns (ADR-101). */
const COMM_STATES = ["ACCEPTED", "SCHEDULED", "IN_PROGRESS", "SENT", "DELIVERED", "READ", "FAILED", "SUPPRESSED", "CANCELLED", "EXPIRED"] as const;
const DECISION_STATUSES = ["PENDING", "ACTIVE", "REJECTED", "RETIRED"] as const;

describe("communications copy: Arabic and English parity per namespace", () => {
  for (const [name, ns] of Object.entries(NAMESPACES)) {
    it(`${name}: same keys, same placeholders, Arabic script in every Arabic string, nothing copied from English`, () => {
      const en = new Map(leaves(ns.en)); const ar = new Map(leaves(ns.ar));
      const missingAr = [...en.keys()].filter((k) => !ar.has(k));
      const missingEn = [...ar.keys()].filter((k) => !en.has(k));
      const placeholderDrift = [...en].filter(([k, v]) => ar.has(k) && placeholdersOf(v).join() !== placeholdersOf(ar.get(k)!).join()).map(([k]) => k);
      const notArabic = [...ar].filter(([, v]) => !ARABIC.test(v)).map(([k]) => k);
      const copied = [...ar].filter(([k, v]) => en.get(k) === v).map(([k]) => k);
      expect({ missingAr, missingEn, placeholderDrift, notArabic, copied }).toEqual({ missingAr: [], missingEn: [], placeholderDrift: [], notArabic: [], copied: [] });
    });
  }

  it("every communication state has a label in both languages", () => {
    for (const lang of ["en", "ar"] as const) {
      const states = (commsNs[lang].comms as Tree).states as Record<string, string> | undefined;
      expect(COMM_STATES.filter((s) => !states?.[s]), lang).toEqual([]);
    }
  });

  it("every template and sender decision status has a label in both languages", () => {
    for (const lang of ["en", "ar"] as const) {
      const statuses = (commsNs[lang].comms as Tree).statuses as Record<string, string> | undefined;
      expect(DECISION_STATUSES.filter((s) => !statuses?.[s]), lang).toEqual([]);
    }
  });

  it("connection check outcomes have a label in both languages", () => {
    for (const lang of ["en", "ar"] as const) {
      const ch = channelsNs[lang].messaging.channels as Record<string, string>;
      expect([ch.checkOk, ch.checkFail].every((v) => typeof v === "string" && v.trim().length > 0), lang).toBe(true);
    }
  });

  it("the channel status page has no hard-coded English outcome words", () => {
    const src = readFileSync(path.resolve(__dirname, "../pages/MessagingChannelsPage.tsx"), "utf8");
    expect(src.match(/["'](OK|FAIL)["']/g) ?? []).toEqual([]);
  });
});
