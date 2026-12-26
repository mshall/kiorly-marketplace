// Flag OWNER process of the PRIVATE stack only (private-stack.mjs; throwaway database, loopback, test-only values; never started anywhere else).
// Since W0 (AH-C2 Phase B) the Marketplace service reads flags from a signed snapshot and no longer serves the flag admin routes. Without a snapshot source it stays COLD:
// launch-locked flags (market.eg.live ...) stay closed and the provider is hidden (search answers PRELAUNCH). This process plays the control-plane owner for the stack:
//  - GET  .../control/v1/flags/snapshot?product=kiorly  the REAL FlagsService.snapshot (signed with the product registration the dev seed recorded);
//  - PUT  /api/v1/admin/flags/:key/gate                 the REAL FlagsService.recordGate (the same call the owner's admin route makes), used by seed.mjs.
// No launch-locked flag is opened in any real config: gate evidence is only what prisma/seed.ts (labelled DEV-ONLY-NOT-A-REAL-GATE) and seed.mjs (labelled UI-REVIEW-FIXTURE-NOT-A-REAL-GATE) record.
import { createServer } from "node:http";
import { PrismaService } from "@kiorly/platform/prisma/prisma.service";
import { FlagsService } from "@kiorly/platform/control-plane/flags.service";

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const flags = new FlagsService(prisma as never, { register() { /* no push webhooks on the stack */ }, enqueue: async () => undefined } as never);
  const json = (res: import("node:http").ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body)); };
  createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1"), p = u.pathname;
      try {
        if (p === "/health") return json(res, 200, { ok: true });
        if (req.method === "GET" && /\/control\/v1\/flags\/snapshot$/.test(p)) {
          const s = await flags.snapshot(u.searchParams.get("product") ?? "kiorly");
          if (req.headers["if-none-match"] === s.etag) { res.writeHead(304, { etag: s.etag }); return res.end(); }
          return json(res, 200, s.body, { etag: s.etag, "cache-control": "no-cache" });
        }
        const g = /^\/api\/v1\/admin\/flags\/([^/]+)\/gate$/.exec(p);
        if (req.method === "PUT" && g) {
          const b = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          return json(res, 200, await flags.recordGate("ui-review-fixture", decodeURIComponent(g[1]), { ...b, approvedOn: new Date(b.approvedOn) }));
        }
        json(res, 404, { code: "NOT_FOUND" });
      } catch (e) { const x = e as { status?: number; code?: string; message?: string }; json(res, x.status && x.status >= 400 ? x.status : 500, { code: x.code ?? "OWNER_ERROR", message: x.message ?? String(e) }); }
    });
  }).listen(Number(process.env.OWNER_PORT), "127.0.0.1", () => process.stdout.write(`[flag-owner] :${process.env.OWNER_PORT}\n`));
}
void main();
