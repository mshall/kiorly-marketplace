import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import { careErrorKey, fieldError, formComplete, sessionsText, toPickerDays, adherenceTone, type CareSlots } from "@/api/care";
import CareHubPage from "@/pages/CareHubPage";
import CareBookPage from "@/pages/CareBookPage";
import CareFormPage from "@/pages/CareFormPage";
import CareFamilyPage from "@/pages/CareFamilyPage";

const B = "/api/v1/me/care";
const PID = "vp1.physio";
const at = (d: number, h: number) => new Date(Date.UTC(2030, 0, 10 + d, h)).toISOString();
const booking = (o: Record<string, unknown> = {}) => ({ id: "kx_vb_1", providerId: PID, product: "PHYSIO", providerName: "Demo Physio", serviceRef: "physio-clinic", serviceName: "Session", startsAt: at(1, 8), endsAt: at(1, 9), status: "CONFIRMED", holdExpiresAt: null, bookingRef: "mb_1", deposit: null, ...o });
const estimate = { currency: "EGP", totalMinor: 400000, patientShareMinor: 400000, lines: [{ code: "PT", label: "Session", quantity: 10, unitMinor: 40000 }] };
const plan = (o: Record<string, unknown> = {}) => ({ planRef: "pl1", version: 2, kind: "TREATMENT", title: "Back plan", state: "PRESENTED", phases: [{ phase: 1, title: "A", items: [{ ref: "a", label: "Session", sessionsPlanned: 10, sessionsDone: 4, status: "IN_PROGRESS" }] }], estimate, estimateSha256: "a".repeat(64), acceptanceWording: { status: "APPROVED", text: "I accept the plan." }, sessions: { done: 4, planned: 10, left: 6 }, acceptable: "OK", ...o });
const programme = { programmeRef: "hep1", title: "Home exercises", date: "2030-01-10", today: [{ exercise: { ref: "ex1", name: "Bridge", sets: 2, reps: 10, perDay: 2 }, due: 2, done: 0 }], adherence: { rate: 40, due: 10, done: 4, byDay: [{ date: "2030-01-10", due: 2, done: 0 }] } };
function hub(o: { plans?: unknown[]; forms?: unknown[]; off?: boolean } = {}) {
  server.use(
    http.get(`${B}/bookings`, () => HttpResponse.json({ items: [booking()] })),
    http.get(`${B}/forms`, () => HttpResponse.json({ items: o.off ? [{ providerId: PID, product: "PHYSIO", providerName: "Demo Physio", unavailable: "FEATURE_DISABLED" }] : [{ providerId: PID, product: "PHYSIO", providerName: "Demo Physio", forms: o.forms ?? [{ templateRef: "pain-nrs", version: 1, kind: "OUTCOME", title: "Pain score", reason: "OUTCOME_CHECK", lastSubmittedAt: at(-2, 8), trend: { points: [{ at: at(-9, 8), score: 14, max: 20 }, { at: at(-2, 8), score: 5, max: 20 }], change: -9, improved: true } }] }] })),
    http.get(`${B}/plans`, () => HttpResponse.json({ items: [{ providerId: PID, product: "PHYSIO", providerName: "Demo Physio", plans: o.plans ?? [plan()] }] })),
    http.get(`${B}/programmes`, () => HttpResponse.json({ items: [{ providerId: PID, product: "PHYSIO", providerName: "Demo Physio", programmes: [programme] }] })),
  );
}

