// Loads the CloudFront Function source (edge/spa-rewrite.js) as a plain function so `vite preview` and the unit tests run exactly the code the CDN runs.
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

export const EDGE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "spa-rewrite.js");

/** handler({ request: { uri, querystring } }) -> the (rewritten) request, or a { statusCode, headers } response. */
export function loadEdgeHandler(file = EDGE_FILE) {
  const ctx = {};
  vm.runInNewContext(readFileSync(file, "utf8"), ctx);
  return ctx.handler;
}

/** Convenience for tests and the preview server: a URL string -> what the edge does with it. */
export function edgeFor(handler, url) {
  const u = new URL(url, "https://edge.test");
  const querystring = {};
  for (const [k, v] of u.searchParams) querystring[k] = querystring[k] ? { value: querystring[k].value, multiValue: [...(querystring[k].multiValue ?? [{ value: querystring[k].value }]), { value: v }] } : { value: v };
  return handler({ request: { uri: u.pathname, querystring } });
}
