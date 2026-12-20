import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import RateServicePage from "@/pages/RateServicePage";
import ProviderReviewsPage from "@/pages/ProviderReviewsPage";
import { RatingBadge } from "@/components/feedback/RatingBadge";
import { typeFromSlug, providerReviewsPath } from "@/api/feedback";

// Patient feedback engine (contracts 1.64.0): one review form for every provider type, the profile reviews section and the listing badge. Mocked API.
const at = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const form = (o: Record<string, unknown> = {}) => ({
  providerType: "RADIOLOGY", providerName: { en: "Demo Imaging", ar: "مركز أشعة تجريبي" }, source: "PRODUCT_INVITATION", completed: true, editable: true, askRecommend: true,
  config: {
    version: 1, maxComment: 1000, maxTags: 8,
    dimensions: [{ key: "overall", en: "Overall satisfaction", ar: "الرضا العام", required: true }, { key: "comfort", en: "Comfort during the scan", ar: "الراحة أثناء الأشعة", required: false }, { key: "recommend", en: "Would recommend", ar: "أنصح به", required: false }],
    tags: [{ key: "calm_staff", en: "Calm, reassuring staff", ar: "طاقم هادئ ومطمئن", tone: "POSITIVE" }, { key: "long_wait", en: "Long wait", ar: "انتظار طويل", tone: "NEGATIVE" }],
  },
  review: null, ...o,
});
const own = (o: Record<string, unknown> = {}) => ({ id: "rv_1", providerType: "RADIOLOGY", overall: 5, dimensions: { overall: 5 }, tags: [], comment: null, commentState: "NONE", status: "VISIBLE", recommendNps: null, reply: null, editableUntil: at(7), createdAt: at(0), ...o });

describe("review form (contracts 1.64.0)", () => {
  const page = (route = "/review/sv1token", lang: "en" | "ar" = "en") => renderApp(<Routes><Route path="/review/:token" element={<RateServicePage />} /><Route path="/rate/:kind/:id" element={<RateServicePage />} /></Routes>, { lang, route });

  it("asks overall first, then the provider type's own questions and tags; sends one review with the 0-10 answer", async () => {
    let body: { overall?: number } | undefined;
    server.use(
      http.get("/api/v1/feedback/invite/:token", () => HttpResponse.json(form())),
      http.post("/api/v1/feedback/check", () => HttpResponse.json({ outcome: "OK", categories: [], stripped: [] })),
      http.post("/api/v1/feedback/invite/:token", async ({ request }) => { body = (await request.json()) as { overall: number }; return HttpResponse.json({ review: own({ overall: body.overall }), outcome: "PUBLISHED", stripped: [] }); }),
    );
    page();
    expect(await screen.findByTestId("feedback-provider")).toHaveTextContent("Demo Imaging");
    expect(screen.getByTestId("feedback-type")).toHaveTextContent("Imaging exam");
    expect(screen.getByTestId("fb-dim-comfort")).toHaveTextContent("Comfort during the scan");
    expect(screen.queryByTestId("fb-dim-recommend")).toBeNull(); // the 0-10 question replaces the recommend stars on product links
    await userEvent.click(screen.getByTestId("fb-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose an overall rating");
    await userEvent.click(screen.getByTestId("fb-overall-4"));
    expect(screen.getByTestId("fb-overall-4")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByTestId("fb-dim-comfort-stars-5"));
    await userEvent.click(screen.getByTestId("fb-tag-calm_staff"));
    expect(screen.getByTestId("fb-tag-calm_staff")).toHaveAttribute("aria-pressed", "true");
    await userEvent.type(screen.getByTestId("fb-comment"), "Calm and quick");
    await userEvent.click(screen.getByTestId("fb-nps-9"));
    await userEvent.click(screen.getByTestId("fb-submit"));
    expect(await screen.findByTestId("fb-thanks")).toHaveTextContent("Thank you");
    expect(body).toEqual({ overall: 4, dimensions: { comfort: 5, recommend: 5 }, tags: ["calm_staff"], comment: "Calm and quick", recommendNps: 9, locale: "en" });
  });

  it("stars move with the arrow keys (one tab stop)", async () => {
    server.use(http.get("/api/v1/feedback/invite/:token", () => HttpResponse.json(form())));
    page();
    const first = await screen.findByTestId("fb-overall-1");
    first.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(screen.getByTestId("fb-overall-3")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("fb-overall-3")).toHaveFocus();
    expect(screen.getAllByRole("radio").filter((r) => r.closest("[data-testid='fb-overall']") && r.getAttribute("tabindex") === "0")).toHaveLength(1);
  });

  it("asks kindly to rephrase offensive wording (AR), notes stripped personal data, and says a held comment waits for a check", async () => {
    server.use(
      http.get("/api/v1/feedback/services/:kind/:id", () => HttpResponse.json(form({ source: "KIORLY_ORDER", askRecommend: false }))),
      http.post("/api/v1/feedback/check", async ({ request }) => { const b = (await request.json()) as { comment: string }; return HttpResponse.json(/01\d{9}/.test(b.comment) ? { outcome: "OK", categories: [], stripped: ["PHONE"] } : { outcome: "NEEDS_REPHRASE", categories: ["PROFANITY"], stripped: [] }); }),
      http.post("/api/v1/feedback/services/:kind/:id", () => HttpResponse.json({ review: own({ commentState: "PENDING_MODERATION", status: "PENDING_MODERATION" }), outcome: "PENDING_MODERATION", stripped: [] })),
    );
    page("/rate/imaging/kx_ib_1", "ar");
    await screen.findByTestId("fb-comment");
    expect(document.documentElement.dir).toBe("rtl");
    await userEvent.type(screen.getByTestId("fb-comment"), "كلام مش لطيف");
    expect(await screen.findByTestId("fb-rephrase", undefined, { timeout: 3000 })).toHaveTextContent("إعادة صياغته");
    await userEvent.clear(screen.getByTestId("fb-comment"));
    await userEvent.type(screen.getByTestId("fb-comment"), "كلموني 01012345678");
    expect(await screen.findByTestId("fb-stripped", undefined, { timeout: 3000 })).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("fb-overall-2"));
    await userEvent.click(screen.getByTestId("fb-submit"));
    expect(await screen.findByTestId("fb-thanks-outcome")).toHaveAttribute("data-outcome", "PENDING_MODERATION");
  });

  it("an expired invitation says so; a closed edit window says so", async () => {
    server.use(http.get("/api/v1/feedback/invite/:token", () => HttpResponse.json({ code: "SURVEY_EXPIRED", message: "x" }, { status: 410 })));
    const r = page(); expect(await screen.findByTestId("fb-load-error")).toHaveTextContent("expired"); r.unmount();
    server.use(http.get("/api/v1/feedback/invite/:token", () => HttpResponse.json(form({ review: own({ editableUntil: at(-1) }), editable: false }))));
    page(); expect(await screen.findByTestId("fb-closed")).toBeInTheDocument();
  });
});

