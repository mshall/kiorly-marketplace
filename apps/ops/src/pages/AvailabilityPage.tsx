import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CardSkeleton, ErrorState } from "@/components/states";
import { PageHeader, StatusChip } from "@/components/kit";
import { formatDateTime } from "@/lib/format";
import { useLaunchNotice, usePolicyAction, useReadiness, useWaiting, type Mode, type Version } from "@/api/availability";

const MODES: Mode[] = ["INTERNAL_TEST", "INVESTOR_DEMO", "PUBLIC_PRELAUNCH", "LIVE"];
const box = "rounded-2xl border bg-card p-4";
const selectCls = "h-11 w-full max-w-full rounded-xl border border-input bg-card px-3 text-sm";

/** Where a market's availability is set: versions, a second approver, a date, rollback and the emergency pause. The decision shown here is the one every channel reads. */
export default function AvailabilityPage() {
  const { t, i18n } = useTranslation();
  const [market, setMarket] = useState("EG");
  const q = useReadiness(market); const waiting = useWaiting(market);
  const act = usePolicyAction(market); const notice = useLaunchNotice(market);
  const [mode, setMode] = useState<Mode>("PUBLIC_PRELAUNCH"); const [when, setWhen] = useState(""); const [note, setNote] = useState(""); const [toVersion, setToVersion] = useState("");
  const [noticeClass, setNoticeClass] = useState<"TRANSACTIONAL" | "MARKETING">("TRANSACTIONAL");
  const run = (path: string, body: object, ok: string) => act.mutate({ path, body }, { onSuccess: () => toast.success(ok), onError: (e) => toast.error((e as Error).message) });
  const needNote = note.trim().length < 5;
  const d = q.data?.decision;
  return (
    <div className="space-y-5" data-testid="availability-page">
      <PageHeader title={t("avail.title")} hint={t("avail.hint")} />
      <div className="flex items-center gap-2"><Label htmlFor="av-market">{t("avail.market")}</Label><Input id="av-market" className="h-11 w-24" maxLength={2} value={market} onChange={(e) => setMarket(e.target.value.toUpperCase())} /></div>
      {q.isLoading ? <CardSkeleton rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          <section className={box} data-testid="av-decision" aria-labelledby="av-dec"><h2 id="av-dec" className="text-lg">{t("avail.decision")}</h2>
            <p className="mt-2 flex flex-wrap items-center gap-2"><StatusChip tone={d?.bookingOpen ? "success" : "warning"}>{d?.state}</StatusChip><span>{d?.bookingOpen ? t("avail.bookingOpen") : t("avail.bookingClosed")}</span>{d?.label && <b>{d.label}</b>}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("avail.reasons")}: {d?.reasons.length ? d.reasons.join(", ") : t("avail.none")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("avail.inForce")}: {q.data?.inForce ? `v${q.data.inForce.version} ${q.data.inForce.mode}${q.data.inForce.paused ? " (paused)" : ""}` : t("avail.defaultFromFlag")}{q.data?.upcoming ? ` · ${t("avail.next")}: v${q.data.upcoming.version} ${q.data.upcoming.effectiveFrom ? formatDateTime(q.data.upcoming.effectiveFrom, i18n.language) : ""}` : ""}</p>
          </section>
          <section className={`${box} space-y-3`} aria-labelledby="av-draft"><h2 id="av-draft" className="text-lg">{t("avail.draft")}</h2>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 max-w-full"><Label htmlFor="av-mode">{t("avail.mode")}</Label><select id="av-mode" className={selectCls} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>{MODES.map((m) => <option key={m} value={m}>{t(`avail.modes.${m}`)}</option>)}</select></div>
              <div className="min-w-0 max-w-full"><Label htmlFor="av-when">{t("avail.effectiveFrom")}</Label><Input id="av-when" type="datetime-local" className="h-11" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
            </div>
            <div className="min-w-0 max-w-full"><Label htmlFor="av-note">{t("avail.reason")}</Label><Textarea id="av-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></div>
            <div className="flex flex-wrap gap-2">
              <Button disabled={needNote || act.isPending} data-testid="av-create" onClick={() => run("drafts", { mode, note, ...(when ? { effectiveFrom: new Date(when).toISOString() } : {}) }, t("avail.draftSaved"))}>{t("avail.createDraft")}</Button>
              <Button variant="destructive" disabled={needNote || act.isPending} data-testid="av-pause" onClick={() => run("pause", { note }, t("avail.paused"))}>{t("avail.pause")}</Button>
              <Button variant="outline" disabled={needNote || act.isPending} data-testid="av-resume" onClick={() => run("resume", { note }, t("avail.resumeDrafted"))}>{t("avail.resume")}</Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("avail.twoPersons")}</p>
          </section>
          <section className={`${box} space-y-3`} aria-labelledby="av-hist"><h2 id="av-hist" className="text-lg">{t("avail.history")}</h2>
            <ul className="space-y-2" data-testid="av-history">
              {(q.data?.history ?? []).map((v: Version) => (
                <li key={v.id} className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm" data-testid={`av-v${v.version}`}>
                  <b>v{v.version}</b><span>{v.mode}{v.paused ? " · paused" : ""}{v.emergency ? " · emergency" : ""}</span><StatusChip tone={v.status === "APPROVED" ? "success" : v.status === "REJECTED" ? "danger" : "warning"}>{v.status}</StatusChip>
                  <span className="text-muted-foreground">{v.createdBy}{v.approvedBy ? ` → ${v.approvedBy}` : ""} · {v.note}</span>
                  {v.status === "DRAFT" && <span className="ms-auto flex gap-2">
                    <Button size="sm" data-testid={`av-approve-${v.version}`} disabled={act.isPending} onClick={() => run(`versions/${v.version}/decision`, { approve: true }, t("avail.approved"))}>{t("avail.approve")}</Button>
                    <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => run(`versions/${v.version}/decision`, { approve: false, note: note || "rejected" }, t("avail.rejected"))}>{t("avail.reject")}</Button></span>}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-end gap-2"><div className="min-w-0 max-w-full"><Label htmlFor="av-to">{t("avail.rollbackTo")}</Label><Input id="av-to" className="h-11 w-28" inputMode="numeric" value={toVersion} onChange={(e) => setToVersion(e.target.value.replace(/\D/g, ""))} /></div>
              <Button variant="outline" disabled={!toVersion || needNote || act.isPending} data-testid="av-rollback" onClick={() => run("rollback", { toVersion: Number(toVersion), note }, t("avail.rolledBack"))}>{t("avail.rollback")}</Button></div>
          </section>
          <section className={`${box} space-y-3`} aria-labelledby="av-int"><h2 id="av-int" className="text-lg">{t("avail.interest")}</h2>
            <p className="text-sm text-muted-foreground">{t("avail.interestHint")}</p>
            <ul className="text-sm" data-testid="av-waiting">{(waiting.data ?? []).map((w, i) => <li key={i}>{w.kind} · {w.service}{w.district ? ` · ${w.district}` : ""}: <b>{w.waiting}</b></li>)}{waiting.data?.length === 0 && <li>{t("avail.none")}</li>}</ul>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 max-w-full"><Label htmlFor="av-class">{t("avail.noticeClass")}</Label><select id="av-class" className={selectCls} value={noticeClass} onChange={(e) => setNoticeClass(e.target.value as "TRANSACTIONAL" | "MARKETING")}><option value="TRANSACTIONAL">{t("avail.transactional")}</option><option value="MARKETING">{t("avail.marketing")}</option></select></div>
              <Button variant="outline" data-testid="av-notice-dry" disabled={notice.isPending} onClick={() => notice.mutate({ dryRun: true, messageClass: noticeClass }, { onError: (e) => toast.error((e as Error).message) })}>{t("avail.dryRun")}</Button>
              <Button data-testid="av-notice-send" disabled={notice.isPending || !d?.bookingOpen || notice.data?.dryRun !== true} onClick={() => notice.mutate({ dryRun: false, messageClass: noticeClass }, { onSuccess: (r) => toast.success(`${r.sent ?? 0}`), onError: (e) => toast.error((e as Error).message) })}>{t("avail.send")}</Button>
            </div>
            {notice.data && <p className="text-sm" data-testid="av-notice-result">{notice.data.dryRun ? `${t("avail.wouldSend")}: ${notice.data.wouldSend}` : `${t("avail.sent")}: ${notice.data.sent} / ${t("avail.failed")}: ${notice.data.failed}`} · <b>{t("avail.proposed")}</b></p>}
          </section>
        </>
      )}
    </div>
  );
}
