import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import ProHomePage from "@/features/professional/ProHomePage";
import ProSurgeonPage from "@/features/professional/ProSurgeonPage";
import ProLegalPage from "@/features/professional/ProLegalPage";
import ProCalendarPage from "@/features/professional/ProCalendarPage";
import ProfessionalsPage from "@/features/professional/ProfessionalsPage";

const flags = http.get("*/api/v1/flags/effective", () => HttpResponse.json({ flags: { "kiorly.professional_workspace": { enabled: true }, "kiorly.professional_profiles": { enabled: true } } }));
const BASE = "*/api/v1/professional";

describe("professional workspace", () => {
  it("shows tasks with their origin and the organisations the account manages", async () => {
    server.use(flags, http.get(`${BASE}/me/home`, () => HttpResponse.json({
      profile: { id: "p1", nameEn: "Dr Synthetic", nameAr: "د. تجريبي", specialty: "ORTHOPAEDICS", status: "VERIFIED", licenceNumber: "L1", licenceValidTo: null },
      affiliations: [], upcoming: [], finance: { totals: [] }, organizations: [{ orgRef: "fac_a", nameEn: "Synthetic Hospital", nameAr: "مستشفى" }],
      tasks: [{ id: "t1", kind: "PRIVILEGE_EXPIRY", severity: "WARNING", product: "KIOREX", orgNameEn: "Synthetic Hospital", orgNameAr: "مستشفى", dueAt: "2027-01-01T00:00:00Z", link: null }],
    })));
    renderApp(<ProHomePage />, { lang: "en" });
    expect(await screen.findByTestId("pro-tasks")).toHaveTextContent("Procedure privilege expiring");
    expect(screen.getByTestId("pro-organizations").querySelector("a")).toHaveAttribute("href", expect.stringContaining("/pro/organizations/fac_a"));
  });

  it("says so when the account has no professional identity", async () => {
    server.use(flags, http.get(`${BASE}/me/home`, () => HttpResponse.json({ code: "NOT_A_PRACTITIONER", message: "x" }, { status: 404 })));
    renderApp(<ProHomePage />, { lang: "en" });
    expect(await screen.findByText("No professional identity yet")).toBeInTheDocument();
  });

  it("saves working hours and removes only personal blocks", async () => {
    let saved: { hours: unknown[] } | undefined;
    server.use(flags,
      http.get(`${BASE}/me/calendar`, () => HttpResponse.json({ availability: [], hours: [], conflicts: [], entries: [
        { id: "e1", source: "PERSONAL", category: "PERSONAL_BLOCK", state: "CONFIRMED", startsAt: "2027-06-07T10:00:00Z", endsAt: "2027-06-07T11:00:00Z" },
        { id: "e2", source: "CLINIC", category: "APPOINTMENT", state: "CONFIRMED", startsAt: "2027-06-07T12:00:00Z", endsAt: "2027-06-07T13:00:00Z" },
      ] })),
      http.put(`${BASE}/me/calendar/hours`, async ({ request }) => { saved = (await request.json()) as { hours: unknown[] }; return HttpResponse.json({ hours: [] }); }),
    );
    renderApp(<ProCalendarPage />, { lang: "en" });
    expect(await screen.findByTestId("pro-remove-e1")).toBeInTheDocument();
    expect(screen.queryByTestId("pro-remove-e2")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Monday" }));
    await userEvent.click(screen.getByTestId("pro-hours-save"));
    await waitFor(() => expect(saved?.hours).toEqual([{ weekday: 1, startMinute: 540, endMinute: 1020, timezone: "Africa/Cairo" }]));
  });

  it("shows one public profile with each offer and source-attributed reviews", async () => {
    server.use(flags, http.get(`${BASE}/public/practitioners/p1`, () => HttpResponse.json({
      id: "p1", nameEn: "Dr Synthetic", nameAr: "د. تجريبي", specialty: "ORTHOPAEDICS", bioEn: "Bio", bioAr: null, languages: ["en"], locations: [],
      offers: [{ providerId: "pr1", nameEn: "Clinic One", nameAr: null, area: null, feeMinor: 40000, currency: "EGP" }, { providerId: "pr2", nameEn: "Clinic Two", nameAr: null, area: null, feeMinor: 60000, currency: "EGP" }],
      reviews: { count: 1, average: 4, sources: [{ providerId: "pr1", nameEn: "Clinic One", nameAr: null, count: 1, average: 4 }], recent: [{ rating: 4, text: "Good visit", author: null, createdAt: "2027-01-01T00:00:00Z", reply: null }] },
    })));
    renderApp(<Routes><Route path="/professionals/:id" element={<ProfessionalsPage />} /></Routes>, { lang: "en", route: "/professionals/p1" });
    expect((await screen.findByTestId("pro-offers")).querySelectorAll("a")).toHaveLength(2);
    expect(screen.getByTestId("pro-reviews")).toHaveTextContent("Clinic One");
  });

  it("hides the sections of a legal organisation that the role does not include", async () => {
    server.use(flags, http.get(`${BASE}/organizations/legal/uo_1`, () => HttpResponse.json({
      organization: { legalName: "Synthetic Group", legalNameAr: "مجموعة", status: "VERIFIED", classifications: [], registrationAuthority: "SYN", registrationNumber: "R1" },
      legalRegistrations: [], facilities: [], branches: [], subscriptions: [], products: [], integrations: [], members: null, affiliations: [], partners: [], contracts: null, credentials: [], finance: null, consolidated: null, exceptions: [],
    })));
    renderApp(<Routes><Route path="/pro/legal/:id" element={<ProLegalPage />} /></Routes>, { lang: "en", route: "/pro/legal/uo_1" });
    expect(await screen.findByTestId("pro-legal-members")).toHaveTextContent("Your role does not include this.");
    expect(screen.getByTestId("pro-legal-finance")).toHaveTextContent("Your role does not include this.");
  });

  it("offers a role switch when the account has more than its own care", async () => {
    server.use(flags,
      http.get(`${BASE}/me/home`, () => HttpResponse.json({ code: "NOT_A_PRACTITIONER", message: "x" }, { status: 404 })),
      http.get(`${BASE}/me/roles`, () => HttpResponse.json({ roles: [{ mode: "PATIENT", ref: null, nameEn: null, nameAr: null, path: "/my-care" }, { mode: "OWNER", ref: "uo_1", nameEn: "Synthetic Group", nameAr: null, path: "/pro/legal/uo_1" }] })),
    );
    renderApp(<ProHomePage />, { lang: "en" });
    expect((await screen.findByTestId("pro-roles")).querySelectorAll("a")).toHaveLength(2);
  });

  it("lists what each case needs next, quotations without a price, disputes and hospital hours", async () => {
    server.use(flags, http.get(`${BASE}/me/surgeon`, () => HttpResponse.json({
      profile: { nameEn: "Dr Synthetic", nameAr: "د. تجريبي", specialty: "ORTHOPAEDICS", status: "VERIFIED", licenceValidTo: null },
      sites: [{ id: "a1", facilityId: "f1", facilityNameEn: "Synthetic Hospital", facilityNameAr: "مستشفى", status: "ACTIVE", privileges: [], hours: [{ weekday: 1, startMinute: 480, endMinute: 1020, timezone: "Africa/Cairo" }] }],
      cases: [{ id: "c1", patientDisplayRef: "P-1", procedureId: "proc", procedureNameEn: "Knee", procedureNameAr: "ركبة", facilityNameEn: null, facilityNameAr: null, journeyStatus: "UNDER_MEDICAL_REVIEW", medicalReadiness: "NOT_STARTED", next: "ASSESS" }],
      surgeries: [], expiring: [], earnings: [],
      quotations: [{ quotationId: "Q-1", caseId: "c1", status: "ISSUED", validUntil: null, approvedByMe: true }],
      disputes: [{ id: "d1", caseId: "c1", kind: "QUOTATION", state: "OPEN", reviewDueAt: "2027-01-01T00:00:00Z" }],
    })));
    renderApp(<ProSurgeonPage />, { lang: "en" });
    expect(await screen.findByTestId("pro-surgeon-tasks")).toHaveTextContent("Consultation: assess the patient · P-1");
    expect(screen.getByTestId("pro-quotations")).toHaveTextContent("Issued · Your medical approval");
    expect(screen.getByTestId("pro-disputes")).toHaveTextContent("Quotation");
    expect(screen.getByTestId("pro-sites")).toHaveTextContent("08:00–17:00");
  });
});
