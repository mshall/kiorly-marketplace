import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { StatusChip, type Tone } from "@/components/kit";
import { Card, num } from "@/components/dash/Dash";
import { useExceptionFeed, type ExceptionSeverity } from "@/api/ccExceptions";

const TONE: Record<ExceptionSeverity, Tone> = { CRITICAL: "danger", HIGH: "danger", MEDIUM: "warning", LOW: "neutral" };

/**
 * Top exceptions for the caller's role feed (control_center.exception_feed_v1, OFF by default).
 * Renders nothing while the flag is OFF, the caller holds no feed role, or the call fails: the queue board below stays the source of truth.
 * Advisory only: each row links to the queue's own page; nothing is assigned, closed or suppressed from here.
 */
export function ExceptionTopList({ limit = 5 }: { limit?: number }) {
  const { t } = useTranslation();
  const q = useExceptionFeed(limit);
  const d = q.data;
  if (!d || d.status === "DISABLED") return null;
  return (
    <Card id="exceptions-top" title={t("controlCenter.exceptions.title")} className="mb-4">
      <div data-testid="exceptions-top">
        <p className="mb-2 text-xs text-muted-foreground">{t("controlCenter.exceptions.hint")}</p>
        {d.status === "DEGRADED" && <p className="mb-2 text-xs text-amber-600" data-testid="exceptions-degraded">{t("controlCenter.exceptions.degraded", { n: num(d.degraded.length) })}</p>}
        {d.items.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="exceptions-none">{t(d.totals.complete ? "controlCenter.exceptions.none" : "controlCenter.exceptions.noneKnown")}</p>
        ) : (
          <ol className="space-y-2" data-testid="exceptions-list">
            {d.items.map((x) => (
              <li key={x.queueId} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm" data-testid={`exception-${x.queueId}`}>
                <span className="kx-label-num text-muted-foreground">#{num(x.rank)}</span>
                <StatusChip tone={TONE[x.severity]}>{t(`controlCenter.exceptions.severity.${x.severity}`)}</StatusChip>
                <Link to={x.to} className="font-medium underline-offset-2 hover:underline">{t(`controlCenter.queues.${x.queueId}`)}</Link>
                <span className="kx-label-num">{num(x.count)}</span>
                {x.overdue && <StatusChip tone="danger">{t("controlCenter.exceptions.overdue")}</StatusChip>}
                <span className="text-xs text-muted-foreground">{t(`controlCenter.exceptions.next.${x.nextAction}`)}</span>
              </li>
            ))}
          </ol>
        )}
        {d.truncated && <p className="mt-2 text-xs text-muted-foreground">{t("controlCenter.exceptions.more", { open: num(d.totals.open), shown: num(d.items.length) })}</p>}
        <p className="mt-2 text-xs text-muted-foreground">{t("controlCenter.exceptions.noAuto")}</p>
      </div>
    </Card>
  );
}
