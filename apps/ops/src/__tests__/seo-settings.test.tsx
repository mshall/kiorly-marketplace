import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import SeoSettingsPage from "@/pages/SeoSettingsPage";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import { canOpen } from "@/lib/roleAccess";

const empty = { meta: { routes: {}, entities: {} }, indexing: { routes: {}, noindexPaths: [], canonicalOverrides: [], structuredData: {} }, robots: { disallow: [] }, redirects: { rules: [] }, verification: {}, analytics: {} };
const overview = (extra: Record<string, unknown> = {}) => ({
  surface: "kiorly-marketplace", effective: { ...empty, versions: { META: 0, INDEXING: 0, ROBOTS: 0, REDIRECTS: 0, VERIFICATION: 0, ANALYTICS: 0 }, updatedAt: null }, canWrite: true, makerChecker: ["ROBOTS", "REDIRECTS"], signed: false, pending: [],
  history: { META: [], INDEXING: [], ROBOTS: [], REDIRECTS: [], VERIFICATION: [], ANALYTICS: [] }, ...extra,
});
function api(posts: { url: string; body: unknown }[], validate: () => Response = () => HttpResponse.json({ ok: true, issues: [] }), ov = overview()) {
  server.use(
    http.get("/api/v1/admin/seo-settings/:surface", () => HttpResponse.json(ov)),
    http.post("/api/v1/admin/seo-settings/:surface/:section/validate", validate),
    http.post("/api/v1/admin/seo-settings/:surface/:section", async ({ request }) => { posts.push({ url: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({ id: "v1", status: "ACTIVE" }, { status: 201 }); }),
    http.post("/api/v1/admin/seo-settings/:surface/versions/:id/:action", async ({ request }) => { posts.push({ url: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({ id: "v1", status: "ACTIVE" }); }),
  );
}

describe("SEO settings page", () => {
  it("route access: marketing and kiorly_marketing open /seo; finance does not", () => {
    expect(canOpen(["marketing"], "/seo")).toBe(true); expect(canOpen(["kiorly_marketing"], "/seo")).toBe(true); expect(canOpen(["finance"], "/seo")).toBe(false);
  });

  it("saves a verification token with a reason, after the API validated it", async () => {
    const posts: { url: string; body: unknown }[] = []; api(posts);
    renderOps(<SeoSettingsPage />, { route: "/seo" });
    await userEvent.click(await screen.findByTestId("seo-tab-VERIFICATION"));
    await userEvent.type(screen.getByLabelText("Google site verification"), "abcdEFGH1234");
    const save = screen.getByTestId("seo-save"); expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Reason for this change"), "Search Console property");
    await userEvent.click(save);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({ url: "/api/v1/admin/seo-settings/kiorly-marketplace/VERIFICATION", body: { payload: { google: "abcdEFGH1234" }, reason: "Search Console property" } });
  });

  it("redirects are proposed for a second person, and validation issues are listed without saving", async () => {
    const posts: { url: string; body: unknown }[] = [];
    api(posts, () => HttpResponse.json({ ok: false, issues: [{ path: "$.rules[0].to", code: "PATH", message: "a 301 needs a target path on this site" }] }));
    renderOps(<SeoSettingsPage />, { route: "/seo" });
    await userEvent.click(await screen.findByTestId("seo-tab-REDIRECTS"));
    expect(screen.getByTestId("seo-save")).toHaveTextContent("Propose for approval");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.type(screen.getByLabelText("From path"), "/en/eg/old");
    await userEvent.type(screen.getByLabelText("Reason for this change"), "renamed");
    await userEvent.click(screen.getByTestId("seo-save"));
    expect(await screen.findByTestId("seo-issues")).toHaveTextContent("a 301 needs a target path on this site");
    expect(posts).toHaveLength(0);
  });

  it("a pending version can be approved by someone else; the maker sees withdraw only", async () => {
    const posts: { url: string; body: unknown }[] = [];
    const row = (createdBy: string, id: string) => ({ id, surface: "kiorly-marketplace", section: "ROBOTS", version: 2, status: "PENDING_APPROVAL", checksum: "x", createdBy, createdAt: "2026-12-03T10:00:00Z", decidedBy: null, decidedAt: null, reason: "block promo", decisionNote: null });
    api(posts, undefined, overview({ pending: [row("someone-else", "p1"), row("test-ops-1", "p2")] }));
    renderOps(<SeoSettingsPage />, { route: "/seo" });
    const pending = await screen.findByTestId("seo-pending");
    const items = within(pending).getAllByRole("listitem");
    expect(within(items[1]!).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(items[1]!).getByRole("button", { name: "Withdraw" })).toBeInTheDocument();
    await userEvent.click(within(items[0]!).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts.map((p) => p.url)).toEqual(["/api/v1/admin/seo-settings/kiorly-marketplace/versions/p1/approve"]));
  });

  it("Arabic: the page renders right to left text from the Arabic catalogue", async () => {
    api([]);
    renderOps(<SeoSettingsPage />, { route: "/seo", lang: "ar" });
    expect(await screen.findByText("إعدادات محركات البحث")).toBeInTheDocument();
    expect(screen.getByTestId("seo-surface-kiorly-site")).toHaveTextContent("موقع كيورلي");
  });
});
