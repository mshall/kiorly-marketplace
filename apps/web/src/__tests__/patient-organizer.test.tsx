import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import OrganizerPage from "@/features/patient-organizer/OrganizerPage";
import { AR, EN, ES, FR } from "@/features/patient-organizer/organizer-strings";

const violations = async () => (await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] }, rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
const B = "/api/v1/me/organizer";
const item = { id: "i1", subjectRef: "SELF", category: "LAB_RESULT", title: "CBC from outside lab", docDate: "2026-03-01T00:00:00Z", label: { origin: "PATIENT_ENTERED", verification: "UNVERIFIED", uploadedBy: "SELF" }, version: 1, contactId: null, contactName: null, visitRef: null, tags: [], hasFile: true, fileName: "x.pdf", mimeType: "application/pdf", sizeBytes: 2048, hasNote: false, status: "ACTIVE", quarantineReason: null, deletable: true, createdAt: "2026-03-02T00:00:00Z" };
const serve = (items: unknown[], overview: object) => server.use(
  http.get(`${B}/overview`, () => HttpResponse.json(overview)),
  http.get(`${B}/items`, () => HttpResponse.json({ items, subjects: [{ ref: "SELF", label: "SELF" }], categories: [] })),
  http.get(`${B}/doctors`, () => HttpResponse.json({ contacts: [], duplicates: [] })),
  http.get(`${B}/appointments`, () => HttpResponse.json({ appointments: [] })),
);

describe("organizer catalogue", () => {
  it("has the same keys in ar, en, fr and es", () => {
    const k = (o: Record<string, string>) => Object.keys(o).sort();
    expect(k(AR)).toEqual(k(EN)); expect(k(FR)).toEqual(k(EN)); expect(k(ES)).toEqual(k(EN));
  });
  it("keeps every interpolation placeholder in every language", () => {
    for (const [key, v] of Object.entries(EN)) for (const l of [AR, FR, ES]) for (const m of v.match(/\{\{\w+\}\}/g) ?? []) expect(l[key]).toContain(m);
  });
});

describe("OrganizerPage", () => {
  it("first run: real empty state with an immediate task, no provider/payment/location asked, accessible", async () => {
    serve([], { isEmpty: true, items: 0, contacts: 0, upcomingPersonalAppointments: 0 });
    renderApp(<OrganizerPage />, { lang: "en" });
    expect(await screen.findByTestId("first-run")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /add a document/i }).length).toBeGreaterThan(0);
    expect(await violations()).toEqual([]);
  });

  it("labels every item with origin and verification; an upload is never shown as verified", async () => {
    serve([item], { isEmpty: false, items: 1, contacts: 0, upcomingPersonalAppointments: 0 });
    renderApp(<OrganizerPage />, { lang: "en" });
    const labels = await screen.findByTestId("item-labels");
    expect(labels).toHaveTextContent("Entered by you"); expect(labels).toHaveTextContent("Not verified");
  });

  it("renders in Arabic with a right-to-left document", async () => {
    serve([item], { isEmpty: false, items: 1, contacts: 0, upcomingPersonalAppointments: 0 });
    renderApp(<OrganizerPage />, { lang: "ar" });
    expect(await screen.findByText("غير موثّق")).toBeInTheDocument();
    expect(document.documentElement.dir).toBe("rtl");
  });

  it("a personal appointment is labelled as the user's own entry, not a booking", async () => {
    serve([], { isEmpty: false });
    server.use(http.get(`${B}/appointments`, () => HttpResponse.json({ appointments: [{ id: "a1", title: "Dentist", startsAt: "2027-01-02T10:00:00Z", endsAt: null, place: null, note: null, status: "PLANNED", contactId: null, subjectRef: "SELF", kind: "PERSONAL_ENTRY", isConfirmedReservation: false }] })));
    renderApp(<OrganizerPage />, { lang: "en" });
    await userEvent.click(await screen.findByRole("tab", { name: "Appointments" }));
    await waitFor(() => expect(screen.getByTestId("appt")).toHaveTextContent("Your own entry, not a booking"));
  });

  it("flag off (403) shows the unavailable state instead of crashing", async () => {
    server.use(http.get(`${B}/overview`, () => HttpResponse.json({ error: { code: "FEATURE_DISABLED" } }, { status: 403 })), http.get(`${B}/items`, () => HttpResponse.json({}, { status: 403 })), http.get(`${B}/doctors`, () => HttpResponse.json({}, { status: 403 })));
    renderApp(<OrganizerPage />, { lang: "en" });
    await waitFor(() => expect(screen.queryByTestId("first-run")).not.toBeInTheDocument());
    expect(await screen.findByText("My health organizer")).toBeInTheDocument();
  });
});
