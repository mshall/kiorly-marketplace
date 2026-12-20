import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import MyCarePage from "@/pages/MyCarePage";
import HelpCasesPage from "@/pages/HelpCasesPage";
import { reminderIcs } from "@/lib/reminder-ics";
import en from "@/i18n/careHub.en.json";
import ar from "@/i18n/careHub.ar.json";

const flat = (o: unknown, p = ""): string[] => (o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k)) : [p]);
const violations = async () => (await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] }, rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
const flags = (enabled: boolean) => http.get("*/api/v1/flags/effective", () => HttpResponse.json({ flags: { "kiorly.patient_care_hub": { enabled }, "kiorly.resolution_center": { enabled } } }));
const kase = { id: "kx_rc_1", category: "PRIVACY", status: "RESOLVED", severity: "HIGH", summary: "Someone saw my record", resolveDueAt: "2027-01-05T10:00:00Z", overdue: false, outcome: "Access was removed", events: [{ type: "OPENED", note: null, at: "2027-01-01T10:00:00Z" }] };

describe("care hub strings", () => {
  it("English and Arabic carry the same keys", () => {
    expect(flat(ar).sort()).toEqual(flat(en).sort());
  });
});

describe("MyCarePage", () => {
  const mount = () => {
    server.use(
      http.get("*/api/v1/me/care/loops", () => HttpResponse.json([{ id: "l1", kind: "RESULT_DELAYED", owner: "KIORLY_OPS", dueAt: "2027-01-01T10:00:00Z", overdue: true, status: "ESCALATED", caseId: "kx_rc_1" }])),
      http.get("*/api/v1/me/care/calendar", () => HttpResponse.json({ items: [{ kind: "MEDICINE", at: "2027-01-02T09:00:00", title: "Vitamin D", status: null, link: "/my-care" }] })),
      http.get("*/api/v1/me/care/expenses", () => HttpResponse.json({ totals: { EGP: { paidMinor: 8000, refundedMinor: 1000, netMinor: 7000, pendingRefundMinor: 0 } }, items: [] })),
      http.get("*/api/v1/me/care/medicine-reminders", () => HttpResponse.json([])),
      http.post("*/api/v1/me/care/navigator", () => HttpResponse.json({ intent: "EMERGENCY", route: null, emergency: true, emergencyNumber: "123" })),
    );
    renderApp(<MyCarePage />, { lang: "en" });
  };

  it("shows open steps with their case, the calendar and the paid total, with no WCAG A/AA violations", async () => {
    mount();
    expect(await screen.findByTestId("loop-RESULT_DELAYED")).toHaveTextContent("A lab result is late");
    expect(await screen.findByText("Vitamin D")).toBeInTheDocument();
    expect(await screen.findByText(/80\.00/)).toBeInTheDocument();
    expect(await violations()).toEqual([]);
  });

  it("offers questions to take to a clinician instead of answering a medical question", async () => {
    mount();
    server.use(http.post("*/api/v1/me/care/navigator", () => HttpResponse.json({ intent: "CLINICAL_QUESTION", route: null, emergency: false })));
    await userEvent.type(await screen.findByLabelText("Say what you want to do"), "should I stop my medicine");
    await userEvent.click(screen.getByRole("button", { name: "Show me" }));
    expect(await screen.findByTestId("guide-questions")).toHaveTextContent("what happens if I wait");
  });

  it("shows the ambulance number for an emergency typed into the guide, and no screen link", async () => {
    mount();
    await userEvent.type(await screen.findByLabelText("Say what you want to do"), "chest pain");
    await userEvent.click(screen.getByRole("button", { name: "Show me" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("123");
    expect(screen.queryByTestId("guide-go")).toBeNull();
  });

  it("rejects a bad time before calling the API", async () => {
    mount();
    await userEvent.type(await screen.findByLabelText("Medicine name"), "X");
    await userEvent.clear(screen.getByLabelText(/Times/));
    await userEvent.type(screen.getByLabelText(/Times/), "9am");
    await userEvent.click(screen.getByRole("button", { name: "Add reminder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the name");
  });

  it("is unavailable when the flag is off, and asks the API nothing", async () => {
    let calls = 0;
    server.use(flags(false), http.get("*/api/v1/me/care/loops", () => { calls++; return HttpResponse.json([]); }));
    renderApp(<MyCarePage />, { lang: "ar" });
    expect(await screen.findByTestId("feature-unavailable")).toBeInTheDocument();
    expect(screen.queryByTestId("loops")).toBeNull();
    expect(calls).toBe(0);
  });
});

describe("HelpCasesPage", () => {
  it("sends one report with a request key and shows the emergency number when the server flags it (Arabic)", async () => {
    const bodies: Record<string, string>[] = [];
    server.use(
      http.get("*/api/v1/me/resolution/cases", () => HttpResponse.json([])),
      http.post("*/api/v1/me/resolution/cases", async ({ request }) => { bodies.push((await request.json()) as Record<string, string>); return HttpResponse.json({ ...kase, emergency: true }); }),
    );
    renderApp(<HelpCasesPage />, { lang: "ar" });
    await userEvent.type(await screen.findByLabelText("ماذا حدث؟"), "قصير");
    await userEvent.click(screen.getByRole("button", { name: "إرسال البلاغ" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("10");
    expect(bodies).toHaveLength(0);
    await userEvent.type(screen.getByLabelText("ماذا حدث؟"), " عندي ألم شديد في الصدر");
    await userEvent.click(screen.getByRole("button", { name: "إرسال البلاغ" }));
    expect(await screen.findByText(/123/)).toBeInTheDocument();
    expect(bodies[0].requestKey).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(await violations()).toEqual([]);
  });

  it("lets the patient confirm or reopen a resolved case", async () => {
    let sent: unknown;
    server.use(
      http.get("*/api/v1/me/resolution/cases/kx_rc_1", () => HttpResponse.json(kase)),
      http.post("*/api/v1/me/resolution/cases/kx_rc_1/verify", async ({ request }) => { sent = await request.json(); return HttpResponse.json(kase); }),
    );
    renderApp(<Routes><Route path="/help/cases/:id" element={<HelpCasesPage />} /></Routes>, { route: "/help/cases/kx_rc_1", lang: "en" });
    expect(await screen.findByText("Access was removed")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "No, reopen it" }));
    await waitFor(() => expect(sent).toEqual({ confirmed: false }));
  });
});

describe("reminderIcs", () => {
  it("writes one daily event per time, with the end date, and escapes the name", () => {
    const ics = reminderIcs({ id: "r1", name: "A, B;\nC\\D", times: ["09:00", "21:00"], startsOn: "2027-01-01", endsOn: "2027-01-09" });
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).toContain("DTSTART:20270101T090000");
    expect(ics).toContain("RRULE:FREQ=DAILY;UNTIL=20270109T235959");
    expect(ics).toContain(String.raw`SUMMARY:A\, B\;\nC\\D`);
  });
});
