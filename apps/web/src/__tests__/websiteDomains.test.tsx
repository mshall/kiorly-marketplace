import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import WebsiteDomainsPage from "@/features/website-domains/WebsiteDomainsPage";
import { flattenCatalogue } from "@kiorly/contracts/i18n";
import sdAr from "@/i18n/siteDomains.ar.json";
import sdEn from "@/i18n/siteDomains.en.json";
import sdEs from "@/i18n/siteDomains.es.json";
import sdFr from "@/i18n/siteDomains.fr.json";

const ORGS = "*/api/v1/professional/organizations/mine";
const B = "*/api/v1/provider/website";
const org = http.get(ORGS, () => HttpResponse.json({ organizations: [{ id: "org-synthetic", nameEn: "Synthetic Clinic", nameAr: "عيادة تجريبية", status: "VERIFIED", roles: ["OWNS"] }] }));
const tls = { state: "NONE", notAfter: null, lastRenewedAt: null, lastProbeAt: null, lastProbeOk: null };
const included = { bindingId: "b-inc", host: "dr-fixture.test.kiorly.example", origin: "INCLUDED", hostKind: "SUBDOMAIN", isPrimary: true, state: "ACTIVE", dnsTarget: null, proofVerifiedAt: null, challengeExpiresAt: null, lastCheckAt: null, nextRetryAt: null, retryCount: 0, lastError: null, tls: { ...tls, state: "ISSUED" }, activatedAt: "2026-12-20T10:00:00Z", detachedAt: null, graceUntil: null };
const site = (o = {}) => ({ siteId: "s1", organizationId: "org-synthetic", market: "EG", branchId: null, slug: "dr-fixture", publication: "UNPUBLISHED", publicationVersion: 1, entitlement: { state: "ACTIVE", customDomain: "ADDON", maxCustomHosts: 2, graceUntil: null }, marketplace: "NONE", ...o });
const sites = (bindings: unknown[] = [included], s = site()) => http.get(`${B}/sites`, () => HttpResponse.json({ sites: [{ site: s, bindings }] }));
const custom = (state: string, o = {}) => ({ ...included, bindingId: "b-c", host: "www.fixture-owned.example", origin: "CUSTOM", hostKind: "WWW", isPrimary: false, state, ...o });
const instructions = (state = "PENDING_PROOF") => http.get(`${B}/domains/b-c/instructions`, () => HttpResponse.json({
  bindingId: "b-c", host: "www.fixture-owned.example", hostKind: "WWW", state, registrable: "fixture-owned.example", suggestedPair: [],
  challenge: { type: "TXT", name: "_kiorly-challenge.www.fixture-owned.example", value: "kiorly-verify=SYNTHETIC", expiresAt: "2026-12-23T10:00:00Z" },
  routing: { type: "CNAME", name: "www.fixture-owned.example", target: "sites.edge.example", addresses: [], note: null }, doNotTouch: ["MX"],
}));
const audit = http.get(`${B}/sites/s1/audit`, () => HttpResponse.json([{ event: "SITE_PROVISIONED", createdAt: "2026-12-20T10:00:00Z" }]));

