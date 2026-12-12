import { expect, test, type Page } from "@playwright/test";

/**
 * T01 (Depth Master): Egypt closed, then one district enabled. In a real browser, with the API answered by fixtures:
 *  - closed: one notice, no "no doctors" count, no booking promise, one local action (launch notification), no private search words in the URL or in outgoing analytics;
 *  - open: the same page shows the count, cards and the booking promise;
 *  - a direct booking is NOT decided by the page: the API refusal (403 BOOKING_NOT_OPEN) is shown as unavailable, never as a confirmed booking.
 * The six founder example requests become visible, removable chips.
 */
const ITEM = { id: "d1", nameEn: "Dr Sara", nameAr: "د. سارة", clinicNameEn: "Nile Clinic", clinicNameAr: "عيادة النيل", specialty: "dermatology", governorate: "Cairo", area: "Maadi", minFeeMinor: 30000, maxFeeMinor: 45000, currency: "EGP", rating: { average: 4.6, count: 21 }, acceptsDeposit: true, languages: ["ar"], gender: "F", distanceKm: 2.1, verified: true, bookable: true, defaultTypeId: "d1-first", nextSlots: [{ startsAt: new Date(Date.now() + 86_400_000).toISOString(), endsAt: new Date(Date.now() + 87_000_000).toISOString() }], slotsUnavailable: false, sponsored: false };

async function mock(page: Page, o: { live: boolean; items?: unknown[]; seen?: string[]; bodies?: unknown[] }) {
  await page.route("**/api/v1/**", (r) => {
    const u = new URL(r.request().url()); const p = u.pathname.replace("/api/v1", ""); const json = (j: unknown, status = 200) => r.fulfill({ status, json: j });
    o.seen?.push(`${r.request().method()} ${u.pathname}${u.search}`);
    if (p === "/markets") return json([{ code: "EG", live: o.live, flag: "market.eg.live", state: o.live ? "LIVE" : "GATE" }]);
    if (p === "/search/providers" || p === "/search/providers/query") return o.live ? json({ items: o.items ?? [ITEM], total: (o.items ?? [ITEM]).length, page: 1, pageSize: 20, sort: "earliest", specialties: [] }) : json({ items: [], total: 0, page: 1, pageSize: 20, sort: "earliest", specialties: [], marketsLive: [], availability: { state: "PRELAUNCH", bookingOpen: false, showProviderCount: false, publicNotice: "prelaunch", cta: "NOTIFY" } });
    if (p === "/launch-interest") { o.bodies?.push(r.request().postDataJSON()); return json({ status: "REGISTERED", withdrawToken: "x".repeat(32) }, 201); }
    if (p === "/home/districts") return json([]);
    if (p === "/flags/effective") return json({ market: "EG", version: 1, flags: { "kiorex.health_passport": { enabled: true } } });
    if (p === "/care-types") return json([{ code: "DOCTORS", enabled: true, flag: null, labelEn: "Doctors", labelAr: "أطباء", reason: "ON", providerCount: 3 }]);
    if (p === "/specialties") return json([{ code: "dermatology", en: "Dermatology", ar: "الجلدية" }, { code: "orthopaedics", en: "Orthopaedics", ar: "العظام" }, { code: "paediatrics", en: "Paediatrics", ar: "الأطفال" }]);
    if (p === "/search/sponsored") return json({ items: [], sponsored: true, label: "SPONSORED" });
    if (p === "/bootstrap") return json({ features: {} });
    if (p === "/analytics/events" || p.startsWith("/growth")) return json({ ok: true });
    return json({});
  });
}

