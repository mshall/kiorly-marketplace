import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import CommsPage from "@/pages/CommsPage";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import { canOpen } from "@/lib/roleAccess";

const rows = [
  { id: "kx_cm_1", product: "kiorly-clinic", orgId: "org_1", purpose: "OTP", templateKey: "clinic.otp", state: "DELIVERED", failureCode: null, dryRun: false, plannedChannels: ["WHATSAPP", "SMS"], attempts: [{ channel: "WHATSAPP", status: "FAILED", provider: null, failureCode: "PROVIDER_REJECTED", at: "2026-12-02T10:00:00Z" }, { channel: "SMS", status: "DELIVERED", provider: "mock", failureCode: null, at: "2026-12-02T10:00:31Z" }], createdAt: "2026-12-02T10:00:00Z" },
  { id: "kx_cm_2", product: "kiorly-dental", orgId: "org_d", purpose: "APPOINTMENT_REMINDER", templateKey: "dental.appointment_reminder", state: "SUPPRESSED", failureCode: "RECIPIENT_OPTED_OUT", dryRun: true, plannedChannels: [], attempts: [], createdAt: "2026-12-02T11:00:00Z" },
];
const tpl = { id: "t1", key: "dental.appointment_reminder", version: 2, purposes: ["APPOINTMENT_REMINDER"], variables: { time: "time" }, required: ["time"], textEn: "Your dental visit is at {time}.", textAr: "موعد الأسنان الساعة {time}.", subjectEn: "Dental visit", subjectAr: "موعد الأسنان", status: "PENDING", createdBy: "sa_a", approvedBy: null, decisionNote: null, createdAt: "2026-12-02T09:00:00Z" };
function api(calls: { url: string; body: unknown }[] = []) {
  server.use(
    http.get("/api/v1/admin/comms/communications", () => HttpResponse.json(rows)),
    http.get("/api/v1/admin/comms/templates", () => HttpResponse.json([tpl])),
    http.get("/api/v1/admin/comms/senders", () => HttpResponse.json([])),
    http.post("/api/v1/admin/comms/*", async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({ ...tpl, status: "ACTIVE" }); }),
  );
}
const mount = (lang: "en" | "ar" = "en") => renderOps(<Routes><Route path="/comms" element={<CommsPage />} /></Routes>, { route: "/comms", lang });

describe("communications ops screen (ADR-101)", () => {
  it("lists messages with purpose, state and channels tried, never a contact point", async () => {
    api(); mount();
    const table = await screen.findByTestId("comms-table");
    expect(within(table).getAllByTestId("comms-row")).toHaveLength(2);
    expect(table.textContent).toContain("WHATSAPP:FAILED → SMS:DELIVERED");
    expect(table.textContent).toMatch(/RECIPIENT_OPTED_OUT/);
    expect(table.textContent).not.toMatch(/\+20|@/);
  });
  it("Arabic labels and RTL-safe ids", async () => {
    api(); mount("ar");
    expect(await screen.findByText("الاتصالات")).toBeInTheDocument();
  });
  it("Arabic: message states and template statuses are labelled, codes stay left-to-right", async () => {
    api(); mount("ar");
    const table = await screen.findByTestId("comms-table");
    expect(within(table).getByText("تم التسليم")).toBeInTheDocument();
    expect(table.textContent).toContain("محجوبة · RECIPIENT_OPTED_OUT");
    expect(within(table).getByText("RECIPIENT_OPTED_OUT").closest("[dir='ltr']")).not.toBeNull();
    expect(within(screen.getByTestId("comms-state")).getByRole("option", { name: "تم التسليم" })).toHaveValue("DELIVERED");
    await userEvent.click(screen.getByTestId("comms-tab-templates"));
    expect(within(await screen.findByTestId("comms-templates")).getByText("بانتظار القرار")).toBeInTheDocument();
  });
  it("an unknown state code is shown as the code, never blank", async () => {
    server.use(http.get("/api/v1/admin/comms/communications", () => HttpResponse.json([{ ...rows[0], state: "NEW_STATE_X" }])));
    mount();
    expect(within(await screen.findByTestId("comms-table")).getByText("NEW_STATE_X")).toBeInTheDocument();
  });
  it("a pending template is approved from the templates tab", async () => {
    const calls: { url: string; body: unknown }[] = []; api(calls); mount();
    await userEvent.click(await screen.findByTestId("comms-tab-templates"));
    await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(calls[0]).toEqual({ url: "/api/v1/admin/comms/templates/t1/decision", body: { decision: "APPROVE" } });
  });
  it("is an ops route", () => { expect(canOpen(["ops_admin"], "/comms")).toBe(true); expect(canOpen(["finance"], "/comms")).toBe(false); });
});
