// Gateway for the private stack when the REAL provider service runs (W202, #514): the web app talks to ONE origin, as it does behind the production gateway (Caddy), and each request goes to the
// service that owns the path. Same rules as the two-service test gateway (apps/api/test/two-service.ts gatewayHttp), read from the same data file, apps/api/boundaries/service-route-map.json:
// provider rules and the `unresolved` paths go to the provider unless a marketplace carve-out matches; `/v1/*` and the partner webhooks are the provider's; the SHARED mutating routes the provider
// keeps its own copy of (flags, patient profile, consents, dependants) go to the marketplace, whose answer is returned, and are repeated on the provider (its failure is ignored).
// Synthetic local traffic only; started by private-stack.mjs (`gateway` child mode), never anywhere else.
import { createServer, request } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const map = JSON.parse(readFileSync(path.resolve(here, "../../../api/boundaries/service-route-map.json"), "utf8"));
const rules = [...map.providerRules.map((r) => new RegExp(r.regex)), ...(map.unresolved ?? []).map((u) => new RegExp(`^/api/v1/${u.replace(/:[A-Za-z]*/g, "[^/]+")}$`))];
const carve = (map.marketplaceRules ?? []).map((r) => new RegExp(r.regex));
const toProvider = (p) => !carve.some((re) => re.test(p)) && (p.startsWith("/v1/") || /^\/api\/v1\/webhooks\/(pharmacy|lab)(\/|$)/.test(p) || rules.some((re) => re.test(p)));
const DUAL_WRITE = /^\/api\/v1\/(admin\/flags\/|me\/(profile|consents|dependants))/;
const upstream = (base, req, body) => new Promise((resolve, reject) => {
  const u = new URL(base);
  const r = request({ host: u.hostname, port: u.port, method: req.method, path: req.url, headers: { ...req.headers, host: `${u.hostname}:${u.port}`, "content-length": body.length } }, (res) => {
    const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => resolve({ status: res.statusCode ?? 502, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  r.on("error", reject); r.end(body);
});
const MARKETPLACE = process.env.GATEWAY_MARKETPLACE_URL, PROVIDER = process.env.GATEWAY_PROVIDER_URL, OWNER = process.env.GATEWAY_OWNER_URL;
// W0: the marketplace service no longer serves the flag admin routes (its flags come from the signed snapshot); gate evidence goes to the stack's flag owner (flag-owner.cts).
const OWNER_ROUTE = /^\/api\/v1\/admin\/flags\/[^/]+\/gate$/;
createServer((req, res) => {
  const chunks = []; req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const body = Buffer.concat(chunks), p = (req.url ?? "/").split("?")[0], method = req.method ?? "GET";
    try {
      const own = toProvider(p) ? PROVIDER : OWNER && method === "PUT" && OWNER_ROUTE.test(p) ? OWNER : MARKETPLACE;
      const out = await upstream(own, req, body);
      // W0: a gate recorded at the owner reaches the marketplace through its signed snapshot (polled). Return only once the marketplace serves that version, so the next call of the caller sees the gate (bounded; no assertion is relaxed).
      if (own === OWNER && out.status === 200) {
        const v = Number(JSON.parse(out.body.toString("utf8") || "{}").version);
        for (let i = 0; Number.isFinite(v) && i < 60; i++) {
          const cur = await upstream(MARKETPLACE, { method: "GET", url: "/api/v1/flags/effective?market=EG", headers: {} }, Buffer.alloc(0)).then((r) => Number(JSON.parse(r.body.toString("utf8") || "{}").version)).catch(() => -1);
          if (cur >= v) break;
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      if (own !== PROVIDER && !["GET", "HEAD", "OPTIONS"].includes(method) && DUAL_WRITE.test(p)) await upstream(PROVIDER, req, body).catch(() => undefined);
      const h = { ...out.headers }; delete h["transfer-encoding"]; h["content-length"] = out.body.length;
      res.writeHead(out.status, h); res.end(out.body);
    } catch (e) { res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ code: "GATEWAY_UPSTREAM", message: String(e?.message ?? e) })); }
  });
}).listen(Number(process.env.GATEWAY_PORT), "127.0.0.1");