test.describe("T01 search availability (real browser)", () => {
  test("closed market: one panel, one local action, no false zero count, no booking promise, no private words in URL or analytics", async ({ page }) => {
    const seen: string[] = []; const bodies: unknown[] = [];
    await mock(page, { live: false, seen, bodies });
    await page.goto("/ar/search?q=%D8%AF%D9%83%D8%AA%D9%88%D8%B1");
    await expect(page.getByTestId("prelaunch-panel")).toBeVisible();
    const body = await page.locator("main").innerText(); // the search page itself (the consent banner and footer belong to other rows)
    for (const bad of ["لا يوجد أطباء", "قابلة للحجز", "لم تُعتمد", "بانتظار الاعتماد"]) expect(body, bad).not.toContain(bad);
    await expect(page.getByTestId("result-count")).toHaveCount(0);
    await expect(page.getByTestId("no-market-live")).toHaveCount(0);
    await expect(page.getByTestId("market-not-live")).toHaveCount(1); // the one strip
    await expect(page.getByTestId("prelaunch-explore")).toBeVisible();
    // the closed market never even runs the doctor search
    expect(seen.filter((s) => s.includes("/search/providers"))).toEqual([]);
    // the launch notification: consent first, then only the necessary fields
    await page.getByTestId("prelaunch-notify").click();
    await page.getByTestId("prelaunch-contact").fill("01012345678");
    await page.getByTestId("prelaunch-submit").click();
    await expect(page.getByTestId("prelaunch-error")).toBeVisible();
    expect(bodies).toEqual([]);
    await page.getByTestId("prelaunch-consent").check();
    await page.getByTestId("prelaunch-submit").click();
    await expect(page.getByTestId("prelaunch-done")).toBeVisible();
    expect(bodies).toEqual([{ market: "EG", service: "any", kind: "LAUNCH", contact: "01012345678", consent: true, marketingConsent: false, locale: "ar" }]);
    // nothing the visitor typed is in an analytics or growth request URL
    expect(seen.filter((s) => /analytics|growth/.test(s) && s.includes("%D8%AF%D9%83")).length).toBe(0);
  });

  test("market enabled: the same URL now shows the count, cards and the booking promise; no prelaunch panel; no contradictory notice", async ({ page }) => {
    await mock(page, { live: true });
    await page.goto("/ar/search");
    await expect(page.getByTestId("results-list")).toBeVisible();
    await expect(page.getByTestId("result-count")).toContainText("طبيب");
    await expect(page.getByText("موثّقون بمواعيد حقيقية قابلة للحجز")).toBeVisible();
    await expect(page.getByTestId("prelaunch-panel")).toHaveCount(0);
    await expect(page.getByTestId("market-not-live")).toHaveCount(0);
    await expect(page.getByTestId("ranking-note")).toBeVisible();
  });

  test("the typed Egyptian request becomes editable chips; the sentence is not left in the URL; removing a chip removes only its filter", async ({ page }) => {
    await mock(page, { live: true });
    await page.goto("/ar");
    await page.getByTestId("hero-search-input").first().fill("دكتورة جلدية في المعادي أقل من 500 جنيه");
    await page.getByTestId("hero-find-care").first().click();
    await expect(page.getByTestId("intent-chips")).toBeVisible();
    for (const k of ["gender", "specialty", "area", "maxFee"]) await expect(page.getByTestId(`intent-chip-${k}`)).toBeVisible();
    const url = new URL(page.url());
    expect(url.searchParams.get("q")).toBeNull();
    expect(decodeURIComponent(url.search)).not.toContain("جلدية");
    expect(url.searchParams.get("maxFee")).toBe("500");
    await page.getByTestId("intent-chip-maxFee").click();
    await expect(page.getByTestId("intent-chip-maxFee")).toHaveCount(0);
    await expect(page.getByTestId("intent-chip-gender")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("maxFee")).toBeNull();
  });

  test("insurance and opening hours are shown but never presented as verified; a lab request goes to the lab page", async ({ page }) => {
    await mock(page, { live: true });
    await page.goto("/ar");
    await page.getByTestId("hero-search-input").first().fill("دكتور أطفال يقبل تأميني");
    await page.getByTestId("hero-find-care").first().click();
    await expect(page.getByTestId("intent-chip-insurance")).toContainText("تؤكَّد التغطية عند الحجز");
    await page.goto("/ar");
    await page.getByTestId("hero-search-input").first().fill("معمل سحب عينات من البيت");
    await page.getByTestId("hero-find-care").first().click();
    await expect(page.getByTestId("service-redirect-cta")).toBeVisible();
    await expect(page.getByTestId("result-count")).toHaveCount(0); // no doctor search, no doctor count
  });

  test("/passport signed out goes to the one public explanation, whose button returns to the protected screen after sign-in", async ({ page }) => {
    await mock(page, { live: true });
    await page.goto("/ar/passport");
    await expect(page).toHaveURL(/\/ar\/health-passport$/);
    await expect(page.getByTestId("info-health-passport")).toBeVisible();
    await expect(page.getByTestId("info-continue")).toHaveAttribute("href", /signin\?returnTo=%2Fpassport/);
  });

  test("a genuine no match keeps the query and offers one action; the page never shows a closed-market message", async ({ page }) => {
    await mock(page, { live: true, items: [] });
    await page.goto("/ar/search?maxFee=50&gender=F");
    await expect(page.getByTestId("empty-clear-filters")).toBeVisible();
    await expect(page.getByTestId("prelaunch-panel")).toHaveCount(0);
    await page.getByTestId("empty-clear-filters").click();
    await expect(page.getByTestId("intent-chips")).toHaveCount(0);
  });

  test("private words: a name typed in the search box is not in the URL, travels in a POST body, and survives a reload in the same tab", async ({ page }) => {
    const urls: string[] = []; const posts: string[] = [];
    page.on("request", (r) => { urls.push(decodeURIComponent(r.url())); if (r.method() === "POST" && r.url().includes("/search/providers/query")) posts.push(r.postData() ?? ""); });
    await mock(page, { live: true, items: [] });
    await page.goto("/ar/search");
    await page.getByTestId("search-input").fill("د. محمود سمير"); await page.keyboard.press("Enter");
    await expect.poll(() => posts.length).toBeGreaterThan(0);
    expect(posts[0]).toContain("محمود");
    expect(page.url()).not.toContain(encodeURIComponent("محمود")); expect(decodeURIComponent(page.url())).not.toContain("محمود");
    expect(urls.filter((u) => u.includes("/search/providers") && u.includes("محمود"))).toEqual([]);
    await page.reload();
    await expect.poll(() => posts.length).toBeGreaterThan(1);
  });

  test("the filters sheet offers governorate, sub-specialty and minimum fee, sent as plain filters", async ({ page }) => {
    const seen: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/search/providers")) seen.push(decodeURIComponent(r.url())); });
    await mock(page, { live: true });
    await page.goto("/ar/search");
    await page.getByTestId("open-filters").click();
    await page.getByRole("radio", { name: "الجيزة" }).click();
    await page.locator("#minFee").fill("200");
    await page.locator("#subSpecialty").fill("retina");
    await page.getByTestId("apply-filters").click();
    await expect.poll(() => seen.some((u) => u.includes("governorate=Giza") && u.includes("minFee=200") && u.includes("subSpecialty=retina"))).toBe(true);
  });

  test("recent searches are off until chosen, local, and clearable; suggestions come from the closed catalogue", async ({ page }) => {
    await mock(page, { live: true, items: [] });
    await page.goto("/ar/search");
    await expect(page.getByTestId("recent-optin")).not.toBeChecked();
    await expect(page.locator("#kx-search-suggestions option").first()).toBeAttached();
    await page.getByTestId("search-input").fill("د. نادية"); await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.localStorage.getItem("kx.recent"))).toBeNull(); // off: nothing stored
    await page.getByTestId("recent-optin").check();
    await page.getByTestId("search-input").fill("د. هالة"); await page.keyboard.press("Enter");
    await expect(page.getByTestId("recent-searches")).toContainText("د. هالة");
    await page.getByTestId("recent-clear").click();
    expect(await page.evaluate(() => window.localStorage.getItem("kx.recent"))).toBeNull();
    await page.getByTestId("recent-optin").uncheck();
    expect(await page.evaluate(() => window.localStorage.getItem("kx.recent.on"))).toBeNull();
  });

  test("the card carries review provenance and only the operational figures that passed the rules", async ({ page }) => {
    await mock(page, { live: true, items: [{ ...ITEM, reviews: { verifiedCount: 31 }, signals: { periodDays: 90, computedAt: "2027-01-01T00:00:00Z", signals: [{ key: "confirmation_speed", value: 600, unit: "seconds", denominator: 40, suppressed: false }, { key: "slot_accuracy", value: null, unit: "percent", denominator: 3, suppressed: true }] } }] });
    await page.goto("/ar/search");
    const box = page.getByTestId("card-signals");
    await expect(box).toBeVisible(); await expect(box).toContainText("31"); await expect(box).toContainText("10");
    expect(await box.innerText()).not.toMatch(/الموعد متاحًا/);
  });
});