describe("care helpers", () => {
  it("maps provider days to the slot picker, errors to messages, answers to field errors", () => {
    const s: CareSlots = { timezone: "Africa/Cairo", service: { serviceRef: "x", name: "x", durationMinutes: 30, atHome: false, priceMinor: null, currency: "EGP", depositMinor: null }, days: [{ date: "2030-01-11", slots: [{ startsAt: at(1, 8), endsAt: at(1, 9) }] }, { date: "2030-01-12", slots: [] }] };
    expect(toPickerDays(s)).toEqual([["2030-01-11", [{ slotId: at(1, 8), startsAt: at(1, 8), endsAt: at(1, 9), visitTypeId: "x" }]]]);
    expect(toPickerDays(undefined)).toEqual([]);
    expect(["FEATURE_DISABLED", "VERTICAL_UNAVAILABLE", "SLOT_UNAVAILABLE", "HOLD_EXPIRED", "PLAN_CHANGED", "NOT_GUARDIAN", "X"].map(careErrorKey)).toEqual(["OFF", "DOWN", "TAKEN", "EXPIRED", "CHANGED", "GUARDIAN", "GENERIC"]);
    const f = { key: "n", kind: "SCALE" as const, label: "n", min: 0, max: 10, required: true };
    expect([fieldError(f, undefined), fieldError(f, 11), fieldError(f, 3)]).toEqual(["REQUIRED", "RANGE", null]);
    expect(formComplete({ fields: [f], requiresSignature: true }, { n: 3 }, "A")).toBe(false);
    expect(formComplete({ fields: [f], requiresSignature: true }, { n: 3 }, "Amira")).toBe(true);
    expect(sessionsText({ done: 4, planned: 10, left: 6 })).toEqual({ left: 6, planned: 10, pct: 40 });
    expect(sessionsText({ done: 0, planned: 0, left: 0 })).toBeNull();
    expect([adherenceTone(null), adherenceTone(90), adherenceTone(60), adherenceTone(10)]).toEqual(["neutral", "success", "warning", "danger"]);
  });
});

describe("My care hub", () => {
  beforeEach(() => hub());
  it("shows the products to book, what is coming up, forms with the score trend, plans with sessions left, and today's exercises", async () => {
    renderApp(<CareHubPage />, { lang: "en" });
    expect(await screen.findByTestId("care-booking")).toHaveTextContent("Demo Physio");
    expect(screen.getByTestId("care-book-DENTAL")).toHaveAttribute("href", "/care/book/DENTAL");
    expect(await screen.findByTestId("care-score-change")).toHaveTextContent("9 points better");
    expect(screen.getByTestId("care-score-chart")).toBeInTheDocument();
    expect(await screen.findByTestId("care-plan-sessions")).toHaveTextContent("6 of 10 sessions left");
    expect(await screen.findByTestId("care-exercise-done")).toHaveTextContent("Done 0 of 2");
    expect(screen.getByTestId("care-adherence")).toHaveTextContent("40%");
  });
  it("accepts a plan with the version and estimate digest that were shown", async () => {
    let body: unknown;
    server.use(http.post(`${B}/providers/:pid/plans/:ref/acceptance`, async ({ request }) => { body = await request.json(); return HttpResponse.json({ acceptedAt: at(0, 9) }); }));
    renderApp(<CareHubPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("care-plan-accept"));
    expect(screen.getByTestId("care-accept-wording")).toHaveTextContent("I accept the plan.");
    await userEvent.click(screen.getByTestId("care-accept-confirm"));
    await waitFor(() => expect(body).toEqual({ planVersion: 2, estimateSha256: "a".repeat(64) }));
  });
  it("a changed plan is refused with the reason; a plan the provider keeps for in-person acceptance says so", async () => {
    server.use(http.post(`${B}/providers/:pid/plans/:ref/acceptance`, () => HttpResponse.json({ code: "PLAN_CHANGED", message: "x" }, { status: 409 })));
    renderApp(<CareHubPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("care-plan-accept"));
    await userEvent.click(screen.getByTestId("care-accept-confirm"));
    expect(await screen.findByTestId("care-error")).toHaveTextContent("Something changed");
  });
  it("in-person plans show why; a provider that switched forms off is named, not an error page", async () => {
    hub({ plans: [plan({ acceptable: "WORDING_NOT_APPROVED" })], off: true });
    renderApp(<CareHubPage />, { lang: "en" });
    expect(await screen.findByTestId("care-plan-why")).toHaveTextContent("accepted in person");
    expect(screen.queryByTestId("care-plan-accept")).toBeNull();
    expect(await screen.findByTestId("care-provider-unavailable")).toHaveTextContent("Not offered here right now.");
  });
  it("ticks an exercise round with a request key", async () => {
    let key = "";
    server.use(http.post(`${B}/providers/:pid/programmes/:ref/ticks`, async ({ request }) => { key = request.headers.get("idempotency-key") ?? ""; return HttpResponse.json({ today: programme.today, adherence: programme.adherence }); }));
    renderApp(<CareHubPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("care-exercise-tick"));
    await waitFor(() => expect(key).toMatch(/^kx-/));
  });
  it("renders in Arabic", async () => {
    renderApp(<CareHubPage />, { lang: "ar" });
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("رعايتي");
    expect(await screen.findByTestId("care-plan-sessions")).toHaveTextContent("متبقٍ 6 من 10");
  });
});

