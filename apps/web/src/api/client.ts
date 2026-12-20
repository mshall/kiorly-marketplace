import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema";
import { toApiError } from "./errors";
import { getMarket } from "@/lib/market";
import { CONTINUITY_HEADER, CONTINUITY_PATHS, currentCard } from "./continuity";

const MARKET_HEADER = "X-Kiorly-Market";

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
    request.headers.set(MARKET_HEADER, getMarket());
    // GRW-P4-A: the order, booking or care-plan request that follows a continuity card the patient just opened carries the card id (the server checks owner, consent and gate; an unknown id is ignored)
    if (request.method === "POST" && CONTINUITY_PATHS.includes(new URL(request.url).pathname)) { const card = currentCard(); if (card) request.headers.set(CONTINUITY_HEADER, card); }
    return request;
  },
  async onResponse({ response }) {
    if (response.status === 401) onUnauthorized();
    // Return nothing: openapi-fetch only accepts a *global* Response here, and RN's fetch returns its own Response class.
  },
};

export const api = createClient<paths>({ baseUrl: typeof window !== "undefined" ? window.location.origin : "", fetch: (r) => globalThis.fetch(r) });
api.use(auth);

/** Unwraps an openapi-fetch result, throwing a typed ApiError for non-2xx. */
export async function unwrap<T>(p: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await p;
  if (!response.ok) throw toApiError(response.status, error);
  return data as T;
}

/** Authenticated raw fetch (blob downloads such as vault files); same market header as the typed client. */
export async function authedBlob(path: string): Promise<Blob> {
  const token = await getToken();
  const r = await fetch(path, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), MARKET_HEADER: getMarket() } });
  if (!r.ok) throw toApiError(r.status, await r.json().catch(() => null));
  return r.blob();
}

/** Authenticated JSON call for endpoints that are not in the generated schema yet (V7-H early access). Same token, same market header; throws a typed ApiError for non-2xx. */
export async function authedJson<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = await getToken();
  const r = await fetch(path, { method: init.method ?? "GET", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), MARKET_HEADER: getMarket() }, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const data = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) throw toApiError(r.status, data);
  return data as T;
}
