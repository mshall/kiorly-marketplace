import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "./AuthProvider";
import { registerStepUpHandler, StepUpRejection, type StepUpFailure } from "./stepUpCoordinator";
import { clearPending, savePending } from "@/lib/pendingFlagRequest";
import type { StepUpRequest } from "@/lib/stepUpBinding";

/** The popup is abandoned (and the action rejected) after this long without a verified MFA. */
export const STEP_UP_POPUP_TIMEOUT_MS = 150_000;

type Phase = "prompt" | "waiting" | "blocked" | "rejected";
interface Active { req: StepUpRequest; phase: Phase; reason?: StepUpFailure; settle: { ok: () => void; fail: (r: StepUpFailure) => void } }

/**
 * In-page MFA confirmation for the Control Center. A refused action (401 STEP_UP_REQUIRED) opens this modal; "Continue with MFA" opens Passport in a popup
 * window (not an iframe), and the action is replayed once, automatically, only after that sign-in succeeded. Cancel, Esc, a closed popup, a failed or
 * timed-out check, or another account all REJECT the action with a clear message. The redirect flow stays as the explicit fallback when popups are blocked.
 */
export function StepUpProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation(); const { stepUp, stepUpPopup } = useAuth();
  const [active, setActive] = useState<Active | null>(null);
  const abort = useRef<AbortController | null>(null);
  const activeRef = useRef<Active | null>(null);
  useLayoutEffect(() => { activeRef.current = active; }, [active]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearDeadline = () => { if (deadline.current) clearTimeout(deadline.current); deadline.current = null; };

  const stopPopup = useCallback((why: StepUpFailure) => { if (timer.current) clearTimeout(timer.current); timer.current = null; const a = abort.current; abort.current = null; a?.abort(why); }, []);

  const finishRejected = useCallback((a: Active, reason: StepUpFailure) => { stopPopup(reason); setActive({ ...a, phase: "rejected", reason }); a.settle.fail(reason); }, [stopPopup]);

  useEffect(() => {
    if (!stepUpPopup) return;
    registerStepUpHandler((req, binding) => new Promise<void>((resolve, reject) => {
      const settle = { ok: () => { clearDeadline(); resolve(); }, fail: (r: StepUpFailure) => { clearDeadline(); reject(new StepUpRejection(r)); } };
      const a: Active = { req, phase: "prompt", settle };
      setActive(a);
      // the pending action expires quickly whatever the operator does: past the binding lifetime it is rejected
      deadline.current = setTimeout(() => { const cur = activeRef.current; if (cur && cur.settle === settle && cur.phase !== "rejected") finishRejected(cur, "expired"); }, Math.max(0, binding.expiresAt - Date.now()));
    }));
    return () => { registerStepUpHandler(null); stopPopup("cancelled"); clearDeadline(); activeRef.current?.settle.fail("cancelled"); };
  }, [stepUpPopup, stopPopup, finishRejected]);

  const start = (a: Active) => {
    if (!stepUpPopup) return;
    const ac = new AbortController(); abort.current = ac;
    setActive({ ...a, phase: "waiting" });
    timer.current = setTimeout(() => { if (abort.current === ac) finishRejected(a, "timeout"); }, STEP_UP_POPUP_TIMEOUT_MS);
    // called synchronously from the click: the popup blocker only allows window.open inside the user gesture
    stepUpPopup(ac.signal).then(() => {
      if (abort.current !== ac) return; // already cancelled or timed out: the outcome was decided, a late success must not apply anything
      stopPopup("cancelled"); setActive(null); a.settle.ok();
    }).catch((e: unknown) => {
      if (abort.current !== ac) return;
      const msg = e instanceof Error ? e.message : "";
      if (msg === "popup-blocked") { stopPopup("failed"); setActive({ ...a, phase: "blocked" }); return; }
      finishRejected(a, msg === "account-mismatch" ? "account" : /closed/i.test(msg) ? "cancelled" : "failed");
    });
  };

  const cancel = () => {
    const a = activeRef.current; if (!a) return;
    if (a.phase === "rejected") { setActive(null); return; }
    finishRejected(a, "cancelled");
  };

  const fullPage = () => {
    const a = activeRef.current; if (!a || !stepUp) return;
    // fallback: the old redirect flow. A flag/approval change is kept (this tab only, short-lived, no token) so the "Apply it now" banner can replay it after the check.
    if (window.location.pathname === "/flags" && /^\/api\/v1\/admin\//.test(a.req.path) && (a.req.method === "PUT" || a.req.method === "POST")) {
      try { savePending({ method: a.req.method, path: a.req.path.replace(/^\/api\/v1/, ""), body: a.req.bodyText ? JSON.parse(a.req.bodyText) : undefined, summary: `${a.req.method} ${a.req.path}` }); } catch { clearPending(); }
    }
    stopPopup("cancelled"); a.settle.fail("cancelled"); setActive(null);
    void stepUp(window.location.pathname + window.location.search);
  };

  const phase = active?.phase;
  return (
    <>
      {children}
      <Dialog open={!!active} onOpenChange={(o) => { if (!o) cancel(); }}>
        <DialogContent data-testid="stepup-modal" onInteractOutside={(e) => e.preventDefault()} aria-describedby="stepup-desc">
          {active ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {phase === "rejected" ? <ShieldAlert className="h-5 w-5 text-destructive" aria-hidden="true" /> : <ShieldCheck className="h-5 w-5" aria-hidden="true" />}
                  {phase === "rejected" ? t("stepUpModal.rejectedTitle") : t("stepUpModal.title")}
                </DialogTitle>
                <DialogDescription id="stepup-desc">{phase === "rejected" ? t("stepUpModal.rejected") : phase === "blocked" ? t("stepUpModal.blocked") : phase === "waiting" ? t("stepUpModal.waiting") : t("stepUpModal.body")}</DialogDescription>
              </DialogHeader>
              <p className="text-sm"><span className="font-semibold">{t("stepUpModal.action")}: </span><code dir="ltr" className="break-all" data-testid="stepup-action">{active.req.method.toUpperCase()} {active.req.path.replace(/^\/api\/v1/, "")}</code></p>
              {phase === "rejected" ? <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm" data-testid="stepup-rejected">{t(`stepUpModal.reason.${active.reason ?? "failed"}`)} {t("stepUpModal.nothingChanged")}</p> : null}
              {phase === "waiting" ? <p role="status" className="flex items-center gap-2 text-sm" data-testid="stepup-waiting"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("stepUpModal.waitingHint")}</p> : null}
              <DialogFooter className="gap-2">
                {phase === "rejected" ? <Button onClick={cancel} data-testid="stepup-close" autoFocus>{t("stepUpModal.close")}</Button> : (
                  <>
                    <Button variant="outline" onClick={cancel} data-testid="stepup-cancel">{t("stepUpModal.cancel")}</Button>
                    {phase === "blocked" ? <Button variant="outline" onClick={fullPage} data-testid="stepup-fullpage">{t("stepUpModal.fullPage")}</Button> : null}
                    {phase === "prompt" || phase === "blocked" ? <Button onClick={() => start(active)} data-testid="stepup-continue" autoFocus>{phase === "blocked" ? t("stepUpModal.again") : t("stepUpModal.continue")}</Button> : null}
                  </>
                )}
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
