import { createServer } from "node:http";
import { handleProviderSite, type HandlerConfig } from "./handler";

/**
 * Standalone entry of the direct-site renderer (`npm run build:provider-site` -> dist-provider-site/server.cjs). It only serves behind the platform ingress,
 * which signs the visitor's host. PROVIDER_SITES_ENABLED (default off) and PROVIDER_API_ORIGIN configure it. Not wired into any deployment yet.
 */
const cfg: HandlerConfig = { enabled: process.env.PROVIDER_SITES_ENABLED === "true", apiOrigin: process.env.PROVIDER_API_ORIGIN ?? "" };

createServer((req, res) => {
  if (req.url === "/healthz") { res.writeHead(200, { "cache-control": "no-store" }).end("ok"); return; }
  void handleProviderSite({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers }, cfg)
    .then((out) => { res.writeHead(out.status, out.headers).end(out.body); })
    .catch(() => { res.writeHead(503, { "cache-control": "no-store" }).end(); });
}).listen(Number(process.env.PORT) || 4310);
