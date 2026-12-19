import i18n from "@/i18n";
import { ApiError } from "@/api/errors";
import { bindRequest, type StepUpBinding, type StepUpRequest } from "@/lib/stepUpBinding";

export type StepUpFailure = "cancelled" | "failed" | "timeout" | "expired" | "mismatch" | "account" | "server";
/** Thrown by a handler when the MFA confirmation did not happen. The action must then be rejected, never applied. */
export class StepUpRejection extends Error { constructor(public reason: StepUpFailure) { super(`step-up rejected: ${reason}`); this.name = "StepUpRejection"; } }

/** Shows the confirmation UI for one pending action and resolves only after a verified fresh sign-in; rejects with StepUpRejection otherwise. */
export type StepUpHandler = (req: StepUpRequest, binding: StepUpBinding) => Promise<void>;
let handler: StepUpHandler | null = null;
export const registerStepUpHandler = (h: StepUpHandler | null): void => { handler = h; };
export const hasStepUpHandler = (): boolean => handler !== null;

/** API error that every caller already knows how to show: 403 STEP_UP_REJECTED with the localised "not confirmed with MFA" message. */
export const stepUpRejectedError = (reason: StepUpFailure): ApiError =>
  new ApiError(403, "STEP_UP_REJECTED", `${i18n.t("stepUpModal.rejected")} ${i18n.t(`stepUpModal.reason.${reason}`)}`, { reason });

// One prompt at a time: a second refused action waits for its own prompt instead of riding on someone else's confirmation.
let chain: Promise<unknown> = Promise.resolve();

/**
 * Runs the in-page MFA confirmation for a refused request. Resolves when the replay may be sent (fresh sign-in done and the binding still matches
 * `current()`); throws the STEP_UP_REJECTED ApiError otherwise. Returns "unavailable" when no UI is mounted (the caller keeps the old redirect behaviour).
 */
export function confirmStepUp(req: StepUpRequest, current: () => Promise<StepUpRequest>): Promise<"confirmed" | "unavailable"> {
  const h = handler;
  if (!h) return Promise.resolve("unavailable");
  const run = async (): Promise<"confirmed"> => {
    try {
      const binding = await bindRequest(req);
      await h(req, binding);
      const bad = await binding.consume(await current());
      if (bad) throw new StepUpRejection(bad === "expired" ? "expired" : "mismatch");
      return "confirmed";
    } catch (e) {
      throw stepUpRejectedError(e instanceof StepUpRejection ? e.reason : "failed");
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => undefined);
  return p;
}
