import { describe, expect, it } from "vitest";
import { allowedScopes, buildReason, dateToIso, defaultScope, externalRefValid, gateOptions, needsBroadConfirmation, orgScopeId, reasonValid, resolvePreset, ticketExpiry, ticketValid, todayLocal, usableTickets, windowValid, type TicketLite } from "@/lib/flagForm";

const flag = (o: object = {}) => ({ key: "clinic.home_visits", scopes: ["MARKET", "GLOBAL", "ORG", "COHORT", "BOGUS"], launchLocked: true, gateIds: ["GHV1", "GHV2"], missingGates: ["GHV2"], ...o }) as never;

describe("flag form rules", () => {
  it("offers only the scopes the catalogue allows, in a stable order, never an unknown one", () => {
    expect(allowedScopes(flag())).toEqual(["GLOBAL", "MARKET", "ORG", "COHORT"]);
    expect(allowedScopes(flag({ scopes: ["GLOBAL", "MARKET"] }))).toEqual(["GLOBAL", "MARKET"]);
  });
  it("launch-locked flags default to ORG, others to GLOBAL, with sane fallbacks", () => {
    expect(defaultScope(flag())).toBe("ORG");
    expect(defaultScope(flag({ scopes: ["GLOBAL", "MARKET", "COHORT"] }))).toBe("COHORT");
    expect(defaultScope(flag({ scopes: ["GLOBAL", "MARKET"] }))).toBe("GLOBAL"); // nothing narrower exists: the confirmation applies
    expect(defaultScope(flag({ launchLocked: false }))).toBe("GLOBAL");
  });
  it("GLOBAL and MARKET on a launch-locked flag need an explicit confirmation; nothing else does", () => {
    expect(needsBroadConfirmation(flag(), "GLOBAL")).toBe(true);
    expect(needsBroadConfirmation(flag(), "MARKET")).toBe(true);
    expect(needsBroadConfirmation(flag(), "ORG")).toBe(false);
    expect(needsBroadConfirmation(flag(), "COHORT")).toBe(false);
    expect(needsBroadConfirmation(flag({ launchLocked: false }), "GLOBAL")).toBe(false);
  });
  it("reason is a preset plus an optional note; OTHER needs the note; the stored text fits the API limit", () => {
    expect(buildReason("INCIDENT", "")).toBe("INCIDENT");
    expect(buildReason("INCIDENT", " db down ")).toBe("INCIDENT: db down");
    expect(buildReason("OTHER", "x".repeat(900)).length).toBe(500);
    expect(reasonValid("", "note")).toBe(false); expect(reasonValid("MADE_UP", "")).toBe(false);
    expect(reasonValid("OTHER", "  ")).toBe(false); expect(reasonValid("OTHER", "why")).toBe(true); expect(reasonValid("SECURITY", "")).toBe(true);
  });
  it("ticket references: tracker ids and approval ticket numbers pass; spaces and junk do not", () => {
    for (const ok of ["OPS-123", "APR-2026-0001", "jira:KX-9"]) expect(ticketValid(ok)).toBe(true);
    for (const bad of ["", "a", "has space", "-lead", "x".repeat(101)]) expect(ticketValid(bad)).toBe(false);
  });
  it("expiry and start presets resolve against the submit time; the window must be ordered", () => {
    const now = new Date("2026-12-18T10:00:00Z");
    expect(resolvePreset("NONE", "", now)).toBeUndefined(); expect(resolvePreset("NOW", "", now)).toBeUndefined();
    expect(resolvePreset("4H", "", now)).toBe("2026-12-18T14:00:00.000Z"); expect(resolvePreset("7D", "", now)).toBe("2026-12-25T10:00:00.000Z");
    expect(resolvePreset("CUSTOM", "", now)).toBeUndefined(); expect(resolvePreset("CUSTOM", "2026-12-20T08:00", now)).toMatch(/^2026-12-20/);
    expect(windowValid(undefined, undefined, now)).toBe(true);
    expect(windowValid("2026-12-18T09:00:00Z", undefined, now)).toBe(false);
    expect(windowValid("2026-12-19T00:00:00Z", "2026-12-20T00:00:00Z", now)).toBe(false);
    expect(windowValid("2026-12-21T00:00:00Z", "2026-12-20T00:00:00Z", now)).toBe(true);
  });
  it("the date picker defaults to today and a date keeps its calendar day in every timezone", () => {
    expect(todayLocal(new Date(2026, 11, 8))).toBe("2026-12-08");
    expect(dateToIso("2026-12-08")).toBe("2026-12-08T12:00:00.000Z");
  });
  it("gate ids: the flag's required gates (missing first); when none are listed, the board's ids", () => {
    expect(gateOptions(flag(), ["X1"])).toEqual([{ id: "GHV2", missing: true }, { id: "GHV1", missing: false }]);
    expect(gateOptions(flag({ gateIds: [], missingGates: ["ANY"] }), ["GKN1", "GHV1"])).toEqual([{ id: "GHV1", missing: false }, { id: "GKN1", missing: false }]);
  });
  const tk = (o: Partial<TicketLite> = {}): TicketLite => ({ id: "1", ticketNo: "APR-1", kind: "LAUNCH_GATE", subjectKey: "clinic.home_visits", scope: "GLOBAL", scopeId: "", status: "APPROVED", approverName: "A", approvedOn: "2026-12-01", justificationCategory: "COUNSEL_MEMO", expiresAt: null, ...o });
  it("only APPROVED launch-gate tickets for this flag and a supported scope can be picked", () => {
    const f = flag({ scopes: ["GLOBAL", "ORG"] });
    const list = [tk(), tk({ id: "2", status: "REVOKED" }), tk({ id: "3", status: "EXPIRED" }), tk({ id: "4", subjectKey: "other.flag" }), tk({ id: "5", kind: "OTHER" }), tk({ id: "6", scope: "COHORT" }), tk({ id: "7", scope: "ORG", scopeId: "o1" })];
    expect(usableTickets(list, f).map((x) => x.id)).toEqual(["1", "7"]);
  });
  it("external reference may be empty or any URL scheme, but must parse", () => {
    for (const ok of ["", "https://x.test/a", "drive://folder/doc", "urn:isbn:1"]) expect(externalRefValid(ok)).toBe(true);
    for (const bad of ["not a url", "x".repeat(501), "bad\u0001"]) expect(externalRefValid(bad)).toBe(false);
  });
  it("ticket validity presets and the stored organisation id", () => {
    const now = new Date("2026-12-18T00:00:00Z");
    expect(ticketExpiry("NONE", now)).toBeUndefined(); expect(ticketExpiry("30D", now)).toBe("2027-01-17T00:00:00.000Z");
    const org = { id: "canon", products: [{ product: "kiorly-clinic", localId: "ten_1" }] };
    expect(orgScopeId(org, "kiorly-clinic")).toBe("ten_1"); expect(orgScopeId(org, "kiorly-lab")).toBe("canon");
  });
});
