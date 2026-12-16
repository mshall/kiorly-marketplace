import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import { LifeBuoy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CardSkeleton, EmptyState, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatusBanner, StatusChip, type Tone } from "@/components/kit";
import { useCase, useCaseActions, useCases, type Case } from "@/api/careHub";
import { useFeature } from "@/hooks/useFeature";
import { formatDate, formatTime } from "@/lib/format";

const FLAG = "kiorly.resolution_center";
const CATEGORIES = ["BOOKING_PROBLEM", "PROVIDER_SERVICE", "ORDER_OR_DELIVERY", "CARE_SAFETY", "WRONG_OR_MISSING_RESULT", "PRIVACY", "ACCOUNT_SECURITY", "WRONG_IDENTITY", "PAYMENT_OR_REFUND", "OTHER"];
const TONE: Record<string, Tone> = { OPEN: "info", IN_PROGRESS: "info", AWAITING_APPROVAL: "info", RESOLVED: "warning", VERIFIED: "success" };
const newKey = () => crypto.randomUUID();

function Status({ c }: { c: Case }) {
  const { t, i18n } = useTranslation();
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      <StatusChip tone={TONE[c.status] ?? "neutral"}>{t(`careHub.cases.status.${c.status}`)}</StatusChip>
      {c.overdue && <StatusChip tone="warning">{t("careHub.cases.overdue")}</StatusChip>}
      <span className="text-muted-foreground">{t("careHub.cases.due", { date: formatDate(c.resolveDueAt, i18n.language) })}</span>
    </p>
  );
}

function List() {
  const { t } = useTranslation();
  const list = useCases(true);
  const { open } = useCaseActions();
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [summary, setSummary] = useState("");
  const [short, setShort] = useState(false);
  const key = useRef(newKey()); // one key per report: a double tap or a retry never opens two cases
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (summary.trim().length < 10) { setShort(true); return; }
    setShort(false);
    open.mutate({ category, summary: summary.trim(), requestKey: key.current }, { onSuccess: () => { setSummary(""); key.current = newKey(); } });
  };
  return (
    <>
      <form className="kx-card space-y-3 p-4 sm:p-5" onSubmit={submit} noValidate aria-labelledby="new-case">
        <h2 id="new-case" className="text-lg font-semibold">{t("careHub.cases.new")}</h2>
        <div className="space-y-1">
          <Label htmlFor="case-cat">{t("careHub.cases.category")}</Label>
          <select id="case-cat" className="min-h-11 w-full rounded-xl border bg-background px-3 text-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{t(`careHub.cases.cat.${c}`)}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="case-summary">{t("careHub.cases.summary")}</Label>
          <Textarea id="case-summary" value={summary} maxLength={2000} onChange={(e) => setSummary(e.target.value)} aria-describedby="case-hint" aria-invalid={short || undefined} />
          <p id="case-hint" className="text-xs text-muted-foreground">{t("careHub.cases.summaryHint")}</p>
        </div>
        {short && <p role="alert" className="text-sm font-medium text-destructive">{t("careHub.cases.tooShort")}</p>}
        {open.error && <p role="alert" className="text-sm font-medium text-destructive">{t("careHub.cases.failed")}</p>}
        {open.data?.emergency && <StatusBanner tone="danger" role="alert"><p className="font-semibold">{t("careHub.emergency", { number: "123" })}</p></StatusBanner>}
        <Button type="submit" disabled={open.isPending}>{t("careHub.cases.send")}</Button>
      </form>
      {list.isLoading ? <CardSkeleton rows={2} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length ? <EmptyState title={t("careHub.cases.empty")} /> : (
        <ul className="space-y-3">
          {list.data.map((c) => (
            <li key={c.id} data-testid="case-row"><Link to={`/help/cases/${c.id}`} className="kx-card kx-card-interactive block space-y-2 p-4"><p className="font-semibold">{t(`careHub.cases.cat.${c.category}`, { defaultValue: t("careHub.cases.cat.OTHER") })}</p><p className="line-clamp-2 text-sm"><bdi>{c.summary}</bdi></p><Status c={c} /></Link></li>
          ))}
        </ul>
      )}
    </>
  );
}

function Detail({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const q = useCase(id);
  const { comment, verify } = useCaseActions();
  const [note, setNote] = useState("");
  if (q.isLoading) return <CardSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const c = q.data!;
  return (
    <div className="kx-card space-y-4 p-4 sm:p-5">
      <Link to="/help/cases" className="text-sm underline">{t("careHub.cases.back")}</Link>
      <h2 className="text-lg font-semibold">{t(`careHub.cases.cat.${c.category}`, { defaultValue: t("careHub.cases.cat.OTHER") })}</h2>
      <p className="text-xs text-muted-foreground">{t("careHub.cases.reference", { id: c.id })}</p>
      <Status c={c} />
      <p><bdi>{c.summary}</bdi></p>
      {c.outcome && <div><h3 className="font-semibold">{t("careHub.cases.outcome")}</h3><p><bdi>{c.outcome}</bdi></p></div>}
      {c.status === "RESOLVED" && (
        <fieldset className="space-y-2"><legend className="font-medium">{t("careHub.cases.ask")}</legend>
          <div className="flex flex-wrap gap-2"><Button disabled={verify.isPending} onClick={() => verify.mutate({ id, confirmed: true })}>{t("careHub.cases.confirm")}</Button><Button variant="outline" disabled={verify.isPending} onClick={() => verify.mutate({ id, confirmed: false })}>{t("careHub.cases.reopen")}</Button></div>
        </fieldset>
      )}
      <div>
        <h3 className="font-semibold">{t("careHub.cases.history")}</h3>
        <ol className="space-y-2 text-sm">{c.events.map((e, i) => <li key={i}><span className="font-medium">{t(`careHub.cases.event.${e.type}`, { defaultValue: e.type })}</span> <span className="text-muted-foreground">{formatDate(e.at, i18n.language)} · {formatTime(e.at, i18n.language)}</span>{e.note && <p><bdi>{e.note}</bdi></p>}</li>)}</ol>
      </div>
      {c.status !== "VERIFIED" && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (note.trim()) comment.mutate({ id, note: note.trim() }, { onSuccess: () => setNote("") }); }}>
          <Label htmlFor="case-note">{t("careHub.cases.comment")}</Label>
          <Textarea id="case-note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" variant="outline" disabled={comment.isPending}>{t("careHub.cases.commentSend")}</Button>
        </form>
      )}
    </div>
  );
}

export default function HelpCasesPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const flag = useFeature(FLAG);
  if (flag.isLoading) return <CardSkeleton />;
  if (!flag.enabled) return <UnavailableState featureKey={FLAG} awaiting={flag.awaiting} />;
  return (
    <div className="space-y-4">
      <PageHeader title={t("careHub.cases.title")} hint={t("careHub.cases.hint")} icon={<LifeBuoy />} />
      {id ? <Detail id={id} /> : <List />}
    </div>
  );
}