describe("Book online", () => {
  const page = (lang: "en" | "ar" = "en", route = "/care/book/PHYSIO") => renderApp(<Routes><Route path="/care/book/:product" element={<CareBookPage />} /><Route path="*" element={<p>other</p>} /></Routes>, { lang, route });
  beforeEach(() => server.use(
    http.get(`${B}/providers`, () => HttpResponse.json({ items: [{ providerId: PID, product: "PHYSIO", name: "Demo Physio", homeVisits: true, timezone: "Africa/Cairo" }] })),
    http.get(`${B}/providers/:pid/services`, () => HttpResponse.json({ items: [{ serviceRef: "physio-home", name: "Session at home", durationMinutes: 60, atHome: true, priceMinor: 65000, currency: "EGP", depositMinor: 15000 }] })),
    http.get(`${B}/providers/:pid/slots`, () => HttpResponse.json({ timezone: "Africa/Cairo", service: { serviceRef: "physio-home" }, days: [{ date: "2030-01-11", slots: [{ startsAt: at(1, 8), endsAt: at(1, 9) }] }] })),
  ));
  it("provider (pre-selected when only one), service, time; holds with a key; confirms; the deposit is recorded, not charged", async () => {
    let holdKey = ""; let holdBody: Record<string, unknown> = {};
    server.use(
      http.post(`${B}/holds`, async ({ request }) => { holdKey = request.headers.get("idempotency-key") ?? ""; holdBody = await request.json() as Record<string, unknown>; return HttpResponse.json(booking({ status: "HELD", holdExpiresAt: new Date(Date.now() + 600_000).toISOString(), deposit: { amountMinor: 15000, currency: "EGP", charged: false } }), { status: 201 }); }),
      http.post(`${B}/bookings/:id/confirm`, () => HttpResponse.json(booking({ deposit: { amountMinor: 15000, currency: "EGP", charged: false } }))),
    );
    page();
    await userEvent.click(await screen.findByTestId("care-service"));
    await userEvent.click(await screen.findByTestId("next-available"));
    await userEvent.click(screen.getByTestId("care-hold"));
    expect(await screen.findByTestId("care-held")).toBeInTheDocument();
    expect(holdKey).toMatch(/^kx-/);
    expect(holdBody).toMatchObject({ providerId: PID, serviceRef: "physio-home", startsAt: at(1, 8) });
    expect(screen.getByTestId("hold-countdown")).toBeInTheDocument();
    expect(screen.getByTestId("care-deposit-note")).toHaveTextContent("not charged");
    await userEvent.click(screen.getByTestId("care-confirm"));
    expect(await screen.findByTestId("care-confirmed")).toHaveTextContent("Booked");
  });
  it("a time taken meanwhile says so and the times reload; Kiorly gate off says not offered", async () => {
    server.use(http.post(`${B}/holds`, () => HttpResponse.json({ code: "SLOT_UNAVAILABLE", message: "x" }, { status: 409 })));
    page();
    await userEvent.click(await screen.findByTestId("care-service"));
    await userEvent.click(await screen.findByTestId("next-available"));
    await userEvent.click(screen.getByTestId("care-hold"));
    expect(await screen.findByTestId("care-hold-error")).toHaveTextContent("just taken");
    server.use(http.get(`${B}/providers`, () => HttpResponse.json({ code: "FEATURE_DISABLED", key: "kiorex.home_visits", message: "off" }, { status: 403 })));
    page("en", "/care/book/NURSE");
    expect(await screen.findAllByTestId("care-error")).not.toHaveLength(0);
  });
  it("an unknown product is the not-found page", async () => {
    page("en", "/care/book/PHARMACY");
    expect(screen.queryByTestId("care-book")).toBeNull();
  });
});

