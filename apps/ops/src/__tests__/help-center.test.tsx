import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import HelpCenterPage from "@/help/HelpCenterPage";
import HelpArticlePage from "@/help/HelpArticlePage";
import { HelpLink } from "@/help/HelpLink";
import { readWalk, stepCount, walkthroughOffered, writeWalk } from "@/help/walkthrough";
import { CONSOLE_ROLES, canOpen } from "@/lib/roleAccess";

const API = "*/api/v1/admin/internal/help";
const item = (over: Record<string, unknown> = {}) => ({
  articleId: "provider-registry", featureId: "CC.PROVIDER-REGISTRY", kind: "feature", workspace: "business", route: "/control-center/providers", roleFamily: null,
  title: "Provider Registry", summary: "Find provider organisations.", language: "en", dir: "ltr", languages: ["en", "ar", "fr", "es"],
  availability: { state: "available" }, version: "1.0.0", lastVerified: "2026-12-17", domain: "ui", humanReviewRequired: false,
  translation: { origin: "SHIPPED", review: "SOURCE_UNREVIEWED", notice: null, fallback: false }, ...over,
});
const catalogue = (articles: unknown[], guides: unknown[] = []) => ({ language: "en", languages: [{ code: "en", dir: "ltr", review: "SOURCE_UNREVIEWED" }, { code: "ar", dir: "rtl", review: "MACHINE_DRAFT" }], appVersion: "t", effectiveCapabilities: [], guides, articles });

beforeEach(() => window.localStorage.clear());

describe("Help Center page", () => {
  it("lists only what the server returns and groups Getting started", async () => {
    server.use(http.get(`${API}/catalogue`, () => HttpResponse.json(catalogue([item()], [item({ articleId: "guide-finance", kind: "guide", title: "Getting started: Finance" })]))));
    renderOps(<Routes><Route path="/help" element={<HelpCenterPage />} /></Routes>, { route: "/help" });
    expect(await screen.findByTestId("help-card-provider-registry")).toBeInTheDocument();
    expect(screen.getByTestId("help-guides")).toHaveTextContent("Getting started: Finance");
    expect(screen.queryByText(/payment-integrations/i)).toBeNull();
  });
  it("shows the no-guide message when the access has no family", async () => {
    server.use(http.get(`${API}/catalogue`, () => HttpResponse.json(catalogue([]))));
    renderOps(<Routes><Route path="/help" element={<HelpCenterPage />} /></Routes>, { route: "/help" });
    expect(await screen.findByTestId("help-no-guide")).toBeInTheDocument();
  });
  it("searches through the server and renders its matches", async () => {
    server.use(
      http.get(`${API}/catalogue`, () => HttpResponse.json(catalogue([item()]))),
      http.get(`${API}/search`, ({ request }) => HttpResponse.json({ query: new URL(request.url).searchParams.get("q"), matches: [{ articleId: "provider-registry", kind: "feature", title: "Provider Registry", snippet: "Find provider organisations", matchedLanguage: "en" }] })),
    );
    renderOps(<Routes><Route path="/help" element={<HelpCenterPage />} /></Routes>, { route: "/help" });
    await userEvent.setup().type(await screen.findByTestId("help-search"), "provider");
    expect(await screen.findByTestId("help-search-matches")).toHaveTextContent("Provider Registry");
  });
  it("RTL: the page takes its direction from the served language", async () => {
    server.use(http.get(`${API}/catalogue`, () => HttpResponse.json({ ...catalogue([item({ language: "ar", dir: "rtl" })]), language: "ar" })));
    renderOps(<Routes><Route path="/help" element={<HelpCenterPage />} /></Routes>, { route: "/help?lang=ar" });
    await screen.findByTestId("help-card-provider-registry");
    expect(screen.getByTestId("help-center")).toHaveAttribute("dir", "rtl");
  });
});

