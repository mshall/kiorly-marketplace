// In-page MFA step-up: the action that the API refused with 401 STEP_UP_REQUIRED is bound to the exact request (method, path, SHA-256 of the body) and
// held in memory only (never in storage: no token, no body copy beyond the closure). It is single use and expires quickly. The server stays the
// authority: the replay carries the fresh token and the API still requires the fresh MFA claim (StepUp), this file only guarantees that what is replayed is
// exactly what the operator was asked to confirm.
export interface StepUpRequest { method: string; path: string; bodyText: string }
export type BindingFailure = "expired" | "mismatch" | "used";

/** How long a confirmation prompt may stay open before the pending action is rejected (matches the popup timeout plus slack). */
export const STEP_UP_PENDING_TTL_MS = 180_000;

export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto unavailable"); // fail closed: no hash, no replay
  const buf = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface StepUpBinding {
  readonly method: string; readonly path: string; readonly bodyHash: string; readonly expiresAt: number;
  /** Single use. Resolves null when `current` is exactly the bound request and the binding is still fresh; otherwise the reason it must be rejected. */
  consume(current: StepUpRequest, now?: number): Promise<BindingFailure | null>;
}

export async function bindRequest(req: StepUpRequest, now = Date.now(), ttlMs = STEP_UP_PENDING_TTL_MS): Promise<StepUpBinding> {
  const method = req.method.toUpperCase(); const bodyHash = await sha256Hex(req.bodyText); let used = false;
  return {
    method, path: req.path, bodyHash, expiresAt: now + ttlMs,
    async consume(current, at = Date.now()) {
      if (used) return "used";
      used = true; // consumed on first attempt, success or not: a replay needs a new refusal and a new confirmation
      if (at > now + ttlMs) return "expired";
      if (current.method.toUpperCase() !== method || current.path !== req.path || (await sha256Hex(current.bodyText)) !== bodyHash) return "mismatch";
      return null;
    },
  };
}