describe("Form", () => {
  const page = () => renderApp(<Routes><Route path="/care/forms/:providerId/:templateRef" element={<CareFormPage />} /></Routes>, { lang: "en", route: `/care/forms/${PID}/pain-nrs` });
  it("scale questions, required answers shown next to the field, then the provider's score", async () => {
    let sent: Record<string, unknown> = {};
    server.use(
      http.get(`${B}/providers/:pid/forms/:ref`, () => HttpResponse.json({ templateRef: "pain-nrs", version: 1, kind: "OUTCOME", title: "Pain score", requiresSignature: false, fields: [{ key: "now", kind: "SCALE", label: "Pain now", min: 0, max: 10, required: true }, { key: "worse", kind: "BOOLEAN", label: "Worse at night?" }] })),
      http.post(`${B}/providers/:pid/forms/:ref/submissions`, async ({ request }) => { sent = await request.json() as Record<string, unknown>; return HttpResponse.json({ submissionId: "s1", answersSha256: "f".repeat(64), score: { at: at(0, 8), score: 4, max: 10 } }, { status: 201 }); }),
    );
    page();
    await userEvent.click(await screen.findByTestId("care-form-submit"));
    expect(await screen.findByText("Required")).toBeInTheDocument();
    await userEvent.click(within(screen.getByTestId("care-field-now")).getByRole("radio", { name: "4" }));
    await userEvent.click(screen.getByTestId("care-form-submit"));
    expect(await screen.findByTestId("care-form-score")).toHaveTextContent("4 of 10");
    expect(sent).toEqual({ version: 1, answers: { now: 4 } });
  });
  it("a consent form needs the typed name; the server's answer error points at the field", async () => {
    server.use(
      http.get(`${B}/providers/:pid/forms/:ref`, () => HttpResponse.json({ templateRef: "c", version: 1, kind: "CONSENT", title: "Consent", requiresSignature: true, fields: [{ key: "agree", kind: "BOOLEAN", label: "I agree", required: true }, { key: "signature", kind: "SIGNATURE", label: "Type your full name", required: true }] })),
      http.post(`${B}/providers/:pid/forms/:ref/submissions`, () => HttpResponse.json({ code: "ANSWER_INVALID", message: "x", field: "agree", reason: "TYPE" }, { status: 400 })),
    );
    page();
    await userEvent.click(within(await screen.findByTestId("care-field-agree")).getByRole("radio", { name: "Yes" }));
    await userEvent.type(screen.getByTestId("care-field-signature"), "Amira Test");
    await userEvent.click(screen.getByTestId("care-form-submit"));
    expect(await screen.findByTestId("care-form-field-error")).toHaveTextContent("I agree");
  });
});

