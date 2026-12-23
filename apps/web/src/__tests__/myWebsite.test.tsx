import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import MyWebsitePage from "@/features/my-website/MyWebsitePage";
import { flattenCatalogue } from "@kiorly/contracts/i18n";
import mwAr from "@/i18n/myWebsite.ar.json";
import mwEn from "@/i18n/myWebsite.en.json";
import mwEs from "@/i18n/myWebsite.es.json";
import mwFr from "@/i18n/myWebsite.fr.json";

const ORGS = "*/api/v1/professional/organizations/mine";
const B = "*/api/v1/provider/my-website";
const org = http.get(ORGS, () => HttpResponse.json({ organizations: [{ id: "org-synthetic", nameEn: "Synthetic Clinic", nameAr: "عيادة تجريبية", status: "VERIFIED", roles: ["OWNS"] }] }));
const sites = (roles: string[]) => http.get(`${B}/sites`, () => HttpResponse.json({ sites: [{ siteId: "s1", slug: "dr-fixture", branchId: null, publication: "UNPUBLISHED", roles }] }));
const overview = (roles: string[], o: Record<string, unknown> = {}) => http.get(`${B}/sites/s1`, () => HttpResponse.json({
  site: { siteId: "s1", slug: "dr-fixture", publication: "UNPUBLISHED", publicationVersion: 1, entitlement: "ACTIVE", branchId: null }, url: "https://dr-fixture.test.kiorly.example", domains: [{ host: "dr-fixture.test.kiorly.example", origin: "INCLUDED", state: "ACTIVE", isPrimary: true }],
  publicationState: "NOT_PUBLISHED", live: null, lastRelease: null, draft: null, readiness: null, health: { registryPending: false, degradedDomains: [], suspended: false }, metrics: { available: false },
  shareAssets: null, capabilities: { scheduledPublish: { supported: false, reason: "x" } }, you: { roles }, policy: { separationOfDuties: false, smallPracticeDefault: true }, ...o }));
const quiet = [
  http.get(`${B}/sites/s1/draft`, () => HttpResponse.json({ draft: null })),
  http.get(`${B}/sites/s1/appearance`, () => HttpResponse.json({ templates: [{ id: "tpl-clinic-v1", label: "Clinic classic" }], palettes: [{ id: "pal-ocean", label: "Ocean", primary: "#1D4ED8", accent: "#0F766E", surface: "#FFFFFF", text: "#0F172A" }], fontPairs: [{ id: "fp-system-v1", label: "System", arabic: true }], radii: ["MD"], allowedTemplates: ["tpl-clinic-v1"], theme: null, issues: [] })),
  http.get(`${B}/sites/s1/history`, () => HttpResponse.json({ live: null, revisions: [], events: [] })),
  http.get(`${B}/sites/s1/access`, () => HttpResponse.json({ grants: [], policy: { separationOfDuties: false }, presets: { FRONT_DESK: ["AUTHOR"] }, grantableRoles: ["AUTHOR"] })),
  http.get(`${B}/sites/s1/launch`, () => HttpResponse.json({ runs: [], summary: { published: 0, withinTarget: 0, medianElapsedMs: null, humanRuns: 0, note: "" } })),
  http.get(`${B}/sites/s1/offerings`, () => HttpResponse.json({ offerings: [{ ref: "svc-consult", product: "CLINIC", label: { en: "Consultation" } }] })),
];