describe("Website & Domains", () => {
  it("says so when the platform switch is off and shows nothing else", async () => {
    server.use(org, http.get(`${B}/sites`, () => HttpResponse.json({ code: "FEATURE_DISABLED", message: "off", key: "PROVIDER_DOMAINS_ENABLED" }, { status: 403 })));
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    expect(await screen.findByText(/not switched on in this environment/)).toBeInTheDocument();
    expect(screen.queryByTestId("sd-site")).not.toBeInTheDocument();
  });

  it("creates the unpublished site when the organisation has none", async () => {
    let body: unknown;
    server.use(org, http.get(`${B}/sites`, () => HttpResponse.json({ sites: [] })), http.post(`${B}/sites`, async ({ request }) => { body = await request.json(); return HttpResponse.json({ site: site(), binding: included }, { status: 201 }); }));
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    await userEvent.type(await screen.findByTestId("sd-create-slug"), "Dr-Fixture");
    await userEvent.click(screen.getByTestId("sd-create-go"));
    await waitFor(() => expect(body).toEqual({ organizationId: "org-synthetic", slug: "dr-fixture" }));
  });

  it("shows the included address, publishes, and switches the preview and QR to the primary host", async () => {
    let pub: unknown;
    server.use(org, sites(), audit, http.post(`${B}/sites/s1/publication`, async ({ request }) => { pub = await request.json(); return HttpResponse.json({ site: site({ publication: "PUBLISHED" }), bindings: [included] }); }));
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    expect(await screen.findByTestId("sd-publication")).toHaveTextContent("Not published");
    expect(screen.getByTestId("sd-site")).toHaveTextContent("https://dr-fixture.test.kiorly.example");
    expect(screen.getByText(/does not list you on the Marketplace/)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("sd-publish"));
    await waitFor(() => expect(pub).toEqual({ publication: "PUBLISHED" }));
    await userEvent.click(screen.getByRole("radio", { name: "Mobile" }));
    expect(screen.getByTestId("sd-frame-mobile")).toHaveTextContent("dr-fixture.test.kiorly.example");
    expect(screen.getByTestId("sd-qr")).toBeInTheDocument();
  });

  it("a suspended site cannot be published by its owner", async () => {
    server.use(org, sites([included], site({ publication: "SUSPENDED" })), audit);
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    expect(await screen.findByTestId("sd-publish")).toBeDisabled();
  });

  it("wizard needs the ownership confirmation, then shows the exact TXT record and checks proof", async () => {
    let connectBody: unknown;
    let state = "PENDING_PROOF"; let connected = false;
    server.use(org, audit, instructions(),
      http.get(`${B}/sites`, () => HttpResponse.json({ sites: [{ site: site(), bindings: connected ? [included, custom(state)] : [included] }] })),
      http.post(`${B}/sites/s1/domains`, async ({ request }) => { connectBody = await request.json(); connected = true; return HttpResponse.json({ bindingId: "b-c" }, { status: 201 }); }),
      http.post(`${B}/domains/b-c/check-proof`, () => { state = "PENDING_ROUTING"; return HttpResponse.json({ proof: "VERIFIED", binding: custom(state) }); }));
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("sd-connect"));
    expect(screen.getByTestId("sd-entitlement")).toHaveTextContent("paid add-on");
    await userEvent.type(screen.getByTestId("sd-host"), "www.fixture-owned.example");
    expect(screen.getByTestId("sd-start")).toBeDisabled();
    await userEvent.click(screen.getByTestId("sd-authority"));
    await userEvent.click(screen.getByTestId("sd-start"));
    await waitFor(() => expect(connectBody).toEqual({ host: "www.fixture-owned.example" }));
    const proof = await screen.findByTestId("sd-step-proof");
    expect(proof).toHaveTextContent("_kiorly-challenge.www.fixture-owned.example");
    expect(proof).toHaveTextContent("kiorly-verify=SYNTHETIC");
    await userEvent.click(screen.getByTestId("sd-check-proof"));
    expect(await screen.findByTestId("sd-proof-result")).toHaveTextContent("Ownership verified");
    expect(await screen.findByTestId("sd-step-routing")).toBeInTheDocument();
  });

  it("routing check shows expected against observed with the corrective action for stale AAAA and a wrong CNAME", async () => {
    server.use(org, audit, instructions("PENDING_ROUTING"), sites([included, custom("PENDING_ROUTING")]),
      http.post(`${B}/domains/b-c/check-routing`, () => HttpResponse.json({ verdict: { ok: false, issues: ["CNAME_MISMATCH", "STALE_AAAA"], expected: ["CNAME sites.edge.example"], observed: ["CNAME wrong.example", "AAAA 2001:db8::1"] }, binding: custom("PENDING_ROUTING") })));
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    await userEvent.click(await screen.findByRole("button", { name: "Setup steps" }));
    await userEvent.click(await screen.findByTestId("sd-check-routing"));
    const v = await screen.findByTestId("sd-verdict");
    expect(v).toHaveTextContent("The CNAME points somewhere else");
    expect(v).toHaveTextContent("Remove the AAAA record for this name only");
    expect(v).toHaveTextContent("CNAME sites.edge.example");
    expect(v).toHaveTextContent("AAAA 2001:db8::1");
    expect(screen.getByText(/Never delete your email \(MX, SPF, DKIM, DMARC\)/)).toBeInTheDocument();
  });

  it("activation is explicit and only offered when ready; a refused activation explains why", async () => {
    server.use(org, audit, instructions("READY"), sites([included, custom("READY", { tls: { ...tls, state: "ISSUED", notAfter: "2027-03-01T00:00:00Z", lastProbeOk: true } })]),
      http.post(`${B}/domains/b-c/activate`, () => HttpResponse.json({ code: "ACTIVATION_REFUSED", message: "x" }, { status: 409 })));
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    await userEvent.click(await screen.findByRole("button", { name: "Setup steps" }));
    expect(await screen.findByTestId("sd-step-activate")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("sd-activate"));
    expect(await screen.findByText(/Activation needs fresh proof/)).toBeInTheDocument();
  });

  it("a taken hostname offers a transfer request that moves nothing by itself", async () => {
    let sent: unknown;
    server.use(org, audit, sites(),
      http.post(`${B}/sites/s1/domains`, () => HttpResponse.json({ code: "HOST_TAKEN", message: "x" }, { status: 409 })),
      http.post(`${B}/sites/s1/transfer-requests`, async ({ request }) => { sent = await request.json(); return HttpResponse.json({ requested: true, host: "www.taken.example" }, { status: 202 }); }));
    renderApp(<WebsiteDomainsPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("sd-connect"));
    await userEvent.type(screen.getByTestId("sd-host"), "www.taken.example");
    await userEvent.click(screen.getByTestId("sd-authority"));
    await userEvent.click(screen.getByTestId("sd-start"));
    await waitFor(() => expect(screen.getByTestId("sd-transfer-host")).toHaveValue("www.taken.example"));
    await userEvent.click(screen.getByTestId("sd-transfer-send"));
    await waitFor(() => expect(sent).toEqual({ host: "www.taken.example", note: "" }));
  });

  it("renders in Arabic with the page direction right-to-left and DNS values kept left-to-right", async () => {
    server.use(org, audit, instructions(), sites([included, custom("PENDING_PROOF")]));
    renderApp(<WebsiteDomainsPage />, { lang: "ar" });
    expect(await screen.findByText("الموقع والنطاقات")).toBeInTheDocument();
    expect(document.documentElement.dir).toBe("rtl");
    await userEvent.click(await screen.findByRole("button", { name: "خطوات الإعداد" }));
    const code = (await screen.findByTestId("sd-step-proof")).querySelector("code");
    expect(code).toHaveAttribute("dir", "ltr");
  });
});

describe("Website & Domains catalogue", () => {
  const files: Record<string, unknown> = { en: sdEn, ar: sdAr, fr: sdFr, es: sdEs };
  const read = (l: string) => flattenCatalogue(files[l] as never) as Record<string, unknown>;
  const en = read("en");
  it.each(["ar", "fr", "es"])("%s has exactly the English keys and the same {{placeholders}}", (l) => {
    const o = read(l);
    expect(Object.keys(o).sort()).toEqual(Object.keys(en).sort());
    for (const k of Object.keys(en)) {
      const ph = (s: unknown) => (String(s).match(/\{\{\w+\}\}/g) ?? []).sort().join();
      expect(ph(o[k]), k).toBe(ph(en[k]));
      expect(String(o[k]).trim().length, k).toBeGreaterThan(0);
    }
  });
  it("mentions no retired brand word", () => { for (const l of ["en", "ar", "fr", "es"]) expect(JSON.stringify(read(l)).toLowerCase()).not.toContain("kiorex"); });
});
