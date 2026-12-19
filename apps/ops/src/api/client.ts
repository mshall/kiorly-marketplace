import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema";
import { toApiError } from "./errors";
import type { StepUpRequest as StepUpRequestShape } from "@/lib/stepUpBinding";
import { confirmStepUp, stepUpRejectedError } from "@/auth/stepUpCoordinator";
import { OPS_MARKET_HEADER, OPS_MARKET_HEADER_LEGACY, getOpsMarket, withOpsMarketHeaders } from "@/lib/opsMarket";

type TokenGetter = () => Promise<string | null>;
let getToken: TokenGetter = async () => null;
let onUnauthorized: () => void = () => {};

export const configureApi = (opts: { getToken: TokenGetter; onUnauthorized?: () => void }) => {
  getToken = opts.getToken;
  onUnauthorized = opts.onUnauthorized ?? (() => {});
};

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const isStepUpBody = (data: unknown) => (data as { code?: string } | undefined)?.code === "STEP_UP_REQUIRED";
const peekJson = async (r: Response): Promise<unknown> => { try { return JSON.parse(await r.text()); } catch { return undefined; } };
// A copy of each mutating request is kept until its response arrives, so a refused one can be replayed once after the in-page MFA confirmation.
const inflight = new Map<string, Request>();

const auth: Middleware = {
  async onRequest({ request, id }) {
    const token = await getToken();
    if (token) request.headers.set("Authorization", `Bearer ${token}`);
    // R-18: prefer X-Kiorly-Market; leave a caller-supplied legacy X-Kiorex-Market alone.
    if (!request.headers.has(OPS_MARKET_HEADER) && !request.headers.has(OPS_MARKET_HEADER_LEGACY)) {
      request.headers.set(OPS_MARKET_HEADER, getOpsMarket());
    }
    if (MUTATING.has(request.method.toUpperCase())) inflight.set(id, request.clone());
    return request;
  },
  async onResponse({ response, id }) {
    const copy = inflight.get(id); inflight.delete(id);
    if (response.status !== 401) return;
    // a step-up 401 asks for a fresh MFA check, it is not a signed-out session
    if (!isStepUpBody(await peekJson(response.clone()))) { onUnauthorized(); return; }
    if (!copy) return;
    const urlOf = (r: Request) => { const u = new URL(r.url); return u.pathname + u.search; };
    const snapshot = async (): Promise<StepUpRequestShape> => ({ method: copy.method, path: urlOf(copy), bodyText: await copy.clone().text() });
    try {
      if (await confirmStepUp(await snapshot(), snapshot) === "unavailable") return;
      const headers = new Headers(copy.headers);
      const token = await getToken();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const again = await globalThis.fetch(new Request(copy, { headers }));
      if (again.status === 401) {
        if (isStepUpBody(await peekJson(again.clone()))) throw stepUpRejectedError("server"); // still not fresh: reject, never loop
        onUnauthorized();
      }
      return again;
    } catch (e) {
      const err = e instanceof Error && "code" in e && "status" in e ? (e as { status: number; code: string; message: string }) : null;
      if (!err) throw e;
      return new Response(JSON.stringify({ code: err.code, message: err.message }), { status: err.status, headers: { "content-type": "application/json" } });
    }
  },
};

/** Authenticated fetch for endpoints not (yet) in the generated OpenAPI schema (org onboarding). Throws ApiError like unwrap(). */
export async function rawApi<T = unknown>(method: string, path: string, body?: unknown, opts: { binary?: boolean } = {}): Promise<T> {
  const send = async () => {
    const token = await getToken();
    const headers = withOpsMarketHeaders({ accept: "application/json" });
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined && !opts.binary) headers["content-type"] = "application/json";
    if (opts.binary) headers["content-type"] = "application/octet-stream";
    const res = await globalThis.fetch(`/api/v1${path}`, { method, headers, body: body === undefined ? undefined : opts.binary ? (body as BodyInit) : JSON.stringify(body) });
    const text = await res.text(); const data = text ? JSON.parse(text) : undefined;
    return { res, data };
  };
  let { res, data } = await send();
  const stepUpAsked = res.status === 401 && isStepUpBody(data);
  if (stepUpAsked && MUTATING.has(method.toUpperCase()) && !opts.binary) {
    // in-page MFA confirmation, then ONE replay of the exact same request; any failure rejects the action (nothing was applied)
    const snap = async () => ({ method, path: `/api/v1${path}`, bodyText: body === undefined ? "" : JSON.stringify(body) });
    if (await confirmStepUp(await snap(), snap) === "confirmed") {
      ({ res, data } = await send());
      if (res.status === 401 && isStepUpBody(data)) throw stepUpRejectedError("server");
    }
  }
  if (res.status === 401 && !isStepUpBody(data)) onUnauthorized();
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