describe("My Website", () => {
  it("says so when the platform switch is off and shows nothing else", async () => {
    server.use(org, http.get(`${B}/sites`, () => HttpResponse.json({ code: "FEATURE_DISABLED", message: "off", key: "PROVIDER_SITES_ENABLED" }, { status: 403 })));
    renderApp(<MyWebsitePage />, { lang: "en" });
    expect(await screen.findByText(/not switched on in this environment/)).toBeInTheDocument();
    expect(screen.queryByTestId("mw-card-overview")).not.toBeInTheDocument();
  });

  it("owner sees the state, the address, the quick launch and the exact blockers with fix links", async () => {
    server.use(org, sites(["OWNER"]), overview(["OWNER"], { draft: { revisionId: "r1", number: 1, state: "DRAFT", version: 2, changeCount: 3, changes: [], staleBase: false }, readiness: { ready: false, blockers: [{ code: "PROFILE_NOT_VERIFIED", fixLink: "profile" }, { code: "MODULE_NOT_ENTITLED", path: "CLINIC:clinic.booking", fixLink: "my-website/modules/clinic.booking" }], issues: [] } }), ...quiet);
    renderApp(<MyWebsitePage />, { lang: "en" });
    expect(await screen.findByTestId("mw-state")).toHaveTextContent("Not published");
    expect(screen.getByTestId("mw-url")).toHaveTextContent("https://dr-fixture.test.kiorly.example");
    expect(screen.getByTestId("mw-card-launch")).toBeInTheDocument();
    const list = within(screen.getByTestId("mw-blockers"));
    expect(list.getByText("Your provider profile is not verified yet.")).toBeInTheDocument();
    expect(list.getAllByRole("link", { name: "Fix" })[0]).toHaveAttribute("href", "/pro/profile");
    expect(screen.getByText(/never estimated/)).toBeInTheDocument();
  });

  it("a billing-only member sees the site but gets no editing, launch or publish controls", async () => {
    server.use(org, sites(["BILLING"]), overview(["BILLING"], { draft: { revisionId: "r1", number: 1, state: "DRAFT", version: 2, changeCount: 1, changes: [], staleBase: false }, readiness: { ready: true, blockers: [], issues: [] } }),
      http.get(`${B}/sites/s1/draft`, () => HttpResponse.json({ draft: { revisionId: "r1", number: 1, state: "DRAFT", version: 2, model: { products: [{ product: "CLINIC", enabled: true }], pages: [] } } })), ...quiet);
    renderApp(<MyWebsitePage />, { lang: "en" });
    await screen.findByTestId("mw-state");
    expect(screen.queryByTestId("mw-card-launch")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mw-publish")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mw-appearance-save")).not.toBeInTheDocument();
    expect(await screen.findByText("Only an owner can change roles.")).toBeInTheDocument();
  });

  it("an owner with a ready draft publishes it and unpublish asks to confirm", async () => {
    let published: unknown;
    server.use(org, sites(["OWNER"]), overview(["OWNER"], { publicationState: "LIVE", live: { revisionNumber: 1, publishedAt: "2026-12-21T10:00:00Z", registryApplied: true }, draft: { revisionId: "r2", number: 2, state: "DRAFT", version: 3, changeCount: 1, changes: [{ path: "$.seo.titleI18n.en", change: "CHANGED" }], staleBase: false }, readiness: { ready: true, blockers: [], issues: [] } }),
      http.get(`${B}/sites/s1/draft`, () => HttpResponse.json({ draft: { revisionId: "r2", number: 2, state: "DRAFT", version: 3, model: { products: [{ product: "CLINIC", enabled: true }], pages: [] } } })),
      http.post(`${B}/sites/s1/publish`, async ({ request }) => { published = await request.json(); return HttpResponse.json({ revision: { number: 2 }, registryApplied: true }); }), ...quiet);
    renderApp(<MyWebsitePage />, { lang: "en" });
    expect(await screen.findByTestId("mw-changes")).toHaveTextContent("$.seo.titleI18n.en");
    await userEvent.click(await screen.findByTestId("mw-publish"));
    await waitFor(() => expect(published).toMatchObject({ revisionId: "r2", publishKey: expect.any(String) }));
    await userEvent.click(screen.getByTestId("mw-unpublish"));
    expect(screen.getByTestId("mw-unpublish-confirm")).toBeInTheDocument();
  });

  it("asks for a new section in every language of the site, and names the language a publish blocker is about", async () => {
    const model = { locales: ["ar", "en"], products: [{ product: "CLINIC", enabled: true }], pages: [{ pageId: "pg-home", slug: "", titleI18n: { en: "Home", ar: "الرئيسية" }, visible: true, sections: [] }] };
    server.use(org, sites(["OWNER"]), overview(["OWNER"], { draft: { revisionId: "r1", number: 1, state: "DRAFT", version: 2, changeCount: 1, changes: [], staleBase: false }, readiness: { ready: false, blockers: [{ code: "TRANSLATION_MISSING", path: "seo.descriptionI18n.ar", fixLink: "my-website/pages" }, { code: "TRANSLATION_MISSING", path: "pages[pg-home].titleI18n.ar", fixLink: "my-website/pages" }], issues: [] } }),
      http.get(`${B}/sites/s1/draft`, () => HttpResponse.json({ draft: { revisionId: "r1", number: 1, state: "DRAFT", version: 2, model } })),
      ...quiet);
    renderApp(<MyWebsitePage />, { lang: "en" });
    const list = within(await screen.findByTestId("mw-blockers"));
    expect(list.getAllByRole("listitem")).toHaveLength(1);
    expect(list.getByText("Some text has no Arabic version yet.")).toBeInTheDocument();
    await userEvent.type(await screen.findByTestId("mw-section-title-en"), "Hours");
    await userEvent.type(screen.getByTestId("mw-section-body-en"), "Open daily");
    const add = screen.getByTestId("mw-section-title-en").closest("form")!.querySelector("button[type=submit]") as HTMLButtonElement;
    expect(add).toBeDisabled();
    await userEvent.type(screen.getByTestId("mw-section-title-ar"), "المواعيد");
    await userEvent.type(screen.getByTestId("mw-section-body-ar"), "يوميا");
    expect(add).toBeEnabled();
  });

  it("quick launch runs the five steps and shows the server's timing", async () => {
    const view = (step: string | null, state = "IN_PROGRESS", extra = {}) => ({ run: { runId: "run1", product: "CLINIC", state }, currentStep: step, steps: ["PRESET", "BRAND", "OFFERINGS", "URL", "PREVIEW_PUBLISH"], report: { runId: "run1", state, stepsCompleted: 0, elapsedMs: 42000, activeMs: 30000, failures: 0, assists: 0, targetMs: 300000, withinTarget: state === "PUBLISHED" ? true : null, humanEvidence: false, cohort: "STAFF" }, ...extra });
    const seq = ["BRAND", "OFFERINGS", "URL", "PREVIEW_PUBLISH"]; const sent: Array<{ step: string; input: Record<string, unknown> }> = []; let previewShown = false;
    server.use(org, sites(["OWNER"]), overview(["OWNER"]), ...quiet,
      http.post(`${B}/sites/s1/launch`, () => HttpResponse.json(view("PRESET"), { status: 201 })),
      http.post(`${B}/sites/s1/launch/run1/step`, async ({ request }) => {
        const b = (await request.json()) as { step: string; input: Record<string, unknown> }; sent.push(b);
        if (b.step === "PREVIEW_PUBLISH") { if (!b.input.publish) { previewShown = true; return HttpResponse.json(view("PREVIEW_PUBLISH", "IN_PROGRESS", { preview: { path: "/preview?t=abc", expiresAt: "x" } })); } return HttpResponse.json(view(null, "PUBLISHED")); }
        return HttpResponse.json(view(seq[sent.length - 1]));
      }));
    renderApp(<MyWebsitePage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("mw-launch-start"));
    await userEvent.click(await screen.findByTestId("mw-launch-next")); // PRESET
    await userEvent.click(await screen.findByTestId("mw-launch-next")); // BRAND
    await userEvent.click(await screen.findByLabelText("Consultation")); await userEvent.click(screen.getByTestId("mw-launch-next")); // OFFERINGS
    await userEvent.click(await screen.findByTestId("mw-launch-confirm")); await userEvent.click(screen.getByTestId("mw-launch-next")); // URL
    await userEvent.click(await screen.findByTestId("mw-launch-previewbtn"));
    await waitFor(() => expect(previewShown).toBe(true));
    expect(await screen.findByTestId("mw-launch-preview")).toHaveAttribute("href", "/preview?t=abc");
    await userEvent.click(screen.getByTestId("mw-launch-publish"));
    expect(await screen.findByTestId("mw-launch-done")).toBeInTheDocument();
    expect(screen.getByTestId("mw-launch-timing")).toHaveTextContent("Elapsed 42 s, active 30 s");
    expect(sent.map((s) => s.step)).toEqual(["PRESET", "BRAND", "OFFERINGS", "URL", "PREVIEW_PUBLISH", "PREVIEW_PUBLISH"]);
    expect(sent[2].input).toEqual({ refs: ["svc-consult"] }); expect(sent[3].input).toEqual({ confirm: true });
  });

  it("renders in Arabic right-to-left", async () => {
    server.use(org, sites(["OWNER"]), overview(["OWNER"]), ...quiet);
    renderApp(<MyWebsitePage />, { lang: "ar" });
    expect(await screen.findByText("موقعي")).toBeInTheDocument();
    expect(document.documentElement.dir).toBe("rtl");
    expect(await screen.findByTestId("mw-url")).toHaveAttribute("dir", "ltr");
  });
});

describe("My Website catalogue", () => {
  const files: Record<string, unknown> = { en: mwEn, ar: mwAr, fr: mwFr, es: mwEs };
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
