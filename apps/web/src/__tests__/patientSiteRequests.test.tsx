import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { flattenCatalogue } from "@kiorly/contracts/i18n";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import SiteHandoffPage from "@/features/patient-site-requests/SiteHandoffPage";
import MySiteRequestsPage from "@/features/patient-site-requests/MySiteRequestsPage";
import { keepTicket, takeTicket } from "@/features/patient-site-requests/ticket";
import ar from "@/i18n/patientSiteRequests.ar.json";
import en from "@/i18n/patientSiteRequests.en.json";
import es from "@/i18n/patientSiteRequests.es.json";
import fr from "@/i18n/patientSiteRequests.fr.json";

const B = "*/api/v1/public/provider-sites/portal";
const TICKET = `ho_${"a".repeat(22)}`;
const row = { product: "clinic", reference: "csr_fixture1", site: "synthetic-clinic", createdAt: "2026-12-21T10:00:00Z", available: true, request: "CONFIRMED", payment: "NOT_REQUIRED", startsAt: "2026-12-22T10:00:00Z" };
const list = (items: unknown[]) => http.get(`${B}/requests`, () => HttpResponse.json({ items }));

describe("My website requests", () => {
  afterEach(() => sessionStorage.clear());

  it("redeems a held ticket once, in the body only, and shows the request", async () => {
    const sent: Array<{ url: string; body: unknown }> = [];
    server.use(list([row]), http.post(`${B}/links`, async ({ request }) => { sent.push({ url: request.url, body: await request.json() }); return HttpResponse.json({ linked: true }); }));
    keepTicket(TICKET);
    renderApp(<MySiteRequestsPage />, { lang: "en" });
    expect(await screen.findByTestId("psr-linked")).toBeInTheDocument();
    expect(await screen.findByText("csr_fixture1")).toBeInTheDocument();
    expect(screen.getByTestId("psr-state")).toHaveTextContent("Confirmed");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ ticket: TICKET });
    expect(sent[0]!.url).not.toContain("ho_");
    expect(takeTicket()).toBeNull();
  });

  it("keeps the ticket when the phone still has to be verified, and drops a dead one", async () => {
    let code = "PHONE_VERIFICATION_REQUIRED";
    server.use(list([]), http.post(`${B}/links`, () => HttpResponse.json({ code, message: "no" }, { status: 403 })));
    keepTicket(TICKET);
    const first = renderApp(<MySiteRequestsPage />, { lang: "en" });
    expect(await screen.findByTestId("psr-link-error")).toHaveTextContent("Verify your phone number");
    await waitFor(() => expect(takeTicket()).toBe(TICKET));
    first.unmount();
    code = "LINK_NOT_AVAILABLE";
    keepTicket(TICKET);
    renderApp(<MySiteRequestsPage />, { lang: "en" });
    expect(await screen.findByText(/This link cannot be used/)).toBeInTheDocument();
    expect(takeTicket()).toBeNull();
  });

  it("never shows a status when the product system cannot answer, and says when the switch is off", async () => {
    server.use(list([{ ...row, available: false, request: undefined }]));
    const first = renderApp(<MySiteRequestsPage />, { lang: "en" });
    expect(await screen.findByTestId("psr-state")).toHaveTextContent("Status not available now");
    first.unmount();
    server.use(http.get(`${B}/requests`, () => HttpResponse.json({ code: "FEATURE_DISABLED", message: "off" }, { status: 403 })));
    renderApp(<MySiteRequestsPage />, { lang: "en" });
    expect(await screen.findByText("This is not available yet.")).toBeInTheDocument();
  });

  it("takes the ticket out of the address before anything else", async () => {
    function Where() { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search + l.hash}</p>; }
    renderApp(<Routes><Route path="/h/:ref" element={<SiteHandoffPage />} /><Route path="/my-site-requests" element={<Where />} /></Routes>, { route: `/h/${TICKET}`, lang: "en" });
    expect(await screen.findByTestId("where")).toHaveTextContent(/^\/my-site-requests$/);
    expect(takeTicket()).toBe(TICKET);
  });

  it("holds only a well-formed ticket and has every string in all four languages", () => {
    keepTicket("../x");
    expect(takeTicket()).toBeNull();
    const keys = (c: unknown) => Object.keys(flattenCatalogue(c as never)).sort();
    for (const c of [ar, fr, es]) expect(keys(c)).toEqual(keys(en));
  });
});
