import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import PatientAppGrowthPage from "@/pages/growth/GrowthPatientAppPage";
import i18nJson from "@/i18n/growth.patientApp.json";
import fr from "@/i18n/fr/growth.patientApp.json";
import es from "@/i18n/es/growth.patientApp.json";

const V = "/api/v1/admin/passport-v3/app-growth/view";
const flat = (o: unknown, p = ""): string[] => (o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k)) : [p]);
const metric = (id: string, o: Record<string, unknown> = {}) => ({ id, label: id, unit: "ACCOUNTS", value: 120, status: "MEASURED", formula: `formula of ${id}`, ...o });
const body = (o: Record<string, unknown> = {}) => ({
  view: "COMMERCIAL", label: "COMMERCIAL", dictionaryVersion: "app-growth/1", window: { from: "2026-12-01T00:00:00Z", to: "2026-12-31T00:00:00Z" }, minCell: 10, forecastsIncluded: false, market: "EG",
  attribution: { confidence: "PARTIAL", deterministicRoutesOnly: true, attributedFirstOpens: 60, unattributedFirstOpens: 20, note: "n" },
  funnel: [{ key: "store_click_visitors", value: 120, suppressed: false }, { key: "first_open_installations", value: null, suppressed: true }],
  metrics: [metric("web_to_app_conversion", { unit: "RATE", value: 0.5, numerator: 60, denominator: 120, ci95: { low: 0.41, high: 0.59 } }), metric("passport_activations", { value: null, status: "SUPPRESSED", reason: "Fewer than 10" }),
    metric("installations_from_historic_downloads", { value: null, status: "UNAVAILABLE", reason: "never derived" })],
  comparator: { treated: 4, holdout: 2, treatedActivated: 1, holdoutActivated: 0, state: "UNAVAILABLE" }, exclusions: { synthetic: 25, staff: 5, duplicates: 3, cancelledBookings: 4, consentDropped: 2 }, definitions: [], ...o,
});

describe("patient app growth i18n", () => {
  it("four languages carry the same keys", () => {
    const en = flat(i18nJson.en).sort();
    expect(flat(i18nJson.ar).sort()).toEqual(en); expect(flat(fr).sort()).toEqual(en); expect(flat(es).sort()).toEqual(en);
  });
});

describe("Patient App & Marketplace Growth view (V3 g5 s11)", () => {
  it("shows rates with intervals, hides small cells, marks unavailable, states exclusions and confidence, and never shows a forecast", async () => {
    server.use(http.get(V, () => HttpResponse.json(body())));
    renderOps(<PatientAppGrowthPage />, { route: "/growth/patient-app" });
    expect(await screen.findByTestId("pag-web_to_app_conversion")).toHaveTextContent("50");
    expect(screen.getByTestId("pag-passport_activations")).toHaveTextContent("Hidden (fewer than 10)");
    expect(screen.getByTestId("pag-installations_from_historic_downloads")).toHaveTextContent("Unavailable");
    expect(screen.getByTestId("pag-step-first_open_installations")).toHaveTextContent("Hidden (fewer than 10)");
    expect(screen.getByTestId("pag-step-store_click_visitors")).toHaveTextContent("120");
    expect(screen.getByTestId("pag-confidence")).toHaveTextContent(/Partial/);
    expect(screen.getByTestId("pag-exclusions")).toHaveTextContent("25"); expect(screen.getByTestId("pag-comparator")).toHaveTextContent(/No defensible comparator/);
    expect(screen.getByTestId("pag-footer")).toHaveTextContent(/No forecast/);
    expect(document.body.textContent).not.toMatch(/@|sub_|kx_/);
  });
  it("the synthetic view is labelled not commercial", async () => {
    server.use(http.get(V, ({ request }) => HttpResponse.json(body(new URL(request.url).searchParams.get("view") === "TEST_SYNTHETIC" ? { view: "TEST_SYNTHETIC", label: "TEST_SYNTHETIC_NOT_COMMERCIAL" } : {}))));
    renderOps(<PatientAppGrowthPage />, { route: "/growth/patient-app" });
    await screen.findByTestId("pag-metrics");
    await userEvent.selectOptions(screen.getByTestId("pag-view"), "TEST_SYNTHETIC");
    expect(await screen.findByTestId("pag-test-label")).toHaveTextContent(/not commercial/);
  });
  it("a switched-off environment is explained, not shown as an error", async () => {
    server.use(http.get(V, () => HttpResponse.json({ code: "FEATURE_DISABLED" }, { status: 403 })));
    renderOps(<PatientAppGrowthPage />, { route: "/growth/patient-app" });
    expect(await screen.findByTestId("pag-disabled")).toHaveTextContent(/not enabled/);
  });
  it("renders in Arabic", async () => {
    server.use(http.get(V, () => HttpResponse.json(body())));
    renderOps(<PatientAppGrowthPage />, { route: "/growth/patient-app", lang: "ar" });
    expect(await screen.findByTestId("pag-confidence")).toHaveTextContent("جزئية");
    expect(screen.getByTestId("pag-passport_activations")).toHaveTextContent("مخفي");
  });
});
