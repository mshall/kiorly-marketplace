#!/usr/bin/env node
/**
 * Synthetic LOCAL-ONLY token issuer for the recovery crawl (Workstream B).
 * - Serves /jwks and OIDC discovery so the marketplace API (OIDC_ISSUER=http://localhost:<port>) accepts the tokens.
 * - GET /mint?roles=a,b&sub=...  returns {access_token, ...} signed with a throw-away in-memory RS256 key.
 * Never used against hosted environments. The key lives in memory only; nothing is written to disk.
 *
 *   node local-idp.mjs --port 4493
 */
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { SignJWT, generateKeyPair, exportJWK } = require("jose");

const port = Number(process.argv[process.argv.indexOf("--port") + 1] || 4493);
const issuer = `http://localhost:${port}`;
const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
const jwk = { ...(await exportJWK(publicKey)), kid: "recovery-b-1", alg: "RS256", use: "sig" };

async function mint({ roles, sub, name, clientId = "kiorex-ops", ttl = 8 * 3600, mfa = true }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { kx_roles: roles, name, phone_number: "+201000000000", phone_number_verified: true, locale: "en", client_id: clientId, azp: clientId, auth_time: now };
  if (mfa) { claims.acr = "urn:kiorex:acr:mfa"; claims.amr = ["otp", "totp"]; }
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .setIssuer(issuer).setAudience("kiorex-api").setSubject(sub).setIssuedAt(now).setExpirationTime(now + ttl)
    .setJti(`recb-${sub}-${now}`).sign(privateKey);
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, issuer);
  res.setHeader("access-control-allow-origin", "*");
  const json = (o, c = 200) => { res.writeHead(c, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (u.pathname === "/jwks" || u.pathname === "/.well-known/jwks.json") return json({ keys: [jwk] });
  if (u.pathname === "/.well-known/openid-configuration") return json({ issuer, jwks_uri: `${issuer}/jwks`, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"] });
  if (u.pathname === "/mint") {
    const roles = (u.searchParams.get("roles") ?? "").split(",").filter(Boolean);
    const sub = u.searchParams.get("sub") ?? `recovery-b-${roles[0] ?? "none"}`;
    const token = await mint({ roles, sub, name: u.searchParams.get("name") ?? `Recovery ${roles[0] ?? "user"}` });
    return json({ access_token: token, token_type: "Bearer", expires_in: 8 * 3600, sub, roles });
  }
  if (u.pathname === "/health") return json({ ok: true });
  json({ error: "not_found" }, 404);
}).listen(port, "127.0.0.1", () => console.log(`local-idp (synthetic) on ${issuer}`));
