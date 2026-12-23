import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { flattenCatalogue } from "@kiorly/contracts/i18n";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import SiteRequestsPage from "@/features/site-requests/SiteRequestsPage";
import ar from "@/i18n/siteRequests.ar.json";
import en from "@/i18n/siteRequests.en.json";
import es from "@/i18n/siteRequests.es.json";
import fr from "@/i18n/siteRequests.fr.json";

const ORGS = "*/api/v1/professional/organizations/mine";
const B = "*/api/v1/provider/my-website/requests";
const org = http.get(ORGS, () => HttpResponse.json({ organizations: [{ id: "org-synthetic", nameEn: "Synthetic Clinic", nameAr: "عيادة تجريبية", status: "VERIFIED", roles: ["OWNS"] }] }));
const row = { requestId: "csr_fixture1", correlationId: "corr-fixture-1", siteId: "s1", branchId: null, product: "CLINIC", kind: "APPOINTMENT", request: "RECEIVED", payment: "NOT_REQUIRED", fulfillment: "NOT_STARTED", startsAt: "2026-12-22T10:00:00Z", holdExpiresAt: "2026-12-21T10:10:00Z", createdAt: "2026-12-21T10:00:00Z", updatedAt: "2026-12-21T10:00:00Z", actions: ["START_REVIEW", "CONFIRM", "DECLINE"], note: null };
const list = (items: unknown[], extra: Record<string, unknown> = {}) => http.get(B, () => HttpResponse.json({ items, unavailable: [], products: [{ product: "CLINIC", support: "ACTIONS" }, { product: "NURSING", support: "NOT_AVAILABLE" }], ...extra }));

describe("Website requests", () => {
  it("shows the request id, the correlation id and the state, and names what is not available", async () => {
    server.use(org, list([row]));
    renderApp(<SiteRequestsPage />, { lang: "en" });
    expect(await screen.findByText("csr_fixture1")).toBeInTheDocument();
    expect(screen.getByText("corr-fixture-1")).toBeInTheDocument();
    expect(screen.getByTestId("sr-state")).toHaveTextContent("Received");
    expect(screen.getByText("Not available here yet: Nursing.")).toBeInTheDocument();
  });

  it("declining asks first, sends one key and reuses it on retry", async () => {
    const sent: Array<{ key: string | null; body: unknown }> = [];
    let fail = true;
    server.use(org, list([row]), http.post(`${B}/clinic/s1/csr_fixture1/actions`, async ({ request }) => {
      sent.push({ key: request.headers.get("idempotency-key"), body: await request.json() });
      if (fail) { fail = false; return HttpResponse.json({ code: "IN_PROGRESS", message: "busy" }, { status: 409 }); }
      return HttpResponse.json({ item: { ...row, request: "DECLINED", actions: [] }, replayed: false });
    }));
    renderApp(<SiteRequestsPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("sr-DECLINE"));
    expect(sent).toHaveLength(0);
    await userEvent.click(screen.getByTestId("sr-yes"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Someone is already acting");
    await userEvent.click(screen.getByTestId("sr-DECLINE"));
    await userEvent.click(screen.getByTestId("sr-yes"));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]!.body).toEqual({ action: "DECLINE" });
    expect(sent[0]!.key).toBeTruthy();
    expect(sent[1]!.key).toBe(sent[0]!.key);
  });

  it("offers only the actions the server allows", async () => {
    server.use(org, list([{ ...row, request: "CONFIRMED", actions: [], holdExpiresAt: null, note: "CANCEL_IN_CLINIC" }]));
    renderApp(<SiteRequestsPage />, { lang: "en" });
    expect(await screen.findByText("To cancel, use the Clinic calendar.")).toBeInTheDocument();
    expect(screen.queryByTestId("sr-CONFIRM")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sr-DECLINE")).not.toBeInTheDocument();
  });

  it("says so when the account may not handle requests or the switch is off", async () => {
    server.use(org, http.get(B, () => HttpResponse.json({ code: "FORBIDDEN", message: "no" }, { status: 403 })));
    renderApp(<SiteRequestsPage />, { lang: "en" });
    expect(await screen.findByText(/may not handle requests/)).toBeInTheDocument();
  });

  it("has every string in all four languages", () => {
    const keys = (c: unknown) => Object.keys(flattenCatalogue(c as never)).sort();
    for (const c of [ar, fr, es]) expect(keys(c)).toEqual(keys(en));
  });
});
