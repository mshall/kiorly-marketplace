import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { EyeOff, PencilLine, Plus, ShieldCheck, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { PageHeader, StatusChip } from "@/components/kit";
import { useAuth } from "@/auth/AuthProvider";
import { ApiError } from "@/api/errors";
import { PROVIDER_TYPES, useDecide, useFeedbackSettings, useLexicon, useReviewQueue, useSaveConfig, useSaveSettings, useSetTerm, useTypeConfig, type Case, type Dim, type ProviderType, type Tag } from "@/api/feedback";
import { formatDateTime } from "@/lib/format";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";

const OPS = ["super_admin", "ops_admin"];
const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

function DecideDialog({ c, action, onClose }: { c: Case; action: "APPROVE" | "HIDE" | "MASK"; onClose: () => void }) {
  const { t } = useTranslation();
  const decide = useDecide();
  const [reason, setReason] = useState("");
  const [masked, setMasked] = useState(c.review?.comment ?? "");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="rv-decide">
        <DialogHeader><DialogTitle>{t(`rv.${action === "APPROVE" ? "approve" : action === "HIDE" ? "hide" : "mask"}`)}</DialogTitle><DialogDescription>{c.review?.comment ?? t("rv.noComment")}</DialogDescription></DialogHeader>
        {action === "MASK" && <div className="space-y-1.5"><Label htmlFor="rv-masked">{t("rv.masked")}</Label><Textarea id="rv-masked" value={masked} onChange={(e) => setMasked(e.target.value)} rows={4} dir="auto" data-testid="rv-masked" /></div>}
        <div className="space-y-1.5"><Label htmlFor="rv-reason">{t("rv.reason")}</Label><Input id="rv-reason" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="rv-reason" /></div>
        <DialogFooter>
          <Button disabled={reason.trim().length < 3 || decide.isPending} data-testid="rv-confirm"
            onClick={() => decide.mutate({ id: c.id, action, reason: reason.trim(), ...(action === "MASK" ? { maskedText: masked } : {}) }, { onSuccess: () => { toast.success(t("rv.done")); onClose(); }, onError: (e) => toast.error(errText(e)) })}>{t("rv.confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Queue() {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<"OPEN" | "RESOLVED">("OPEN");
  const q = useReviewQueue(status);
  const [act, setAct] = useState<{ c: Case; action: "APPROVE" | "HIDE" | "MASK" } | null>(null);
  return (
    <div className="space-y-4">
      <div className="flex gap-2" role="group">{(["OPEN", "RESOLVED"] as const).map((s) => <Button key={s} size="sm" variant={status === s ? "default" : "outline"} aria-pressed={status === s} onClick={() => setStatus(s)}>{t(s === "OPEN" ? "rv.open" : "rv.resolved")}</Button>)}</div>
      {q.isLoading ? <CardSkeleton rows={2} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data!.length ? <EmptyState title={t("rv.none")} /> : (
        <ul className="space-y-3" data-testid="rv-queue">
          {q.data!.map((c) => (
            <li key={c.id} className="kx-card space-y-3 p-4" data-testid="rv-case">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <StatusChip tone={c.kind === "REPORT" ? "warning" : "danger"}>{t(`rv.kind.${c.kind}`, { defaultValue: c.kind })}</StatusChip>
                {(c.matches?.categories ?? []).map((k) => <StatusChip key={k} tone="neutral" dot={false}>{t(`rv.cat.${k}`, { defaultValue: k })}</StatusChip>)}
                {c.review && <span className="inline-flex items-center gap-1 text-muted-foreground"><Star className="h-3.5 w-3.5 fill-pulse text-pulse" aria-hidden="true" />{c.review.overall} · {c.review.providerType} · {c.review.providerRef}</span>}
                {!!c.review?.reportCount && <span className="text-muted-foreground">{t("rv.reports", { n: c.review.reportCount })}</span>}
                <span className="ms-auto text-xs text-muted-foreground">{formatDateTime(c.createdAt, i18n.language)}</span>
              </div>
              <p className="whitespace-pre-line rounded-lg bg-muted/60 p-3" dir="auto">{c.review?.comment ?? t("rv.noComment")}</p>
              {c.status === "OPEN" ? (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setAct({ c, action: "APPROVE" })} data-testid="rv-approve"><ShieldCheck className="h-4 w-4" aria-hidden="true" />{t("rv.approve")}</Button>
                  <Button size="sm" variant="outline" onClick={() => setAct({ c, action: "MASK" })} disabled={!c.review?.comment} data-testid="rv-mask"><PencilLine className="h-4 w-4" aria-hidden="true" />{t("rv.mask")}</Button>
                  <Button size="sm" variant="destructive" onClick={() => setAct({ c, action: "HIDE" })} data-testid="rv-hide"><EyeOff className="h-4 w-4" aria-hidden="true" />{t("rv.hide")}</Button>
                </div>
              ) : <p className="text-sm"><b>{t("rv.resolution")}:</b> {c.resolution} · <b>{t("rv.note")}:</b> {c.note}</p>}
            </li>
          ))}
        </ul>
      )}
      {act && <DecideDialog c={act.c} action={act.action} onClose={() => setAct(null)} />}
    </div>
  );
}

function Questions() {
  const { t } = useTranslation();
  const [type, setType] = useState<ProviderType>("CLINIC_DOCTOR");
  const q = useTypeConfig(type);
  const save = useSaveConfig();
  // edits live on top of the loaded version (no effect copying server data into state); cleared when the type changes or the save lands
  const [dimEdits, setDimEdits] = useState<Dim[] | null>(null);
  const [tagEdits, setTagEdits] = useState<Tag[] | null>(null);
  const dims = dimEdits ?? q.data?.dimensions ?? [];
  const tags = tagEdits ?? q.data?.tags ?? [];
  const setDims = (f: (c: Dim[]) => Dim[]) => setDimEdits(f(dims));
  const setTags = (f: (c: Tag[]) => Tag[]) => setTagEdits(f(tags));
  const upd = <T,>(set: (f: (c: T[]) => T[]) => void, i: number, patch: Partial<T>) => set((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1"><Label htmlFor="rv-type">{t("rv.type")}</Label>
          <select id="rv-type" className="h-10 rounded-md border bg-background px-3" value={type} onChange={(e) => { setType(e.target.value as ProviderType); setDimEdits(null); setTagEdits(null); }} data-testid="rv-type">{PROVIDER_TYPES.map((p) => <option key={p} value={p}>{p}</option>)}</select></div>
        {q.data && <StatusChip tone="info" dot={false}>{t("rv.version", { v: q.data.version })}</StatusChip>}
      </div>
      {q.isLoading ? <CardSkeleton rows={2} /> : q.error ? <ErrorState error={q.error} /> : (
        <>
          <section className="kx-card space-y-2 p-4">
            <h2 className="font-semibold">{t("rv.dims")}</h2>
            <div className="grid grid-cols-[8rem_1fr_1fr_4rem] gap-2 text-xs font-semibold text-muted-foreground"><span>{t("rv.key")}</span><span>{t("rv.en")}</span><span>{t("rv.ar")}</span><span>{t("rv.active")}</span></div>
            {dims.map((d, i) => (
              <div key={i} className="grid grid-cols-[8rem_1fr_1fr_4rem] items-center gap-2" data-testid={`rv-dim-${d.key || i}`}>
                <Input aria-label={t("rv.key")} value={d.key} disabled={d.key === "overall"} onChange={(e) => upd(setDims, i, { key: e.target.value })} className="font-mono text-xs" />
                <Input aria-label={t("rv.en")} value={d.en} onChange={(e) => upd(setDims, i, { en: e.target.value })} />
                <Input aria-label={t("rv.ar")} value={d.ar} dir="rtl" onChange={(e) => upd(setDims, i, { ar: e.target.value })} />
                <Switch aria-label={t("rv.active")} checked={d.active} disabled={d.key === "overall"} onCheckedChange={(v) => upd(setDims, i, { active: v })} />
              </div>
            ))}
            <p className="text-xs text-muted-foreground">{t("rv.overallLocked")}</p>
            <Button size="sm" variant="outline" onClick={() => setDims((c) => [...c, { key: "", en: "", ar: "", active: true, order: c.length }])}><Plus className="h-4 w-4" aria-hidden="true" />{t("rv.addDim")}</Button>
          </section>
          <section className="kx-card space-y-2 p-4">
            <h2 className="font-semibold">{t("rv.tags")}</h2>
            {tags.map((g, i) => (
              <div key={i} className="grid grid-cols-[8rem_1fr_1fr_7rem_4rem] items-center gap-2">
                <Input aria-label={t("rv.key")} value={g.key} onChange={(e) => upd(setTags, i, { key: e.target.value })} className="font-mono text-xs" />
                <Input aria-label={t("rv.en")} value={g.en} onChange={(e) => upd(setTags, i, { en: e.target.value })} />
                <Input aria-label={t("rv.ar")} value={g.ar} dir="rtl" onChange={(e) => upd(setTags, i, { ar: e.target.value })} />
                <select aria-label={t("rv.tone")} className="h-10 rounded-md border bg-background px-2 text-sm" value={g.tone} onChange={(e) => upd(setTags, i, { tone: e.target.value as Tag["tone"] })}><option value="POSITIVE">{t("rv.positive")}</option><option value="NEGATIVE">{t("rv.negative")}</option></select>
                <Switch aria-label={t("rv.active")} checked={g.active} onCheckedChange={(v) => upd(setTags, i, { active: v })} />
              </div>
            ))}
            <Button size="sm" variant="outline" onClick={() => setTags((c) => [...c, { key: "", en: "", ar: "", tone: "POSITIVE", active: true }])}><Plus className="h-4 w-4" aria-hidden="true" />{t("rv.addTag")}</Button>
          </section>
          <Button onClick={() => save.mutate({ type, dimensions: dims, tags }, { onSuccess: () => { setDimEdits(null); setTagEdits(null); toast.success(t("rv.saved")); }, onError: (e) => toast.error(errText(e)) })} disabled={save.isPending} data-testid="rv-save-config">{t("rv.save")}</Button>
        </>
      )}
    </div>
  );
}

function LexiconTab() {
  const { t } = useTranslation();
  const q = useLexicon();
  const set = useSetTerm();
  const [term, setTerm] = useState(""); const [lang, setLang] = useState("AR"); const [cat, setCat] = useState("PROFANITY");
  if (q.isLoading) return <CardSkeleton rows={2} />;
  if (q.error) return <ErrorState error={q.error} />;
  const L = q.data!;
  const toggle = (x: { term: string; lang: string; category: string; active: boolean }) => set.mutate({ ...x, active: !x.active }, { onError: (e) => toast.error(errText(e)) });
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("rv.lexiconHint")}</p>
      <form className="kx-card flex flex-wrap items-end gap-2 p-4" onSubmit={(e) => { e.preventDefault(); if (term.trim()) set.mutate({ term: term.trim(), lang, category: cat, active: true }, { onSuccess: () => setTerm(""), onError: (er) => toast.error(errText(er)) }); }}>
        <div className="space-y-1"><Label htmlFor="rv-term">{t("rv.term")}</Label><Input id="rv-term" value={term} onChange={(e) => setTerm(e.target.value)} dir="auto" data-testid="rv-term" /></div>
        <div className="space-y-1"><Label htmlFor="rv-lang">{t("rv.lang")}</Label><select id="rv-lang" className="h-10 rounded-md border bg-background px-2" value={lang} onChange={(e) => setLang(e.target.value)}>{["AR", "ARABIZI", "EN"].map((l) => <option key={l}>{l}</option>)}</select></div>
        <div className="space-y-1"><Label htmlFor="rv-cat">{t("rv.category")}</Label><select id="rv-cat" className="h-10 rounded-md border bg-background px-2" value={cat} onChange={(e) => setCat(e.target.value)}>{L.categories.map((c) => <option key={c} value={c}>{t(`rv.cat.${c}`)}</option>)}</select></div>
        <Button type="submit" disabled={set.isPending}><Plus className="h-4 w-4" aria-hidden="true" />{t("rv.add")}</Button>
      </form>
      {[["custom", L.custom], ["builtIn", L.builtIn]].map(([k, rows]) => (
        <section key={k as string} className="kx-card p-4">
          <h2 className="mb-2 font-semibold">{t(`rv.${k}`)}</h2>
          <ul className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {(rows as typeof L.builtIn).map((x) => (
              <li key={`${x.lang}:${x.term}`} className="flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-sm">
                <span className="min-w-0 truncate" dir="auto"><bdi>{x.term}</bdi> <span className="text-xs text-muted-foreground">{x.lang} · {t(`rv.cat.${x.category}`)}</span></span>
                <Button size="sm" variant="ghost" onClick={() => toggle(x)} aria-label={`${x.active ? t("rv.turnOff") : t("rv.turnOn")}: ${x.term}`}>{x.active ? t("rv.on") : t("rv.off")}</Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function SettingsTab() {
  const { t } = useTranslation();
  const q = useFeedbackSettings();
  const save = useSaveSettings();
  const [edits, setEdits] = useState<Record<string, number | boolean>>({});
  const v = { ...(q.data ?? {}), ...edits };
  const setV = (f: (c: Record<string, number | boolean>) => Record<string, number | boolean>) => setEdits(f(v));
  useUnsavedGuard(Object.entries(edits).some(([k, x]) => (q.data as Record<string, unknown> | undefined)?.[k] !== x));
  if (q.isLoading) return <CardSkeleton rows={2} />;
  if (q.error) return <ErrorState error={q.error} />;
  return (
    <form className="kx-card max-w-xl space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); save.mutate(v, { onSuccess: () => toast.success(t("rv.saved")), onError: (er) => toast.error(errText(er)) }); }}>
      {Object.entries(v).map(([k, val]) => (
        <div key={k} className="flex items-center justify-between gap-4">
          <Label htmlFor={`rv-s-${k}`}>{t(`rv.settings.${k}`, { defaultValue: k })}</Label>
          {typeof val === "boolean" ? <Switch id={`rv-s-${k}`} checked={val} onCheckedChange={(x) => setV((c) => ({ ...c, [k]: x }))} />
            : <Input id={`rv-s-${k}`} type="number" step={k === "bayesPriorMean" ? 0.1 : 1} className="w-28" value={String(val)} onChange={(e) => setV((c) => ({ ...c, [k]: Number(e.target.value) }))} />}
        </div>
      ))}
      <Button type="submit" disabled={save.isPending}>{t("rv.save")}</Button>
    </form>
  );
}

/** Patient feedback engine (contracts 1.64.0): moderation for ops; the questions per provider type for ops and marketing. */
export default function ReviewsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const ops = (user?.roles ?? []).some((r) => OPS.includes(r));
  return (
    <div>
      <PageHeader title={t("rv.title")} hint={t("rv.hint")} icon={<Star />} />
      <Tabs defaultValue={ops ? "queue" : "questions"}>
        <TabsList>
          {ops && <TabsTrigger value="queue">{t("rv.tabs.queue")}</TabsTrigger>}
          <TabsTrigger value="questions">{t("rv.tabs.questions")}</TabsTrigger>
          {ops && <TabsTrigger value="lexicon">{t("rv.tabs.lexicon")}</TabsTrigger>}
          {ops && <TabsTrigger value="settings">{t("rv.tabs.settings")}</TabsTrigger>}
        </TabsList>
        {ops && <TabsContent value="queue" className="pt-4"><Queue /></TabsContent>}
        <TabsContent value="questions" className="pt-4"><Questions /></TabsContent>
        {ops && <TabsContent value="lexicon" className="pt-4"><LexiconTab /></TabsContent>}
        {ops && <TabsContent value="settings" className="pt-4"><SettingsTab /></TabsContent>}
      </Tabs>
    </div>
  );
}