describe("Family access", () => {
  it("invites by phone with a duration, accepts an invitation and opens the family view", async () => {
    let invite: unknown;
    let grants = { given: [], received: [{ id: "g1", ownerName: "Father", ownerNameAr: null, scope: "VIEW", status: "PENDING", expiresAt: at(30, 0) }] };
    server.use(
      http.get(`${B}/family`, () => HttpResponse.json(grants)),
      http.post(`${B}/family`, async ({ request }) => { invite = await request.json(); return HttpResponse.json({ status: "INVITED", memberPhoneMasked: "+201****02" }, { status: 201 }); }),
      http.post(`${B}/family/:id/accept`, () => { grants = { ...grants, received: [{ ...grants.received[0]!, status: "ACTIVE" }] }; return HttpResponse.json({ status: "ACTIVE" }); }),
      http.get(`${B}/family/:id/view`, () => HttpResponse.json({ owner: { name: "Father", nameAr: null }, scope: "VIEW", expiresAt: at(30, 0), items: [{ providerId: "vp1.n", product: "NURSE", providerName: "Agency", schedule: [{ ref: "v1", startsAt: at(1, 8), endsAt: at(1, 9), state: "CONFIRMED" }], carePlan: { title: "Wound care", goals: ["Closed in two weeks"] }, visitSummaries: [], invoices: [{ invoiceRef: "i1", totalMinor: 50000, balanceMinor: 50000, currency: "EGP" }] }] })),
    );
    renderApp(<CareFamilyPage />, { lang: "en" });
    await userEvent.type(await screen.findByTestId("care-family-phone"), "+20 100 000 0002");
    await userEvent.click(screen.getByRole("radio", { name: "30 days" }));
    await userEvent.click(screen.getByTestId("care-family-send"));
    expect(await screen.findByTestId("care-family-invited")).toHaveTextContent("+201****02");
    expect(invite).toEqual({ phone: "+201000000002", days: 30 });
    await userEvent.click(await screen.findByTestId("care-family-accept"));
    await userEvent.click(await screen.findByTestId("care-family-view-open"));
    const v = await screen.findByTestId("care-family-view");
    expect(v).toHaveTextContent("Father's care");
    expect(v).toHaveTextContent("Wound care");
    expect(within(v).getByTestId("care-fv-invoice")).toHaveTextContent("500");
  });
});

import SurveyPage from "@/pages/SurveyPage";
describe("Survey page (contracts 1.63.0)", () => {
  // the legacy 0-10 page is what survey links show while the patient feedback engine (1.64.0) is OFF
  beforeEach(() => { localStorage.setItem("kx-mock-flags-off", "kiorex.patient_feedback"); });
  afterEach(() => { localStorage.removeItem("kx-mock-flags-off"); });
  const page = (lang: "en" | "ar" = "en") => renderApp(<Routes><Route path="/survey/:token" element={<SurveyPage />} /></Routes>, { lang, route: "/survey/sv1token" });
  it("shows the organisation, needs a score, sends score and comment, thanks the patient", async () => {
    let body: unknown;
    server.use(
      http.get("/api/v1/surveys/:token", () => HttpResponse.json({ orgName: "Demo Pharmacy", product: "PHARMACY", locale: "en", answered: false, expiresAt: at(9, 0) })),
      http.post("/api/v1/surveys/:token", async ({ request }) => { body = await request.json(); return HttpResponse.json({ status: "RECORDED" }, { status: 201 }); }),
    );
    page();
    expect(await screen.findByText(/recommend Demo Pharmacy/)).toBeInTheDocument();
    expect(screen.getByTestId("survey-send")).toBeDisabled();
    await userEvent.click(screen.getByTestId("survey-nps-9"));
    await userEvent.type(screen.getByTestId("survey-comment"), "Quick and kind.");
    await userEvent.click(screen.getByTestId("survey-send"));
    expect(await screen.findByTestId("survey-thanks")).toHaveTextContent("Your answer was sent");
    expect(body).toEqual({ nps: 9, comment: "Quick and kind." });
  });
  it("an expired link says the survey closed; an answered one says thanks; Arabic", async () => {
    server.use(http.get("/api/v1/surveys/:token", () => HttpResponse.json({ code: "SURVEY_EXPIRED", message: "x" }, { status: 410 })));
    const r = page(); expect(await screen.findByTestId("survey-error")).toHaveTextContent("closed"); r.unmount();
    server.use(http.get("/api/v1/surveys/:token", () => HttpResponse.json({ orgName: "صيدلية تجريبية", product: "PHARMACY", locale: "ar", answered: true, expiresAt: at(9, 0) })));
    page("ar"); expect(await screen.findByTestId("survey-thanks")).toHaveTextContent("تمت الإجابة");
  });
});
