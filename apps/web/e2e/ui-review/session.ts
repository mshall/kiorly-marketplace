import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
import type { Page } from "@playwright/test";
import { SignJWT, importJWK, type JWK } from "jose";

/**
 * Signed-in session for the private UI-review stack (private-stack.mjs): a token signed by the stack's local issuer (the API verifies it against
 * <issuer>/jwks exactly like a Passport token), injected where oidc-client-ts keeps the user (sessionStorage `oidc.user:<authority>:<client>`).
 */
const STATE = path.join(here, ".state", "issuer-key.json");
export const stack = () => JSON.parse(readFileSync(STATE, "utf8")) as { privateJwk: JWK; issuer: string; api: string; web: string };

export async function token(sub = "ui_patient_amira", o: { roles?: string[]; name?: string; phone?: string } = {}) {
  const s = stack(); const key = await importJWK(s.privateJwk, "RS256");
  return new SignJWT({ kx_roles: o.roles ?? ["patient"], phone_number: o.phone ?? "+201000000777", name: o.name ?? "Amira Synthetic", locale: "en", acr: "mfa", amr: ["otp"] })
    .setProtectedHeader({ alg: "RS256", kid: "ui-review" }).setIssuer(s.issuer).setAudience("kiorly-api").setSubject(sub).setIssuedAt().setExpirationTime("8h").sign(key);
}

/**
 * The Provider fails closed when it cannot establish the patient market (provider PR 169, W540: 403 CROSS_MARKET_BOOKING / PATIENT_MARKET_UNKNOWN), and its patient profile row exists once the patient has
 * saved a profile: the gateway repeats `PUT /me/profile` on the Provider (gateway.mjs DUAL_WRITE). A real patient saves a profile at onboarding; the synthetic ones do it here, once, before the first booking.
 */
async function ensurePatientProfile(access: string, name: string) {
  const s = stack();
  const r = await fetch(`${s.api}/api/v1/me/profile`, { method: "PUT", headers: { authorization: `Bearer ${access}`, "content-type": "application/json" }, body: JSON.stringify({ nameEn: name }) });
  if (!r.ok) throw new Error(`synthetic patient profile PUT /me/profile -> ${r.status} ${await r.text()}`);
}

export async function signInAs(page: Page, sub = "ui_patient_amira", o: { roles?: string[]; name?: string } = {}) {
  const s = stack(); const access = await token(sub, o);
  if ((o.roles ?? ["patient"]).includes("patient")) await ensurePatientProfile(access, o.name ?? "Amira Synthetic");
  const user = { id_token: access, session_state: null, access_token: access, token_type: "Bearer", scope: "openid profile phone", profile: { sub, name: o.name ?? "Amira Synthetic", phone_number: "+201000000777", kx_roles: o.roles ?? ["patient"], iss: s.issuer, aud: "kiorly-web" }, expires_at: Math.floor(Date.now() / 1000) + 8 * 3600 };
  await page.addInitScript(([k, v]) => { try { sessionStorage.setItem(k, v); } catch { /* storage unavailable */ } }, [`oidc.user:${s.issuer}:kiorly-web`, JSON.stringify(user)]);
  return access;
}
