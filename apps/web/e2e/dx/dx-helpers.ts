import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signControlPlaneRequest } from "@kiorly/contracts";
import { FakePartner } from "../../../api/test/fake-partner";

export const API = "http://localhost:4933";
export const PASSPORT = "http://localhost:4930";
export const DB = "dx_kiorex";
export const PHONE = "+201000000001"; // seeded synthetic patient
const STATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".state");
const PSQL = process.env.PSQL ?? "/Users/postgres/bin/psql";
const psql = (db: string, q: string) => execFileSync(PSQL, ["-h", "127.0.0.1", "-p", "5433", "-U", "postgres", "-d", db, "-tAc", q], { env: { ...process.env, PGPASSWORD: "postgres" }, encoding: "utf8" });
export const sql = (q: string) => psql(DB, q);

export const GATED = ["kiorex.lab_bookings", "kiorex.diagnostic_wallet", "kiorex.lab_compare", "kiorex.telemedicine", "kiorex.lab_orders", "kiorex.lab_order_intake"];
/** TEST-FIXTURE gate rows on the throwaway database (never a real approval; OFF also removes the dev seed's own DEV-ONLY rows of this throwaway database); the flag service re-reads within a second. */
export async function setGates(on: boolean, keys = GATED) {
  for (const k of keys) {
    if (on) sql(`INSERT INTO "FlagGateEvidence" ("flagKey","gateId","approver","approvedOn","documentUrl","recordedBy") VALUES ('${k}','E2E-FIXTURE-NOT-A-REAL-GATE','e2e fixture (not a human approval)',now(),'https://dev.invalid/e2e-fixture','E2E_FIXTURE') ON CONFLICT ("flagKey","gateId") DO NOTHING`);
    else sql(`DELETE FROM "FlagGateEvidence" WHERE "flagKey"='${k}'`);
  }
  await new Promise((r) => setTimeout(r, 1600));
}

type Cached = { key: string; value: string; expiresAt: number };
const cacheFile = path.join(STATE, "patient-session.json");
const readCache = (): Cached | null => { try { const c = JSON.parse(readFileSync(cacheFile, "utf8")) as Cached; return c.expiresAt - Date.now() / 1000 > 180 ? c : null; } catch { return null; } };
const readOidc = (page: Page) => page.evaluate(() => { const key = Object.keys(sessionStorage).find((k) => k.startsWith("oidc.user:")); if (!key) return null; const value = sessionStorage.getItem(key)!; return { key, value, expiresAt: (JSON.parse(value) as { expires_at: number }).expires_at }; });

/** Signs the synthetic patient in through the private Passport (OTP 000000) once, then re-injects that session (sessionStorage is not part of storageState). */
export async function signIn(page: Page, to = "/") {
  const c = readCache();
  if (c) {
    await page.addInitScript(([k, v]) => { if (!sessionStorage.getItem(k)) sessionStorage.setItem(k, v); }, [c.key, c.value]);
    await page.goto(to);
    await expect(page.getByTestId("sign-in")).toHaveCount(0, { timeout: 15_000 });
    return;
  }
  psql("dx_account", "TRUNCATE otp_challenges, otp_send_log, otp_lockouts");
  await page.goto("/");
  await page.getByTestId("sign-in").click();
  await page.getByTestId("entry-continue").click();
  await page.waitForURL(/localhost:4930/);
  await page.locator("#phone").fill(PHONE);
  await page.locator('form[action$="/phone"] button[type="submit"]').click();
  await page.locator("#code").fill("000000");
  await page.locator('form[action$="/verify"] button[type="submit"]').click();
  const skip = page.locator("form#finish button");
  await Promise.race([page.waitForURL(/localhost:5930/), skip.waitFor({ state: "visible" }).then(() => skip.click())]).catch(() => undefined);
  await page.waitForURL(/localhost:5930/);
  await page.waitForFunction(() => Object.keys(sessionStorage).some((k) => k.startsWith("oidc.user:")), undefined, { timeout: 20_000 });
  const fresh = await readOidc(page);
  if (fresh) { mkdirSync(STATE, { recursive: true }); writeFileSync(cacheFile, JSON.stringify(fresh)); }
  if (to !== "/") await page.goto(to);
}
export const bearer = async (page: Page) => { const o = await readOidc(page); return (JSON.parse(o!.value) as { access_token: string }).access_token; };
export const hdr = (t: string) => ({ Authorization: `Bearer ${t}`, "X-Kiorex-Market": "EG" });
export const setLang = (page: Page, lang: "en" | "ar") => page.addInitScript((l) => { try { localStorage.setItem("kx-lang", l); } catch { /* storage unavailable */ } }, lang);

/** Kiorly Lab -> Kiorly webhook, signed like the real Lab (dev partner credentials). */
export async function labEvent(page: Page, type: string, data: Record<string, unknown>) {
  const e = new FakePartner("lab").event(type, data, { aggregateId: String(data.reportId ?? data.orderId), eventId: `ev_${Math.random().toString(36).slice(2)}` });
  const r = await page.request.post(`${API}${e.path}`, { headers: e.headers, data: e.body });
  expect(r.status(), `${type} webhook`).toBeLessThan(300);
  return (await r.json().catch(() => ({}))) as { status?: string };
}
/** HMAC product-key or external-partner request. */
export async function signedPost(page: Page, productKey: string, secret: string, urlPath: string, body: object) {
  const raw = JSON.stringify(body);
  const s = signControlPlaneRequest({ productKey, productSecret: secret, method: "POST", path: urlPath, body: raw });
  return page.request.post(`${API}${urlPath}`, { headers: { ...s.headers, "content-type": "application/json" }, data: raw });
}
export const labFacility = (page: Page, body: object) => signedPost(page, "ff_kiorly-lab_dev", "ff_dev_secret_change_me", "/api/v1/lab/facility-records", body);

/** Completes the Kiorly Pay sandbox checkout from the booking page; the API redirects back to the booking. */
export async function payFromPage(page: Page) {
  await page.getByTestId("pay-link").click();
  await page.locator('button[value="pay"]').click();
  await page.waitForURL(/\/lab\/bookings\//);
}
export const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
