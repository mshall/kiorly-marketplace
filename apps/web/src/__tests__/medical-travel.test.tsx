import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import PackagesPage from "@/pages/medical-travel/PackagesPage";
import AgencyPortalPage from "@/pages/medical-travel/AgencyPortalPage";
import { toBody } from "@/pages/medical-travel/shared";

const flags = http.get("*/api/v1/flags/effective", () => HttpResponse.json({ flags: { "kiorly.surgical_travel": { enabled: true } } }));
const pkg = (id: string, agency: string, total: number) => ({
  id, procedureId: "proc_knee", titleEn: `Knee ${id}`, titleAr: "ركبة", currency: "EGP", totalMinor: total, priceValidTo: "2027-06-01", cancellationTerms: "c", refundTerms: "r",
  agency: { id: agency, nameEn: agency, nameAr: agency, languages: ["ar"], medianResponseHours: null }, options: [], included: ["PROCEDURE"], excluded: [],
});

describe("medical travel screens", () => {
  it("compares two packages and sends the request only to the chosen company", async () => {
    const sent: unknown[] = [];
    server.use(
      flags,
      http.get("*/api/v1/surgical-care/procedures", () => HttpResponse.json([])),
      http.get("*/api/v1/medical-travel/packages", () => HttpResponse.json([pkg("p1", "agency_one", 100), pkg("p2", "agency_two", 200)])),
      http.get("*/api/v1/medical-travel/inquiries", () => HttpResponse.json([])),
      http.post("*/api/v1/medical-travel/inquiries", async ({ request }) => { sent.push(await request.json()); return HttpResponse.json([], { status: 201 }); }),
    );
    renderApp(<PackagesPage />, { lang: "en" });
    const boxes = await screen.findAllByRole("checkbox", { name: "Compare" });
    await userEvent.click(boxes[0]);
    await userEvent.click(boxes[1]);
    expect(screen.getByTestId("mt-compare")).toHaveTextContent("agency_two");
    await userEvent.type(screen.getByTestId("mt-country"), "de");
    await userEvent.click(screen.getAllByRole("button", { name: "Ask for an offer" })[1]);
    await waitFor(() => expect(sent).toEqual([expect.objectContaining({ agencyIds: ["agency_two"], packageId: "p2", sourceCountry: "DE" })]));
  });

  it("gives a driver only their transfers", async () => {
    server.use(
      flags,
      http.get("*/api/v1/medical-travel/agencies", () => HttpResponse.json([{ id: "a1", nameEn: "A", nameAr: "أ", status: "APPROVED", myRole: "DRIVER", operatingMode: "STANDALONE" }])),
      http.get("*/api/v1/medical-travel/agencies/a1/my-tasks", () => HttpResponse.json([{ id: "d1", pickup: "CAI", dropoff: "Hotel", startsAt: "2027-06-01T10:00:00Z", status: "PLANNED", traveller: "Synthetic", flightRef: "MS1", passengers: 1 }])),
    );
    renderApp(<AgencyPortalPage />, { lang: "ar" });
    expect(await screen.findByText("Synthetic")).toBeInTheDocument();
    expect(screen.queryByTestId("mt-tab-crm")).toBeNull();
    expect(screen.queryByTestId("mt-tab-suppliers")).toBeNull();
  });

  it("builds a request body from the form inputs", () => {
    expect(toBody([{ name: "price", label: "", type: "money" }, { name: "langs", label: "", type: "list" }, { name: "empty", label: "" }], { price: "12.5", langs: "ar، en" })).toEqual({ price: 1250, langs: ["ar", "en"] });
  });
});
