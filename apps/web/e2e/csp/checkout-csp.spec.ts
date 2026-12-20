import { expect, test, type Page } from "@playwright/test";

/**
 * Kiorly Pay threat 5, checkout script integrity, on the production build: every checkout and payment page loads scripts from this origin only, the document's
 * Content-Security-Policy is strict (hashed inline scripts, no unsafe-inline or unsafe-eval, no inline handlers) and nothing the app does violates it, and a script
 * injected from an unlisted origin, an unhashed inline script or an inline handler is blocked. Fails if a checkout page loads an unlisted script origin.
 */
const SELF = "http://localhost:5981";
const ALLOWED_SCRIPT_ORIGINS = [SELF]; // add an origin here only together with its script-src entry and Subresource Integrity
const ISSUER = "http://localhost:4978"; // the build's VITE_OIDC_AUTHORITY
const PAYMENT = { id: "pay_fx", orchestrated: true, state: "REQUIRES_ACTION", amount: { amountMinor: 15000, currency: "EGP" }, refundedMinor: 0, method: "card", subject: { kind: "BOOKING_DEPOSIT", id: "bk_fx" }, refunds: [], createdAt: "2027-01-01T10:00:00.000Z",
  nextAction: { type: "redirect", url: "https://pay.synthetic.invalid/session", method: "POST", fields: { session: "s_1" } } };

async function setup(page: Page) {
  const user = { id_token: "x", access_token: "synthetic.token.value", token_type: "Bearer", scope: "openid", profile: { sub: "csp_patient", name: "Synthetic", iss: ISSUER, aud: "kiorly-web", kx_roles: ["patient"] }, expires_at: Math.floor(Date.now() / 1000) + 3600 };
  await page.addInitScript(([k, v]) => {
    try { sessionStorage.setItem(k, v); localStorage.setItem("kx-lang", "en"); } catch { /* storage unavailable */ }
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
  }, [`oidc.user:${ISSUER}:kiorly-web`, JSON.stringify(user)]);
  await page.route("**/api/**", (r) => {
    const u = new URL(r.request().url()).pathname;
    if (u.endsWith("/me/payments/pay_fx")) return r.fulfill({ json: PAYMENT });
    if (u.endsWith("/me/saved-methods")) return r.fulfill({ json: { savedMethods: [{ id: "pmt_1", methodFamily: "card", brand: "VISA", last4: "4242", expMonth: 12, expYear: 2030, mitAllowed: false, status: "ACTIVE", createdAt: "2027-01-01T00:00:00.000Z" }] } });
    if (u.endsWith("/me/refunds")) return r.fulfill({ json: { refunds: [] } });
    return r.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "fixture" } });
  });
  await page.route(`${ISSUER}/**`, (r) => r.fulfill({ status: 404, body: "" }));
  const scripts: string[] = [];
  page.on("request", (q) => { if (["script", "worker"].includes(q.resourceType()) || /\.m?js(\?|$)/.test(new URL(q.url()).pathname)) scripts.push(q.url()); });
  const consoleCsp: string[] = [];
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) consoleCsp.push(m.text()); });
  return { scripts, consoleCsp };
}
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

for (const [name, path, ready] of [
  ["payment page with a provider POST redirect", "/en/payments/pay_fx", "pay-action-redirect"],
  ["payments and refunds account page", "/en/account/payments", "account-payments"],
  ["booking checkout", "/en/checkout/bk_fx", "main"],
  ["sign-in first screen (prerendered)", "/en/signin", "entry"],
] as const) {
  test(`${name}: scripts from this origin only, strict policy, no violation`, async ({ page }) => {
    const { scripts, consoleCsp } = await setup(page);
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await (ready === "main" ? page.locator("main").waitFor() : page.getByTestId(ready).waitFor());
    await page.waitForTimeout(500);
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
    expect(policy).toMatch(/script-src 'self'( 'sha256-[A-Za-z0-9+/=]+')+;/);
    const scriptSrc = /(?:^|;\s*)script-src ([^;]*)/.exec(policy ?? "")?.[1] ?? "";
    expect(scriptSrc).not.toMatch(/unsafe-inline|unsafe-eval|\*|https:|data:|blob:/); // only this origin and exact hashes
    expect(policy).toContain("script-src-attr 'none'"); expect(policy).toContain("object-src 'none'");
    const foreign = scripts.filter((u) => !ALLOWED_SCRIPT_ORIGINS.includes(new URL(u).origin));
    expect(foreign, `scripts from unlisted origins: ${foreign.join(", ")}`).toEqual([]);
    expect(scripts.length).toBeGreaterThan(0);
    expect(await violations(page)).toEqual([]);
    expect(consoleCsp).toEqual([]);
  });
}

test("an injected script from an unlisted origin, an unhashed inline script and an inline handler are all blocked on the payment page", async ({ page }) => {
  await setup(page);
  await page.goto("/en/payments/pay_fx");
  await page.getByTestId("pay-action-redirect").waitFor();
  const r = await page.evaluate(async () => {
    const w = window as unknown as { __pwned?: string; __csp: string[] };
    const ext = document.createElement("script"); ext.src = "https://evil.invalid/skim.js"; document.head.appendChild(ext);
    const inl = document.createElement("script"); inl.textContent = "window.__pwned = 'inline'"; document.head.appendChild(inl);
    const img = document.createElement("img"); img.setAttribute("onerror", "window.__pwned = 'handler'"); img.src = "data:,x"; document.body.appendChild(img);
    await new Promise((res) => setTimeout(res, 800));
    return { pwned: w.__pwned ?? null, csp: w.__csp };
  });
  expect(r.pwned).toBeNull();
  expect(r.csp.some((v) => v.startsWith("script-src") && v.includes("evil.invalid"))).toBe(true);
  expect(r.csp.some((v) => /^script-src(-elem)? inline/.test(v))).toBe(true);
  expect(r.csp.some((v) => /^script-src-attr inline/.test(v))).toBe(true);
});
