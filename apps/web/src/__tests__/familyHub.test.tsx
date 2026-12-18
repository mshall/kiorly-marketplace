import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import FamilyHubPage from "@/features/family-hub/FamilyHubPage";
import { clearFamilyCaches, enqueueFamilyAction, queuedActions, recheckFamilyQueue } from "@/features/family-hub/familyHubCache";
import { FAMILY_HUB_TEXT, flatKeys } from "@/features/family-hub/familyHubText";

const B = "/api/v1/me/family-hub";
const person = (o: Record<string, unknown>) => ({ relation: "SELF", permissions: ["VIEW", "BOOK", "PAY", "RESHARE"], limits: [], verified: true, expiresAt: null, stamp: "s1", label: { name: "", nameAr: null }, ...o });
const SELF = person({ key: "self" });
const KID = person({ key: "dep:kid", relation: "GUARDIAN", stamp: "k1", label: { name: "Synthetic Child", nameAr: "طفل تجريبي" } });
const PAYER = person({ key: "dep:niece", relation: "PAYER", permissions: ["PAY"], limits: ["NO_CLINICAL_ACCESS"], stamp: "p1", label: { name: "Synthetic Niece", nameAr: null } });
const view = (people: unknown[], o: Record<string, unknown> = {}) => HttpResponse.json({ people, items: [], conflicts: [], delegationRequests: [], activeSubject: null, generatedAt: "2027-03-01T10:00:00Z", totals: { upcomingAppointments: 0, documents: 0, paymentsOutstanding: 0, reminders: 0, insuranceExpiring: 0 }, ...o });
const item = (o: Record<string, unknown>) => ({ endsAt: null, title: null, facilityRef: null, amountMinor: null, currency: null, status: "CONFIRMED", ...o });

beforeEach(() => { try { sessionStorage.clear(); localStorage.clear(); } catch { /* */ } });

describe("family hub wording", () => {
  it("Arabic, English, French and Spanish carry the same keys and placeholders", () => {
    const en = flatKeys(FAMILY_HUB_TEXT.en).sort();
    for (const l of ["ar", "fr", "es"] as const) expect(flatKeys(FAMILY_HUB_TEXT[l]).sort()).toEqual(en);
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    const get = (o: unknown, k: string) => k.split(".").reduce((x, p) => (x as Record<string, unknown>)[p], o) as string;
    for (const k of en) for (const l of ["ar", "fr", "es"] as const) expect(ph(get(FAMILY_HUB_TEXT[l], k))).toBe(ph(get(FAMILY_HUB_TEXT.en, k)));
  });
  it("never names a condition, a medicine or a test", () => { expect(JSON.stringify(FAMILY_HUB_TEXT.en)).not.toMatch(/diagnos|symptom|cancer|diabet|antibiotic/i); });
});

