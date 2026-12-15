import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import PassportPage from "@/pages/PassportPage";
import en from "@/i18n/passport.en.json";
import ar from "@/i18n/passport.ar.json";

const flat = (o: unknown, p = ""): string[] => (o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k)) : [p]);
const violations = async () => (await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] }, rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
const BASE = "/api/v1/me/passport";
const tokenBody = (o: Record<string, unknown> = {}) => ({ token: "kxhp1.eyJ2IjoxfQ.sig", jti: "j1", purpose: "IDENTITY_SHARE", dependantId: null, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 120_000).toISOString(), ttlSeconds: 120, ...o });
const grant = (o: Record<string, unknown> = {}) => ({ id: "g1", dependantId: null, providerOrgId: "org_a", providerProduct: "CLINIC", providerName: "Alpha Clinic", fields: ["name", "dob"], purpose: "IDENTITY_SHARE", grantedAt: "2026-11-30T10:00:00Z", expiresAt: null, revokedAt: null, active: true, ...o });
const approval = { id: "ap1", dependantId: null, providerOrgId: "org_b", providerProduct: "LAB", providerName: "Beta Lab", purpose: "IDENTITY_SHARE", requestedFields: ["name", "phone", "nationalIdLast4"], createdAt: "2026-11-30T10:00:00Z", expiresAt: "2026-11-30T10:10:00Z" };

describe("Health Passport strings", () => {
  it("English and Arabic carry the same keys", () => {
    const a = new Set(flat(en)); const b = new Set(flat(ar));
    expect([...a].filter((k) => !b.has(k))).toEqual([]); expect([...b].filter((k) => !a.has(k))).toEqual([]);
  });
});

describe("PassportPage", () => {
  const mount = (o: { shares?: unknown; pending?: unknown; issued?: unknown[] } = {}) => {
    const issued: unknown[] = []; const bodies: unknown[] = []; const decisions: unknown[] = []; let revoked: string | null = null; let revokedAll = false;
    server.use(
      http.get(`${BASE}/shares`, () => HttpResponse.json(o.shares ?? { grants: [grant()], events: [{ id: "e1", kind: "APPROVED", jti: "jx", dependantId: null, providerOrgId: "org_a", providerProduct: "CLINIC", providerName: "Alpha Clinic", purpose: "IDENTITY_SHARE", fields: ["name", "dob"], reasonCode: null, createdAt: "2026-11-30T10:00:00Z" }] })),
      http.get(`${BASE}/pending-approvals`, () => HttpResponse.json(o.pending ?? [approval])),
      http.post(`${BASE}/tokens`, async ({ request }) => { bodies.push(await request.json()); const t = tokenBody({ jti: `j${issued.length + 1}` }); issued.push(t); return HttpResponse.json(t, { status: 201 }); }),
      http.post(`${BASE}/shares/:id/revoke`, ({ params }) => { revoked = String(params.id); return HttpResponse.json({ ok: true }); }),
      http.post(`${BASE}/tokens/revoke-all`, () => { revokedAll = true; return HttpResponse.json({ ok: true, revokedTokens: 1 }); }),
      http.post(`${BASE}/approvals/:id`, async ({ request, params }) => { decisions.push({ id: params.id, ...(await request.json() as object) }); return HttpResponse.json({ ok: true, status: "APPROVED" }); }),
    );
    return { bodies, decisions, get revoked() { return revoked; }, get revokedAll() { return revokedAll; } };
  };

  it("shows a QR for the token only (no personal details), a countdown, and sends the chosen purpose", async () => {
    const m = mount(); renderApp(<PassportPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("pp-purpose-CHECK_IN"));
    await userEvent.click(screen.getByTestId("pp-show"));
    const qr = await screen.findByTestId("pp-qr"); expect(qr).toHaveAttribute("alt", "Health Passport QR code");
    expect(screen.getByTestId("pp-countdown")).toHaveTextContent(/Refreshes in \d+ s/);
    expect(m.bodies[0]).toEqual({ purpose: "CHECK_IN" });
    expect(document.body.textContent).not.toMatch(/Amira|\+20|nationalId":/);
  });

  it("a guardian can pick a dependant: the code is issued for that dependant", async () => {
    const m = mount(); renderApp(<PassportPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("pp-who-m1"));
    await userEvent.click(screen.getByTestId("pp-show")); await screen.findByTestId("pp-qr");
    expect(m.bodies[m.bodies.length - 1]).toEqual({ purpose: "IDENTITY_SHARE", dependantId: "m1" });
  });

  it("lists who may see which fields, revokes a share, and lists history", async () => {
    const m = mount(); renderApp(<PassportPage />, { lang: "en" });
    const g = await screen.findByTestId("pp-grant");
    expect(g).toHaveTextContent("Alpha Clinic"); expect(g).toHaveTextContent("Name · Date of birth");
    await userEvent.click(within(g).getByTestId("pp-revoke"));
    await waitFor(() => expect(m.revoked).toBe("g1"));
    expect(within(screen.getByTestId("pp-history")).getByText(/You approved/)).toBeInTheDocument();
  });

  it("shows a pending request with exactly the requested fields; approve and deny send the decision", async () => {
    const m = mount(); renderApp(<PassportPage />, { lang: "en" });
    const a = await screen.findByTestId("pp-approval");
    expect(a).toHaveTextContent("Beta Lab");
    expect([...a.querySelectorAll("li")].map((li) => li.getAttribute("data-field"))).toEqual(["name", "phone", "nationalIdLast4"]);
    await userEvent.click(within(a).getByTestId("pp-approve"));
    await waitFor(() => expect(m.decisions).toEqual([{ id: "ap1", decision: "approve" }]));
    await userEvent.click(within(a).getByTestId("pp-deny"));
    await waitFor(() => expect(m.decisions[1]).toEqual({ id: "ap1", decision: "deny" }));
  });

  it("lost device: revoke-all asks first, then cancels every code and hides the QR", async () => {
    const m = mount(); renderApp(<PassportPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("pp-show")); await screen.findByTestId("pp-qr");
    const orig = window.confirm; window.confirm = () => true;
    try { await userEvent.click(screen.getByTestId("pp-revoke-all")); } finally { window.confirm = orig; }
    await waitFor(() => expect(m.revokedAll).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("pp-qr")).toBeNull());
    expect(await screen.findByTestId("pp-notice")).toHaveTextContent("All unused codes were cancelled.");
  });

  it("flag OFF: the page shows the unavailable state, not an error", async () => {
    server.use(http.get(`${BASE}/shares`, () => HttpResponse.json({ code: "FEATURE_DISABLED", key: "kiorly.health_passport", scope: "GLOBAL" }, { status: 403 })), http.get(`${BASE}/pending-approvals`, () => HttpResponse.json({ code: "FEATURE_DISABLED", key: "kiorly.health_passport", scope: "GLOBAL" }, { status: 403 })));
    renderApp(<PassportPage />, { lang: "en" });
    await waitFor(() => expect(screen.queryByTestId("pp-show")).toBeNull());
    expect(document.body.textContent).toMatch(/not available|unavailable/i);
  });

  it("Arabic renders RTL, light content passes axe", async () => {
    mount(); renderApp(<PassportPage />, { lang: "ar" });
    await screen.findByTestId("pp-grant");
    expect(document.documentElement.dir).toBe("rtl");
    expect(screen.getByRole("heading", { name: "جوازك الصحي" })).toBeInTheDocument();
    expect(await violations()).toEqual([]);
  });
});
