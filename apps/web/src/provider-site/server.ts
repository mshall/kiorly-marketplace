import { createServer, type IncomingMessage } from "node:http";
import { handleProviderSite, type HandlerConfig } from "./handler";
import { isJourneyPath, JOURNEY_BODY_LIMIT } from "./journey/proxy";

/**
 * Standalone entry of the direct-site renderer (`npm run build:provider-site` -> dist-provider-site/server.cjs). It only serves behind the platform ingress,
 * which signs the visitor's host. PROVIDER_SITES_ENABLED (default off) and PROVIDER_API_ORIGIN configure it. Not wired into any deployment yet.
 */
const cfg: HandlerConfig = { enabled: process.env.PROVIDER_SITES_ENABLED === "true", apiOrigin: process.env.PROVIDER_API_ORIGIN ?? "" };

/** The body of a journey call, read only up to just past the limit (the handler then refuses it). */
async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    chunks.push(chunk as Buffer);
    if (size > JOURNEY_BODY_LIMIT) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}

createServer((req, res) => {
  if (req.url === "/healthz") { res.writeHead(200, { "cache-control": "no-store" }).end("ok"); return; }
  const url = req.url ?? "/";
  void (req.method === "POST" && isJourneyPath(url) ? readBody(req) : Promise.resolve(undefined))
    .then((body) => handleProviderSite({ method: req.method ?? "GET", url, headers: req.headers, body, remoteAddress: req.socket.remoteAddress }, cfg))
    .then((out) => { res.writeHead(out.status, out.headers).end(out.body); })
    .catch(() => { res.writeHead(503, { "cache-control": "no-store" }).end(); });
}).listen(Number(process.env.PORT) || 4310);
