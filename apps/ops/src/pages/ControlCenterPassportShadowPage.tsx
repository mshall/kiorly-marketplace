import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CardSkeleton, ErrorState } from "@/components/states";
import { PageHeader, StatusChip } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { useAuth } from "@/auth/AuthProvider";
import { useRunShadow, useShadowRuns } from "@/api/passportShadow";
import { formatDateTime } from "@/lib/format";

/** Mirrors SUPER_ADMIN_ROLES in the API; the API stays the authority (it also demands a fresh MFA step-up). */
export const SHADOW_ROLES = ["super_admin", "platform_owner", "marketplace_super_admin", "business_super_admin"] as const;
export const canRunShadow = (roles: readonly string[] | undefined) => !!roles?.some((r) => (SHADOW_ROLES as readonly string[]).includes(r));

export default function ControlCenterPassportShadowPage() {
  const { t, i18n } = useTranslation();
  const { user, stepUp } = useAuth();
  const allowed = canRunShadow(user?.roles);
  const [confirm, setConfirm] = useState(false);
  const run = useRunShadow();
  const runs = useShadowRuns(allowed);
  if (!allowed) return <div className="space-y-4"><PageHeader title={t("psr.title")} /><p role="alert" data-testid="psr-denied" className="text-sm text-muted-foreground">{t("psr.denied")}</p></div>;

  const code = run.error instanceof ApiError ? run.error.code : run.error ? "ERROR" : null;
  const start = () => { setConfirm(false); run.mutate(); };
  return (
    <div className="space-y-4">
      <PageHeader title={t("psr.title")} hint={t("psr.hint")} actions={<Button data-testid="psr-run" disabled={run.isPending} onClick={() => setConfirm(true)}>{run.isPending ? t("psr.running") : t("psr.run")}</Button>} />
      <div aria-live="polite" className="space-y-3">
        {run.isPending && <p data-testid="psr-loading" className="text-sm text-muted-foreground">{t("psr.running")}</p>}
        {code && (
          <p role="alert" data-testid="psr-error" className="text-sm font-medium text-destructive">
            {code === "STEP_UP_REQUIRED" ? t("psr.stepUpNeeded") : code === "SHADOW_ONLY_IN_ISOLATED_TEST" ? t("psr.testOnly") : t("psr.failed", { code })}
            {code === "STEP_UP_REQUIRED" && stepUp && <Button variant="outline" size="sm" className="ms-2" data-testid="psr-stepup" onClick={() => void stepUp(window.location.pathname)}>{t("psr.stepUp")}</Button>}
          </p>
        )}
        {run.data && (
          <section className="kx-card space-y-2 p-5" data-testid="psr-result" aria-labelledby="psr-result-h">
            <h2 id="psr-result-h" className="text-lg font-semibold">{t("psr.result")}</h2>
            <p>{t("psr.runId")}: <bdi dir="ltr" className="font-mono" data-testid="psr-run-id">{run.data.id}</bdi></p>
            <p>{t("psr.status")}: <StatusChip tone={run.data.zeroLive ? "success" : "danger"}>{run.data.zeroLive ? t("psr.zeroLive") : t("psr.notZeroLive")}</StatusChip></p>
            <p className="text-sm text-muted-foreground">{t("psr.send")}</p>
          </section>
        )}
      </div>
      <section className="space-y-2" aria-labelledby="psr-recent">
        <h2 id="psr-recent" className="text-lg font-semibold">{t("psr.recent")}</h2>
        {runs.isLoading ? <CardSkeleton rows={1} /> : runs.error ? <ErrorState error={runs.error} onRetry={() => void runs.refetch()} /> : !runs.data?.length ? <p className="text-sm text-muted-foreground">{t("psr.empty")}</p> : (
          <ul className="space-y-2">{runs.data.map((r) => <li key={r.id} data-testid="psr-row" className="kx-card flex flex-wrap items-center gap-2 p-3"><bdi dir="ltr" className="font-mono text-sm">{r.id}</bdi><StatusChip tone={r.zeroLive ? "success" : "danger"}>{r.zeroLive ? t("psr.zeroLive") : t("psr.notZeroLive")}</StatusChip><span className="ms-auto text-xs text-muted-foreground">{formatDateTime(r.createdAt, i18n.language)}</span></li>)}</ul>
        )}
      </section>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent data-testid="psr-dialog">
          <DialogHeader><DialogTitle>{t("psr.confirmTitle")}</DialogTitle><DialogDescription>{t("psr.confirmBody")}</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="outline" onClick={() => setConfirm(false)}>{t("psr.cancel")}</Button><Button data-testid="psr-confirm" autoFocus onClick={start}>{t("psr.confirm")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
