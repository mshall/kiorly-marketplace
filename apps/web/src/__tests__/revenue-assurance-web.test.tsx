import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import { CaseValuePanel } from "@/pages/CaseValuePanel";
import RevenuePartnerPage from "@/pages/RevenuePartnerPage";

const flags = http.get("*/api/v1/flags/effective", () => HttpResponse.json({ flags: { "kiorly.revenue_assurance": { enabled: true } } }));
const base = "*/api/v1/revenue-assurance";

describe("revenue assurance, patient and partner screens", () => {
  it("shows the accepted package, offers services as a choice and records an optional confirmation", async () => {
    const sent: unknown[] = [];
    server.use(
      flags,
      http.get(`${base}/my/cases/c1/journey`, () => HttpResponse.json({ coordinatorAssigned: true, confirmationRecorded: false, travel: [], services: ["records", "account/insurance"], package: { currency: "EGP", patientPayableMinor: 500000, lines: [{ item: "hotel", kind: "HOTEL", quantity: 3, inclusion: "EXCLUDED" }] } })),
      http.post(`${base}/my/cases/c1/confirmation`, async ({ request }) => { sent.push(await request.json()); return HttpResponse.json({ recorded: true }, { status: 201 }); }),
    );
    renderApp(<CaseValuePanel caseId="c1" />, { lang: "en" });
    expect(await screen.findByTestId("surgical-value")).toHaveTextContent("5000.00 EGP");
    expect(screen.getByTestId("surgical-value")).toHaveTextContent("hotel × 3 · not included");
    expect(screen.getByRole("link", { name: "Insurance" })).toHaveAttribute("href", "/account/insurance");
    await userEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(await screen.findByText("Thank you, your answer is recorded.")).toBeInTheDocument();
    expect(sent).toEqual([{ category: "PROCEDURE_COMPLETED", provided: true, needsAssistance: false }]);
  });

  it("lets an agency see its command centre and offers payment only on a fee it owes", async () => {
    let paid = 0;
    let simulated: unknown;
    const run = { servedCases: 1, unservedCases: 0, revenueMinor: 0, variableCostMinor: 0, coordinatorCostMinor: 0, contributionMinor: 0 };
    server.use(
      flags,
      http.post(`${base}/agency/ag_1/twin`, async ({ request }) => { simulated = await request.json(); return HttpResponse.json({ currency: "EGP", contributionDeltaMinor: -400, baseline: run, scenario: run }, { status: 201 }); }),
      http.get(`${base}/partner/ag_1/overview`, () => HttpResponse.json({ partyRef: "ag_1", kind: "AGENCY", cases: [{ caseId: "c1", externalRef: "RA-1" }], disputes: [], fees: [
        { id: "f1", caseId: "c1", payerPartyRef: "ag_1", providerPartyRef: "KIOREX", currency: "EGP", amountMinor: 5000, collectedMinor: 0, state: "INVOICED" },
        { id: "f2", caseId: "c1", payerPartyRef: "fac_a", providerPartyRef: "ag_1", currency: "EGP", amountMinor: 900, collectedMinor: 0, state: "INVOICED" },
      ] })),
      http.get(`${base}/partner/ag_1/statements`, () => HttpResponse.json([])),
      http.get(`${base}/agency/ag_1/command-center`, () => HttpResponse.json({ leads: 1, activeCases: 1, conversionBps: null, operationalExceptions: 0, money: [] })),
      http.get(`${base}/agency/ag_1/actions`, () => HttpResponse.json([])),
      http.post(`${base}/partner/ag_1/fees/f1/checkout`, () => { paid += 1; return HttpResponse.json({ checkoutUrl: null }, { status: 201 }); }),
    );
    renderApp(<RevenuePartnerPage />, { lang: "en", route: "/surgical-care/partners/revenue?org=ag_1" });
    expect(await screen.findByTestId("ra-command-center")).toBeInTheDocument();
    expect(screen.queryByTestId("ra-pay-f2")).not.toBeInTheDocument();
    expect(screen.getByTestId("ra-intelligence")).toHaveTextContent("Package profitability");
    const twin = screen.getByTestId("ra-twin");
    for (const input of twin.querySelectorAll<HTMLInputElement>("input[required]:not([name=currency])")) await userEvent.type(input, "2");
    await userEvent.click(screen.getByRole("button", { name: "Simulate" }));
    expect(await screen.findByText(/Change in monthly margin/)).toHaveTextContent("-4.00 EGP");
    expect(simulated).toMatchObject({ baseline: { casesPerMonth: 2, avgRevenueMinor: 200 }, change: { priceDeltaBps: 0 } });
    await userEvent.click(screen.getByTestId("ra-pay-f1"));
    await waitFor(() => expect(paid).toBe(1));
  });
});