describe("provider reviews profile (contracts 1.64.0)", () => {
  const summary = { providerType: "PHARMACY", providerRef: "ph_1", average: 4.62, count: 37, distribution: { "1": 0, "2": 1, "3": 2, "4": 7, "5": 27 }, dimensions: [{ key: "availability", en: "Medicines available", ar: "توفر الأدوية", average: 4.7 }], isNew: false, newBelowCount: 3, tags: [] };
  const review = (o: Record<string, unknown> = {}) => ({ id: "rv_1", overall: 5, dimensions: {}, tags: [{ key: "fast_delivery", en: "Fast delivery", ar: "توصيل سريع", tone: "POSITIVE" }], comment: "Everything in stock", author: "Sara M.", verified: true, providerType: "PHARMACY", reply: { text: "Thank you!", at: at(0) }, createdAt: at(-2), edited: false, ...o });

  it("shows average, count, distribution, aspects, verified reviews with the reply; filters and reports", async () => {
    const seen: string[] = []; let reported: unknown;
    server.use(
      http.get("/api/v1/feedback/providers/:type/:ref/summary", () => HttpResponse.json(summary)),
      http.get("/api/v1/feedback/providers/:type/:ref/reviews", ({ request }) => { seen.push(new URL(request.url).search); return HttpResponse.json({ page: 1, pageSize: 10, total: 1, items: [review()] }); }),
      http.post("/api/v1/feedback/reviews/:id/report", async ({ request }) => { reported = await request.json(); return HttpResponse.json({ status: "REPORTED" }); }),
    );
    renderApp(<Routes><Route path="/providers/:type/:ref" element={<ProviderReviewsPage />} /></Routes>, { lang: "en", route: providerReviewsPath("PHARMACY", "ph_1") });
    expect(await screen.findByTestId("rating-average")).toHaveTextContent("4.6");
    expect(screen.getByTestId("rating-count")).toHaveTextContent("37 verified ratings");
    expect(screen.getByTestId("aspect-availability")).toHaveTextContent("Medicines available");
    const item = await screen.findByTestId("public-review");
    expect(within(item).getByText("Sara M.")).toBeInTheDocument();
    expect(within(item).getByTestId("verified-visit")).toHaveTextContent("Verified visit");
    expect(within(item).getByTestId("provider-reply")).toHaveTextContent("Thank you!");
    await userEvent.click(screen.getByTestId("filter-stars-5"));
    await waitFor(() => expect(seen.some((q) => q.includes("stars=5"))).toBe(true));
    await userEvent.selectOptions(screen.getByTestId("reviews-sort"), "lowest");
    await waitFor(() => expect(seen.some((q) => q.includes("sort=lowest"))).toBe(true));
    await userEvent.click(within(await screen.findByTestId("public-review")).getByTestId("report-open"));
    await userEvent.click(await screen.findByLabelText("Looks fake or paid"));
    await userEvent.click(screen.getByTestId("report-send"));
    expect(await screen.findByTestId("report-sent")).toBeInTheDocument();
    expect(reported).toEqual({ reason: "FAKE" });
  });

  it("an unknown provider type is not found; slugs map to types", () => {
    expect(typeFromSlug("clinic-doctor")).toBe("CLINIC_DOCTOR");
    expect(typeFromSlug("radiology")).toBe("RADIOLOGY");
    expect(typeFromSlug("hospital")).toBeNull();
  });
});

describe("listing badge: small-sample rule", () => {
  it("shows New under the threshold and stars with average and count above it (Arabic digits in Arabic)", () => {
    const r = renderApp(<RatingBadge average={5} count={2} />, { lang: "en" });
    expect(screen.getByTestId("rating-badge-new")).toHaveTextContent("New"); r.unmount();
    renderApp(<RatingBadge average={4.6} count={37} />, { lang: "en" });
    expect(screen.getByTestId("rating-badge")).toHaveAccessibleName("Rated 4.6 out of 5 from 37 reviews");
  });
});
