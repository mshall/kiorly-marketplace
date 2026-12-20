// Minimal fake Kiorex Passport (OIDC) for the private "care" browser stack. TEST ONLY: one key generated at start, never persisted; signs in whoever the
// `login_hint` names (default the seeded test patient) without a code. Discovery, JWKS, /auth (redirect back with a code), /token (PKCE checked), /session/end.
//   node e2e/care/fake-passport.mjs <port>
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const port = Number(process.argv[2] ?? 4741);
const issuer = `http://localhost:${port}`;
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: `care-e2e-${randomBytes(4).toString("hex")}`, alg: "RS256", use: "sig" };
const codes = new Map();
let next = "patient"; // GET /switch?user=family makes the next sign-in that person (test only)
const USERS = { patient: { sub: "sub_apply_mona", name: "Mona Test", phone_number: "+201000000011", roles: ["patient"] }, second: { sub: "sub_apply_hany", name: "Hany Test", phone_number: "+201000000012", roles: ["patient"] }, support: { sub: "sub_apply_support", name: "Kiorex Support Test", phone_number: "+201000000013", roles: ["support"] }, ops: { sub: "sub_apply_ops", name: "Ops Test", phone_number: "+201000000014", roles: ["ops_admin"] } };
const sign = (claims, aud, ttl = 3600) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(issuer).setAudience(aud).setIssuedAt().setExpirationTime(`${ttl}s`).sign(privateKey);
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*" }); res.end(JSON.stringify(body)); };

createServer(async (req, res) => {
  const u = new URL(req.url, issuer);
  if (req.method === "OPTIONS") return json(res, 204, {});
  if (u.pathname === "/.well-known/openid-configuration") return json(res, 200, { issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, end_session_endpoint: `${issuer}/session/end`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"] });
  if (u.pathname === "/jwks") return json(res, 200, { keys: [jwk] });
  if (u.pathname === "/test-token") { const w = USERS[u.searchParams.get("user") ?? ""]; if (!w) return json(res, 404, {}); return json(res, 200, { access_token: await sign({ sub: w.sub, sid: `sid_${w.sub}`, scope: "openid profile phone", kx_roles: w.roles, phone_number: w.phone_number, phone_number_verified: true, name: w.name }, "kiorly-api") }); }
  if (u.pathname === "/switch") { next = USERS[u.searchParams.get("user") ?? ""] ? u.searchParams.get("user") : "patient"; return json(res, 200, { next }); }
  if (u.pathname === "/auth") {
    const who = USERS[u.searchParams.get("login_hint") ?? next] ?? USERS.patient;
    const code = randomBytes(16).toString("hex");
    codes.set(code, { who, challenge: u.searchParams.get("code_challenge"), nonce: u.searchParams.get("nonce"), client: u.searchParams.get("client_id") });
    const back = new URL(u.searchParams.get("redirect_uri"));
    back.searchParams.set("code", code); back.searchParams.set("state", u.searchParams.get("state") ?? "");
    res.writeHead(302, { location: back.toString() }); return res.end();
  }
  if (u.pathname === "/token" && req.method === "POST") {
    let raw = ""; for await (const c of req) raw += c;
    const p = new URLSearchParams(raw);
    const c = codes.get(p.get("code") ?? "");
    if (!c) return json(res, 400, { error: "invalid_grant" });
    codes.delete(p.get("code"));
    if (c.challenge && createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url") !== c.challenge) return json(res, 400, { error: "invalid_grant", error_description: "PKCE" });
    const sid = randomBytes(8).toString("hex");
    const access = await sign({ sub: c.who.sub, sid, scope: "openid profile phone", kx_roles: c.who.roles ?? ["patient"], phone_number: c.who.phone_number, phone_number_verified: true, name: c.who.name }, "kiorly-api");
    const id = await sign({ sub: c.who.sub, sid, name: c.who.name, phone_number: c.who.phone_number, ...(c.nonce ? { nonce: c.nonce } : {}) }, c.client);
    return json(res, 200, { access_token: access, id_token: id, token_type: "Bearer", expires_in: 3600, scope: "openid profile phone" });
  }
  if (u.pathname === "/session/end") { res.writeHead(302, { location: u.searchParams.get("post_logout_redirect_uri") ?? "/" }); return res.end(); }
  json(res, 404, { error: "not_found" });
}).listen(port, "127.0.0.1", () => console.log(`[fake-passport] ${issuer}`));