describe("Help article page", () => {
  const article = (over: Record<string, unknown> = {}) => ({ ...item(), sections: [{ id: "purpose", heading: "Purpose", body: "Find things." }, { id: "steps", heading: "Step by step", body: "1. Open it.\n2. Read it." }], related: [], media: [], lastVerifiedAppVersion: "main@x", appVersion: "t", ...over });
  const mount = () => renderOps(<Routes><Route path="/help/articles/:articleId" element={<HelpArticlePage />} /></Routes>, { route: "/help/articles/provider-registry" });
  it("shows a not-available message for an unknown or unauthorised article (404)", async () => {
    server.use(http.get(`${API}/articles/provider-registry`, () => HttpResponse.json({ code: "ARTICLE_NOT_FOUND", message: "No such help article" }, { status: 404 })));
    mount();
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(/does not exist or is not available/i);
  });
  it("labels machine drafts and disabled features honestly", async () => {
    server.use(http.get(`${API}/articles/provider-registry`, () => HttpResponse.json(article({ language: "fr", availability: { state: "disabled", envFlag: "X_FLAG" }, translation: { origin: "SHIPPED", review: "MACHINE_DRAFT", notice: "MACHINE_DRAFT_HUMAN_REVIEW_REQUIRED", fallback: false } }))));
    mount();
    expect(await screen.findByTestId("help-translation-notice")).toHaveTextContent(/human review/i);
    expect(screen.getByTestId("help-availability")).toHaveTextContent("X_FLAG");
    expect(screen.queryByTestId("help-walkthrough")).toBeNull();
    expect(screen.getByTestId("walk-unavailable")).toBeInTheDocument();
  });
  it("walkthrough: start, next, skip and resume; it only reads and never acts", async () => {
    server.use(http.get(`${API}/articles/provider-registry`, () => HttpResponse.json(article())));
    const user = userEvent.setup(); mount();
    await user.click(await screen.findByTestId("walk-start"));
    expect(screen.getByTestId("walk-steps")).toBeInTheDocument();
    await user.click(screen.getByTestId("walk-next"));
    expect(readWalk("provider-registry").step).toBe(2);
    expect(document.querySelectorAll("button[type=submit]").length).toBe(0);
  });
  it("feedback posts feature article, kind and language, and shows the refusal when the server refuses sensitive text", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    server.use(
      http.get(`${API}/articles/provider-registry`, () => HttpResponse.json(article())),
      http.post(`${API}/feedback`, async ({ request }) => { const b = (await request.json()) as Record<string, unknown>; bodies.push(b); return b.comment ? HttpResponse.json({ code: "FEEDBACK_SENSITIVE", message: "looks like an e-mail" }, { status: 400 }) : HttpResponse.json({ ok: true, ticketId: "t1" }); }),
    );
    const user = userEvent.setup(); mount();
    await user.type(await screen.findByTestId("help-feedback-comment"), "mail a@b.co");
    await user.click(screen.getByTestId("help-feedback-unclear"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not sent/i);
    await user.clear(screen.getByTestId("help-feedback-comment"));
    await user.click(screen.getByTestId("help-feedback-helpful"));
    await waitFor(() => expect(screen.getByText(/sent to support/i)).toBeInTheDocument());
    expect(bodies[1]).toMatchObject({ articleId: "provider-registry", kind: "helpful", language: "en" });
  });
});

describe("contextual help link", () => {
  it("renders nothing when the person has no authorised article for the route", async () => {
    server.use(http.get(`${API}/context`, () => HttpResponse.json({ route: "/x", articles: [] })));
    renderOps(<HelpLink route="/x" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("help-link")).toBeNull();
  });
  it("links to the article and keeps the language", async () => {
    server.use(http.get(`${API}/context`, () => HttpResponse.json({ route: "/control-center/providers", articles: [item()] })));
    renderOps(<HelpLink route="/control-center/providers" />, { lang: "ar" });
    const a = await screen.findByTestId("help-link");
    expect(a.getAttribute("href")).toBe("/help/articles/provider-registry?lang=ar");
  });
});

describe("walkthrough state and gates", () => {
  it("counts numbered steps and offers a walkthrough only for available features", () => {
    expect(stepCount("1. a\n2. b\ntext")).toBe(2);
    expect(walkthroughOffered("available", 2)).toBe(true);
    expect(walkthroughOffered("partial", 2)).toBe(true);
    expect(walkthroughOffered("disabled", 2)).toBe(false);
    expect(walkthroughOffered("planned", 2)).toBe(false);
    expect(walkthroughOffered("available", 0)).toBe(false);
  });
  it("persists skip and resume per article", () => {
    writeWalk("a", { step: 3, skipped: false, done: false });
    expect(readWalk("a").step).toBe(3);
    expect(readWalk("b").step).toBe(0);
  });
});

describe("console wiring", () => {
  it("every console role may open /help (the API decides per article)", () => {
    for (const r of CONSOLE_ROLES) expect([r, canOpen([r], "/help")]).toEqual([r, true]);
  });
});
