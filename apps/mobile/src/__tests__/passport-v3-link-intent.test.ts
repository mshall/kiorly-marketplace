import { clearIntentOnContextChange, holdIntent, intentRouteForPush, isIntentRef, isSafeDestination, peekIntent, takeIntent, viewFor } from "@/lib/passport-v3/linkIntent";
import { resolveLink } from "@/lib/deepLink";

const REF = "li_AbCdEfGhIjKlMnOpQrStUv";
const o = { hosts: ["kiorly.link"], liveMarkets: ["EG"], defaultMarket: "EG" };

describe("opaque link intent (V3 g4, section 09)", () => {
  it("only the fixed reference shape is accepted", () => {
    expect(isIntentRef(REF)).toBe(true);
    for (const b of ["", "li_short", `${REF}x`, `${REF}/`, "https://evil.example", `${REF}?to=x`, null, 5]) expect(isIntentRef(b)).toBe(false);
  });
  it("https, path and scheme links resolve to the one intent route; look-alikes, extra segments and bad refs open Home", () => {
    expect(resolveLink(`https://kiorly.link/l/${REF}`, o)).toMatchObject({ kind: "intent", route: `/l/${REF}`, requiresSignIn: false });
    expect(resolveLink(`/l/${REF}?utm=x&to=https%3A%2F%2Fevil.example`, o).route).toBe(`/l/${REF}`);
    for (const u of [`https://evil.example/l/${REF}`, `https://kiorly.link/l/${REF}/x`, "https://kiorly.link/l/li_short", "https://kiorly.link/l/https%3A%2F%2Fevil.example", `https://kiorly.link/l/..%2F${REF}`]) expect(resolveLink(u, o).kind).toBe("home");
  });
  it("destinations from the server must be a closed in-app shape", () => {
    expect(isSafeDestination("/appointment/apt-1")).toBe(true);
    for (const r of ["https://evil.example/x", "//evil.example/a", "/appointment/../admin", "/admin/x", "/results/a%2Fb", "/appointment/a/b", 5]) expect(isSafeDestination(r)).toBe(false);
  });
  it("outcomes map to views; wrong person and unknown read the same; unsafe server answers are unavailable", () => {
    expect(viewFor({ ok: true, route: "/appointment/a1", confirmScreen: false, consume: false, replay: false, viaDelegation: false })).toEqual({ screen: "OPEN", route: "/appointment/a1", confirm: false });
    expect(viewFor({ ok: true, route: "https://evil.example", confirmScreen: false, consume: false, replay: false, viaDelegation: false })).toEqual({ screen: "UNAVAILABLE", reason: "UNKNOWN" });
    expect(viewFor({ ok: false, code: "WRONG_SUBJECT" })).toEqual(viewFor({ ok: false, code: "NOT_FOUND" }));
    expect(viewFor({ ok: false, code: "SIGN_IN_REQUIRED", preserve: true })).toEqual({ screen: "SIGN_IN" });
    expect(viewFor({ ok: false, code: "UNSUPPORTED_BUILD", webRoute: "/web/results" })).toEqual({ screen: "WEB", webRoute: "/web/results" });
    expect(viewFor({ ok: false, code: "UNSUPPORTED_BUILD", webRoute: "https://evil.example" })).toEqual({ screen: "UNAVAILABLE", reason: "UNKNOWN" });
    expect(viewFor({ ok: false, code: "SWITCH_REQUIRED", switchTo: { persona: "FAMILY_DELEGATE", subjectRef: "x" } })).toMatchObject({ screen: "SWITCH" });
    expect(viewFor({ ok: false, code: "EXPIRED" })).toEqual({ screen: "UNAVAILABLE", reason: "EXPIRED" });
    expect(viewFor(null)).toEqual({ screen: "UNAVAILABLE", reason: "UNKNOWN" });
  });
  it("the pending reference lives in memory, is single use, and is cleared on logout or leaving its persona", () => {
    expect(holdIntent("bad")).toBe(false);
    expect(holdIntent(REF, "p1")).toBe(true);
    expect(clearIntentOnContextChange({ partition: "p2" })).toBe(false);
    expect(peekIntent()).toBe(REF);
    expect(clearIntentOnContextChange({ partition: "p1" })).toBe(true);
    expect(peekIntent()).toBeNull();
    holdIntent(REF, "p1"); expect(clearIntentOnContextChange("ALL")).toBe(true);
    holdIntent(REF); expect(takeIntent()).toBe(REF); expect(takeIntent()).toBeNull();
  });
  it("push payloads route only through a valid opaque reference", () => {
    expect(intentRouteForPush({ i: REF, v: 1 })).toBe(`/l/${REF}`);
    expect(intentRouteForPush({ body: { i: REF, v: 1 } })).toBe(`/l/${REF}`);
    for (const d of [{ i: REF }, { i: "https://evil.example", v: 1 }, { i: REF, v: 2 }, null, "x"]) expect(intentRouteForPush(d)).toBeNull();
  });
});
