import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema";
import { toApiError } from "./errors";
import { OPS_MARKET_HEADER, OPS_MARKET_HEADER_LEGACY, getOpsMarket, withOpsMarketHeaders } from "@/lib/opsMarket";

type TokenGetter = () => Promise<string | null>;
let getToken: TokenGetter = async () => null;
let onUnauthorized: () => void = () => {};

export const configureApi = (opts: { getToken: TokenGetter; onUnauthorized?: () => void }) => {
  getToken = opts.getToken;
  onUnauthorized = opts.onUnauthorized ?? (() => {});
};

const auth: Middleware = {
  async onRequest({ request }) {
    const token = await getToken();
    if (token) request.headers.set("Authorization", `Bearer ${token}`);
    // R-18: prefer X-Kiorly-Market; leave a caller-supplied legacy X-Kiorex-Market alone.
    if (!request.headers.has(OPS_MARKET_HEADER) && !request.headers.has(OPS_MARKET_HEADER_LEGACY)) {
      request.headers.set(OPS_MARKET_HEADER, getOpsMarket());
    }
    return request;
  },
  async onResponse({ response }) {
    if (response.status === 401) onUnauthorized();
    // Return nothing: openapi-fetch only accepts a *global* Response here, and RN's fetch returns its own Response class.
  },
};

/** Authenticated fetch for endpoints not (yet) in the generated OpenAPI schema (org onboarding). Throws ApiError like unwrap(). */
export async function rawApi<T = unknown>(method: string, path: string, body?: unknown, opts: { binary?: boolean } = {}): Promise<T> {
  const token = await getToken();
  const headers = withOpsMarketHeaders({ accept: "application/json" });
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && !opts.binary) headers["content-type"] = "application/json";
  if (opts.binary) headers["content-type"] = "application/octet-stream";
  const res = await globalThis.fetch(`/api/v1${path}`, { method, headers, body: body === undefined ? undefined : opts.binary ? (body as BodyInit) : JSON.stringify(body) });
  const text = await res.text(); const data = text ? JSON.parse(text) : undefined;
  if (res.status === 401 && (data as { code?: string } | undefined)?.code !== "STEP_UP_REQUIRED") onUnauthorized(); // a step-up 401 asks for a fresh MFA check, it is not a signed-out session
  if (!res.ok) throw toApiError(res.status, data);
  return data as T;
}

/** Authenticated GET that returns the body as text (CSV exports). The token travels in a header, never in a URL. */
export async function rawText(path: string): Promise<string> {
  const token = await getToken();
  const headers = withOpsMarketHeaders({ ...(token ? { Authorization: `Bearer ${token}` } : {}), accept: "text/csv" });
  const res = await globalThis.fetch(`/api/v1${path}`, { headers });
  if (res.status === 401) onUnauthorized();
  const text = await res.text();
  if (!res.ok) { let data: unknown; try { data = JSON.parse(text); } catch { /* not json */ } throw toApiError(res.status, data); }
  return text;
}

/** Authenticated GET that returns the body as a Blob (PDF statements). The token travels in a header, never in a URL. */
export async function rawBlob(path: string): Promise<Blob> {
  const token = await getToken();
  const headers = withOpsMarketHeaders({ ...(token ? { Authorization: `Bearer ${token}` } : {}), accept: "application/pdf" });
  const res = await globalThis.fetch(`/api/v1${path}`, { headers });
  if (res.status === 401) onUnauthorized();
  if (!res.ok) { let data: unknown; try { data = JSON.parse(await res.text()); } catch { /* not json */ } throw toApiError(res.status, data); }
  return res.blob();
}

export const api = createClient<paths>({ baseUrl: typeof window !== "undefined" ? window.location.origin : "", fetch: (r) => globalThis.fetch(r) });
api.use(auth);

/** Unwraps an openapi-fetch result, throwing a typed ApiError for non-2xx. */
export async function unwrap<T>(p: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await p;
  if (!response.ok) throw toApiError(response.status, error);
  return data as T;
}
