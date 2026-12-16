import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import SurgicalCarePage from "@/pages/SurgicalCarePage";
import SurgicalCasePage from "@/pages/SurgicalCasePage";

const flags = http.get("*/api/v1/flags/effective", () => HttpResponse.json({ flags: { "kiorly.surgical_care": { enabled: true } } }));
const procedures = http.get("*/api/v1/surgical-care/procedures", () => HttpResponse.json([{ id: "p1", procedureId: "proc_knee", specialty: "ORTHOPAEDICS", nameEn: "Knee arthroscopy", nameAr: "منظار ركبة", descriptionEn: "", descriptionAr: "", complexity: "MODERATE", publicationStatus: "PUBLISHED" }]));
const cases = http.get("*/api/v1/surgical-care/cases", () => HttpResponse.json([{ id: "case_1", procedureId: "proc_knee" }]));

describe("surgical care, patient side", () => {
  it("lists the person's own cases and says what to fill in when intake is refused", async () => {
    server.use(flags, procedures, cases, http.post("*/api/v1/surgical-care/cases", () => HttpResponse.json({ code: "REGISTRATION_INCOMPLETE", message: "x" }, { status: 400 })));
    renderApp(<SurgicalCarePage />, { lang: "en" });
    expect(await screen.findByTestId("surgical-mine-case_1")).toHaveAttribute("href", expect.stringContaining("/surgical-care/cases/case_1"));
    await userEvent.click(await screen.findByTestId("surgical-proc-proc_knee"));
    await userEvent.click(screen.getByTestId("surgical-start-inquiry"));
    expect(await screen.findByTestId("surgical-inquiry-error")).toHaveTextContent("Add your name, date of birth and sex");
  });

  it("lets the patient accept an issued quotation", async () => {
    const accepted: string[] = [];
    server.use(
      flags,
      http.get("*/api/v1/surgical-care/cases/case_1/workspace", () => HttpResponse.json({ viewerRole: "patient", case: { id: "case_1", journeyStatus: "INQUIRY_CREATED", medicalReadiness: "PENDING", clinicalConsentRecorded: false, operatingModel: "MEDICAL_ONLY" }, quotations: [{ quotationId: "q_1", status: "ISSUED", patientPayableMinor: 5000, currency: "EGP" }], travel: [] })),
      http.post("*/api/v1/surgical-care/quotations/q_1/accept", () => { accepted.push("q_1"); return HttpResponse.json({}, { status: 201 }); }),
    );
    renderApp(<Routes><Route path="/c/:id" element={<SurgicalCasePage />} /></Routes>, { lang: "en", route: "/c/case_1" });
    await userEvent.click(await screen.findByTestId("surgical-accept-q_1"));
    await waitFor(() => expect(accepted).toEqual(["q_1"]));
  });
});