describe("FamilyHubPage", () => {
  it("answers calmly when the hub is off", async () => {
    server.use(http.get(`${B}/overview`, () => HttpResponse.json({ code: "FEATURE_DISABLED", key: "kiorly.family_hub" }, { status: 403 })));
    renderApp(<FamilyHubPage />, { lang: "en" });
    expect(await screen.findByTestId("fh-off")).toBeTruthy();
  });

  it("shows the active subject prominently, with separate permissions, and names a payer's limit", async () => {
    server.use(http.get(`${B}/overview`, () => view([SELF, PAYER])));
    renderApp(<FamilyHubPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("fh-person-dep:niece"));
    const banner = await screen.findByTestId("fh-active-subject");
    expect(banner.textContent).toContain("Synthetic Niece");
    expect(banner.textContent).toContain("payer");
    expect(within(banner).getByTestId("fh-limit-NO_CLINICAL_ACCESS")).toBeTruthy();
    expect(banner.textContent).toContain("Pay");
    expect(banner.textContent).not.toContain("View");
  });

  it("with two people on one phone, add/upload/share/pay refuse to guess: the subject must be chosen first", async () => {
    server.use(http.get(`${B}/overview`, () => view([SELF, KID])));
    renderApp(<FamilyHubPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("fh-action-pay"));
    expect((await screen.findByTestId("fh-action-error")).textContent).toMatch(/choose who this is for/i);
  });

  it("names the person in a confirmation after the server re-checked the permission, and the link carries the person", async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.get(`${B}/overview`, () => view([SELF, KID])),
      http.post(`${B}/preflight`, async ({ request }) => { body = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ allowed: true, subject: { key: "dep:kid", relation: "GUARDIAN", label: { name: "Synthetic Child", nameAr: null } }, stamp: "k1" }); }),
    );
    renderApp(<FamilyHubPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("fh-person-dep:kid"));
    await userEvent.click(await screen.findByTestId("fh-action-pay"));
    const dlg = await screen.findByTestId("fh-confirm");
    expect(body).toMatchObject({ person: "dep:kid", permission: "PAY", stamp: "k1" });
    expect(within(dlg).getByTestId("fh-confirm-body").textContent).toContain("Synthetic Child");
    expect(within(dlg).getByTestId("fh-confirm-go").getAttribute("href")).toContain("person=dep%3Akid");
  });

  it("when authority changed since the page loaded (409), caches are cleared, the person is left and the user is told once", async () => {
    server.use(
      http.get(`${B}/overview`, () => view([SELF, KID])),
      http.post(`${B}/preflight`, () => HttpResponse.json({ code: "AUTHORITY_CHANGED", clearCaches: true }, { status: 409 })),
    );
    renderApp(<FamilyHubPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("fh-person-dep:kid"));
    await userEvent.click(await screen.findByTestId("fh-action-pay"));
    expect((await screen.findByTestId("fh-notice")).textContent).toMatch(/access changed/i);
    expect(sessionStorage.getItem("kx-fh-subject")).toBeNull();
    expect(screen.queryByTestId("fh-confirm")).toBeNull();
  });

  it("a person who is no longer reachable looks like a person who never existed (404) and is dropped from the screen", async () => {
    sessionStorage.setItem("kx-fh-subject", "dep:gone");
    server.use(http.get(`${B}/overview`, ({ request }) => new URL(request.url).searchParams.get("person") ? HttpResponse.json({ code: "PERSON_NOT_AVAILABLE" }, { status: 404 }) : view([SELF])));
    renderApp(<FamilyHubPage />, { lang: "en" });
    expect((await screen.findByTestId("fh-notice")).textContent).toMatch(/access changed/i);
    await waitFor(() => expect(sessionStorage.getItem("kx-fh-subject")).toBeNull());
  });

  it("shows clashes between people the caller can reach, and every row names its person when there are several", async () => {
    server.use(http.get(`${B}/overview`, () => view([SELF, KID], {
      items: [item({ id: "a", kind: "APPOINTMENT", person: "self", at: "2027-03-02T10:00:00Z", endsAt: "2027-03-02T11:00:00Z" }), item({ id: "b", kind: "APPOINTMENT", person: "dep:kid", at: "2027-03-02T10:30:00Z", endsAt: "2027-03-02T11:30:00Z" })],
      conflicts: [{ a: "a", b: "b", samePerson: false, overlapMinutes: 30 }],
    })));
    renderApp(<FamilyHubPage />, { lang: "en" });
    expect((await screen.findByTestId("fh-conflicts")).textContent).toContain("Synthetic Child");
    const rows = within(screen.getByTestId("fh-section-appt")).getAllByTestId("fh-row");
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => r.textContent?.includes("Synthetic Child"))).toBe(true);
  });

  it("renders in Arabic with the Arabic name of a dependant", async () => {
    server.use(http.get(`${B}/overview`, () => view([SELF, KID])));
    renderApp(<FamilyHubPage />, { lang: "ar" });
    await userEvent.click(await screen.findByTestId("fh-person-dep:kid"));
    expect((await screen.findByTestId("fh-active-subject")).textContent).toContain("طفل تجريبي");
    expect(screen.getByText(FAMILY_HUB_TEXT.ar.title)).toBeTruthy();
  });
});

describe("queued actions and caches", () => {
  it("a denied queued action is removed and its person's caches are cleared; an allowed one stays", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["family-hub", "overview", "dep:kid"], { secret: true });
    sessionStorage.setItem("kx-fh-subject", "dep:kid");
    enqueueFamilyAction({ id: "q1", person: "dep:kid", permission: "PAY", stamp: "k1" });
    enqueueFamilyAction({ id: "q2", person: "self", permission: "BOOK" });
    server.use(http.post(`${B}/recheck`, () => HttpResponse.json({ results: [{ id: "q1", allowed: false, code: "PERSON_NOT_AVAILABLE", clearCaches: true }, { id: "q2", allowed: true, code: "OK", clearCaches: false }], stampNow: {} })));
    const r = await recheckFamilyQueue(qc);
    expect(r).toEqual({ changed: ["dep:kid"], remaining: 1 });
    expect(queuedActions().map((x) => x.id)).toEqual(["q2"]);
    expect(qc.getQueryData(["family-hub", "overview", "dep:kid"])).toBeUndefined();
    expect(sessionStorage.getItem("kx-fh-subject")).toBeNull();
  });

  it("revocation while a file is open: the open person fails the recheck and everything held for them is cleared", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["family-hub", "overview", "grant:g1"], { items: [1] });
    server.use(http.post(`${B}/recheck`, () => HttpResponse.json({ results: [{ id: "open-file", allowed: false, code: "PERSON_NOT_AVAILABLE", clearCaches: true }], stampNow: {} })));
    const r = await recheckFamilyQueue(qc, { person: "grant:g1", stamp: "x" });
    expect(r.changed).toEqual(["grant:g1"]);
    expect(qc.getQueryData(["family-hub", "overview", "grant:g1"])).toBeUndefined();
  });

  it("makes no request when nothing is queued and no file is open", async () => {
    let hit = 0;
    server.use(http.post(`${B}/recheck`, () => { hit += 1; return HttpResponse.json({ results: [], stampNow: {} }); }));
    expect(await recheckFamilyQueue(new QueryClient())).toEqual({ changed: [], remaining: 0 });
    expect(hit).toBe(0);
  });

  it("clearing everything empties the queue", () => {
    enqueueFamilyAction({ id: "q1", person: "dep:kid", permission: "PAY" });
    clearFamilyCaches(new QueryClient());
    expect(queuedActions()).toEqual([]);
  });
});
