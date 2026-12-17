import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/api/errors";
import { useAuth } from "@/auth/AuthProvider";
import { CardSkeleton, ErrorState } from "@/components/states";
import { PageHeader, StatusChip } from "@/components/kit";
import { formatDateTime } from "@/lib/format";
import {
  PLACEHOLDERS, ROUTES, SD_TYPES, SECTION_KEY, SECTIONS, useDecide, useRollback, useSaveSection, useSeoOverview, useValidateSection,
  type Issue, type MetaEntry, type SeoSection, type SeoSurface, type Settings, type VersionRow,
} from "@/api/seoSettings";

const box = "rounded-2xl border bg-card p-4";
const tabCls = (on: boolean) => `h-11 rounded-xl border px-4 text-sm font-semibold ${on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card"}`;
const selectCls = "h-11 rounded-xl border border-input bg-card px-3 text-sm";
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
/** Drop empty strings and empty objects so the API stores only what Marketing actually set. */
function prune<T>(v: T): T {
  if (Array.isArray(v)) return v.map(prune) as T;
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) { const p = prune(x); if (p === "" || p === undefined || (p && typeof p === "object" && !Array.isArray(p) && !Object.keys(p).length)) continue; o[k] = p; }
    return o as T;
  }
  return v;
}

/**
 * SEO settings for Marketing (3 Dec 2026). Kiorly marketing edits the marketplace, Kiorly marketing edits the Kiorly site, ops reads both. Everything is a new
 * version with a reason; ROBOTS and REDIRECTS wait for a second person. The settings can only narrow what the sites do: test hosts stay noindex whatever is saved here.
 */
export default function SeoSettingsPage() {
  const { t } = useTranslation(); const { user } = useAuth();
  const roles = user?.roles ?? [];
  const surfaces: SeoSurface[] = roles.includes("kiorly_marketing") && !roles.includes("marketing") && !roles.includes("super_admin") && !roles.includes("ops_admin") ? ["kiorly-site"] : ["kiorex-marketplace", "kiorly-site"];
  const [surface, setSurface] = useState<SeoSurface>(surfaces[0]!);
  const [section, setSection] = useState<SeoSection>("META");
  const ov = useSeoOverview(surface);
  return (
    <div className="space-y-6" data-testid="seo-settings">
      <PageHeader title={t("seoSet.title")} hint={t("seoSet.hint")} icon={<Search className="h-5 w-5" aria-hidden />} />
      <div role="tablist" aria-label={t("seoSet.surface")} className="flex flex-wrap gap-2">
        {surfaces.map((s) => <button key={s} type="button" role="tab" aria-selected={surface === s} className={tabCls(surface === s)} onClick={() => setSurface(s)} data-testid={`seo-surface-${s}`}>{t(`seoSet.surfaces.${s}`)}</button>)}
      </div>
      {ov.isLoading ? <CardSkeleton /> : ov.isError || !ov.data ? <ErrorState onRetry={() => void ov.refetch()} /> : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="seo-safety">{t("seoSet.safety")} {ov.data.signed ? t("seoSet.signed") : t("seoSet.unsigned")}</p>
          <Pending surface={surface} rows={ov.data.pending} me={user?.sub ?? ""} canWrite={ov.data.canWrite} />
          <div role="tablist" aria-label={t("seoSet.sections")} className="flex flex-wrap gap-2">
            {SECTIONS.map((s) => <button key={s} type="button" role="tab" aria-selected={section === s} className={tabCls(section === s)} onClick={() => setSection(s)} data-testid={`seo-tab-${s}`}>
              {t(`seoSet.section.${s}`)} <span className="ms-1 opacity-70">v{ov.data.effective.versions[s] ?? 0}</span>{ov.data.makerChecker.includes(s) ? <span className="ms-1 text-xs">({t("seoSet.twoPerson")})</span> : null}
            </button>)}
          </div>
          <Editor key={`${surface}-${section}-${ov.data.effective.versions[section]}`} surface={surface} section={section} settings={ov.data.effective} canWrite={ov.data.canWrite} makerChecker={ov.data.makerChecker.includes(section)} />
          <History surface={surface} section={section} rows={ov.data.history[section] ?? []} canWrite={ov.data.canWrite} />
        </>
      )}
    </div>
  );
}

function Pending({ surface, rows, me, canWrite }: { surface: SeoSurface; rows: VersionRow[]; me: string; canWrite: boolean }) {
  const { t, i18n } = useTranslation(); const decide = useDecide(surface);
  if (!rows.length) return null;
  const act = (id: string, action: "approve" | "reject" | "withdraw") => decide.mutate({ id, action }, { onSuccess: () => toast.success(t(`seoSet.done.${action}`)), onError: (e) => toast.error(errText(t, e)) });
  return (
    <section className={box} aria-labelledby="seo-pending-h" data-testid="seo-pending">
      <h2 id="seo-pending-h" className="mb-2 font-semibold">{t("seoSet.pending")}</h2>
      <ul className="space-y-2">{rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-2">
          <StatusChip tone="warning">{t(`seoSet.section.${r.section}`)} v{r.version}</StatusChip>
          <span className="text-sm">{r.reason}</span><span className="text-xs text-muted-foreground">{formatDateTime(r.createdAt, i18n.language)}</span>
          {canWrite && r.createdBy !== me ? <><Button size="sm" onClick={() => act(r.id, "approve")}>{t("seoSet.approve")}</Button><Button size="sm" variant="outline" onClick={() => act(r.id, "reject")}>{t("seoSet.reject")}</Button></> : null}
          {r.createdBy === me ? <><span className="text-xs text-muted-foreground">{t("seoSet.yours")}</span><Button size="sm" variant="outline" onClick={() => act(r.id, "withdraw")}>{t("seoSet.withdraw")}</Button></> : null}
        </li>))}
      </ul>
    </section>
  );
}

function History({ surface, section, rows, canWrite }: { surface: SeoSurface; section: SeoSection; rows: VersionRow[]; canWrite: boolean }) {
  const { t, i18n } = useTranslation(); const rb = useRollback(surface);
  if (!rows.length) return <p className="text-sm text-muted-foreground">{t("seoSet.noHistory")}</p>;
  return (
    <section className={box} aria-labelledby="seo-hist-h">
      <h2 id="seo-hist-h" className="mb-2 font-semibold">{t("seoSet.history")}</h2>
      <ul className="space-y-1 text-sm">{rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-2">
          <span className="font-mono">v{r.version}</span><StatusChip tone={r.status === "ACTIVE" ? "success" : r.status === "PENDING_APPROVAL" ? "warning" : "neutral"}>{t(`seoSet.status.${r.status}`)}</StatusChip>
          <span>{r.reason}</span><span className="text-xs text-muted-foreground">{formatDateTime(r.createdAt, i18n.language)}</span>
          {canWrite && r.status !== "ACTIVE" && r.status !== "PENDING_APPROVAL" ? <Button disabled={rb.isPending} size="sm" variant="outline" onClick={() => rb.mutate({ section, version: r.version, reason: t("seoSet.rollbackReason") }, { onSuccess: () => toast.success(t("seoSet.done.rollback")), onError: (e) => toast.error(errText(t, e)) })}>{t("seoSet.rollback")}</Button> : null}
        </li>))}
      </ul>
    </section>
  );
}

function errText(t: (k: string) => string, e: unknown): string { const code = e instanceof ApiError ? e.code : ""; const k = `seoSet.err.${code}`; return code && t(k) !== k ? t(k) : t("seoSet.err.generic"); }

function Editor({ surface, section, settings, canWrite, makerChecker }: { surface: SeoSurface; section: SeoSection; settings: Settings; canWrite: boolean; makerChecker: boolean }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Settings[keyof Settings]>(() => structuredClone(settings[SECTION_KEY[section]]));
  const [reason, setReason] = useState(""); const [issues, setIssues] = useState<Issue[]>([]);
  const save = useSaveSection(surface); const check = useValidateSection(surface);
  const payload = useMemo(() => prune(draft), [draft]);
  const submit = () => check.mutate({ section, payload }, {
    onSuccess: (r) => {
      if (!r.ok) { setIssues(r.issues); return; }
      save.mutate({ section, payload, reason }, { onSuccess: () => { toast.success(t(makerChecker ? "seoSet.done.proposed" : "seoSet.done.saved")); setReason(""); }, onError: (e) => { if (e instanceof ApiError && Array.isArray(e.details?.issues)) setIssues(e.details!.issues as Issue[]); toast.error(errText(t, e)); } });
    },
    onError: (e) => toast.error(errText(t, e)),
  });
  const set = (v: unknown) => { setIssues([]); setDraft(v as Settings[keyof Settings]); };
  return (
    <section className={`${box} space-y-4`} aria-labelledby="seo-ed-h" data-testid={`seo-editor-${section}`}>
      <h2 id="seo-ed-h" className="font-semibold">{t(`seoSet.section.${section}`)}</h2>
      <p className="text-sm text-muted-foreground">{t(`seoSet.help.${section}`)}</p>
      <fieldset disabled={!canWrite} className="space-y-4">
        {section === "META" ? <MetaEditor surface={surface} v={draft as Settings["meta"]} set={set} /> : null}
        {section === "INDEXING" ? <IndexingEditor surface={surface} v={draft as Settings["indexing"]} set={set} /> : null}
        {section === "ROBOTS" ? <LinesField id="robots" label={t("seoSet.robots.disallow")} value={(draft as Settings["robots"]).disallow} onChange={(x) => set({ disallow: x })} /> : null}
        {section === "REDIRECTS" ? <RedirectsEditor v={draft as Settings["redirects"]} set={set} /> : null}
        {section === "VERIFICATION" ? (["google", "bing", "yandex"] as const).map((k) => <Field key={k} id={`ver-${k}`} label={t(`seoSet.verification.${k}`)} value={(draft as Settings["verification"])[k] ?? ""} onChange={(x) => set({ ...(draft as object), [k]: x })} />) : null}
        {section === "ANALYTICS" ? <><p className="text-sm">{t("seoSet.analytics.note")}</p>{(["ga4", "gtm"] as const).map((k) => <Field key={k} id={`an-${k}`} label={t(`seoSet.analytics.${k}`)} value={(draft as Settings["analytics"])[k] ?? ""} onChange={(x) => set({ ...(draft as object), [k]: x })} />)}</> : null}
        {issues.length ? <ul role="alert" className="list-disc space-y-1 ps-5 text-sm text-destructive" data-testid="seo-issues">{issues.map((i, n) => <li key={n}><span className="font-mono">{i.path}</span>: {i.message}</li>)}</ul> : null}
        {canWrite ? (
          <div className="space-y-2">
            <Label htmlFor="seo-reason">{t("seoSet.reason")}</Label>
            <Textarea id="seo-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
            <Button onClick={submit} disabled={reason.trim().length < 3 || save.isPending || check.isPending} data-testid="seo-save">{t(makerChecker ? "seoSet.propose" : "seoSet.save")}</Button>
          </div>
        ) : <p className="text-sm text-muted-foreground">{t("seoSet.readOnly")}</p>}
      </fieldset>
    </section>
  );
}

function Field({ id, label, value, onChange, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return <div className="space-y-1"><Label htmlFor={id}>{label}</Label><Input id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={hint ? `${id}-hint` : undefined} />{hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}</div>;
}
function LinesField({ id, label, value, onChange }: { id: string; label: string; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join("\n"));
  return <div className="space-y-1"><Label htmlFor={id}>{label}</Label><Textarea id={id} rows={5} value={text} onChange={(e) => { setText(e.target.value); onChange(lines(e.target.value)); }} className="font-mono" /></div>;
}

function MetaTexts({ idp, e, set, ph }: { idp: string; e: MetaEntry; set: (e: MetaEntry) => void; ph?: string }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {(["en", "ar"] as const).map((l) => (
        <div key={l} className="space-y-2" lang={l} dir={l === "ar" ? "rtl" : "ltr"}>
          <Field id={`${idp}-${l}-t`} label={`${t("seoSet.meta.title")} (${l.toUpperCase()})`} value={e[l]?.title ?? ""} onChange={(x) => set({ ...e, [l]: { ...e[l], title: x } })} hint={ph} />
          <Field id={`${idp}-${l}-d`} label={`${t("seoSet.meta.description")} (${l.toUpperCase()})`} value={e[l]?.description ?? ""} onChange={(x) => set({ ...e, [l]: { ...e[l], description: x } })} />
        </div>
      ))}
      <Field id={`${idp}-og`} label={t("seoSet.meta.ogImage")} value={e.ogImage ?? ""} onChange={(x) => set({ ...e, ogImage: x })} />
    </div>
  );
}

function MetaEditor({ surface, v, set }: { surface: SeoSurface; v: Settings["meta"]; set: (v: unknown) => void }) {
  const { t } = useTranslation();
  const ph = `${t("seoSet.meta.placeholders")}: ${PLACEHOLDERS[surface].map((p) => `{${p}}`).join(" ")}`;
  const [newKey, setNewKey] = useState("");
  return (
    <div className="space-y-4">
      <Field id="og-default" label={t("seoSet.meta.defaultOg")} value={v.defaultOgImage ?? ""} onChange={(x) => set({ ...v, defaultOgImage: x })} hint={t("seoSet.meta.ogHint")} />
      {ROUTES[surface].map((r) => (
        <details key={r} className="rounded-xl border p-3"><summary className="cursor-pointer font-medium">{t("seoSet.meta.route")}: {r}</summary>
          <div className="pt-3"><MetaTexts idp={`r-${r}`} e={v.routes[r] ?? {}} set={(e) => set({ ...v, routes: { ...v.routes, [r]: e } })} ph={ph} /></div>
        </details>
      ))}
      {surface === "kiorex-marketplace" ? (
        <div className="space-y-3">
          <h3 className="font-medium">{t("seoSet.meta.entities")}</h3>
          <p className="text-xs text-muted-foreground">{t("seoSet.meta.entityHint")}</p>
          {Object.entries(v.entities).map(([k, e]) => (
            <div key={k} className="rounded-xl border p-3"><div className="mb-2 flex items-center justify-between"><span className="font-mono text-sm">{k}</span><Button size="sm" variant="outline" onClick={() => { const n = { ...v.entities }; delete n[k]; set({ ...v, entities: n }); }}>{t("seoSet.remove")}</Button></div>
              <MetaTexts idp={`e-${k}`} e={e} set={(x) => set({ ...v, entities: { ...v.entities, [k]: x } })} /></div>
          ))}
          <div className="flex flex-wrap items-end gap-2"><Field id="ent-new" label={t("seoSet.meta.entityKey")} value={newKey} onChange={setNewKey} /><Button variant="outline" disabled={!/^[a-z]+:[a-z0-9-]+$/.test(newKey)} onClick={() => { set({ ...v, entities: { ...v.entities, [newKey]: {} } }); setNewKey(""); }}>{t("seoSet.add")}</Button></div>
        </div>
      ) : null}
    </div>
  );
}

function IndexingEditor({ surface, v, set }: { surface: SeoSurface; v: Settings["indexing"]; set: (v: unknown) => void }) {
  const { t } = useTranslation();
  const flag = (r: string, f: "indexable" | "sitemap", on: boolean) => { const cur = { ...(v.routes[r] ?? {}) }; if (on) delete cur[f]; else cur[f] = false; set({ ...v, routes: { ...v.routes, [r]: cur } }); };
  return (
    <div className="space-y-4">
      <table className="w-full text-sm"><thead><tr><th className="text-start">{t("seoSet.meta.route")}</th><th>{t("seoSet.indexing.indexable")}</th><th>{t("seoSet.indexing.sitemap")}</th></tr></thead>
        <tbody>{ROUTES[surface].map((r) => (
          <tr key={r}><td>{r}</td>
            <td className="text-center"><input type="checkbox" aria-label={`${t("seoSet.indexing.indexable")} ${r}`} checked={v.routes[r]?.indexable !== false} onChange={(e) => flag(r, "indexable", e.target.checked)} /></td>
            <td className="text-center"><input type="checkbox" aria-label={`${t("seoSet.indexing.sitemap")} ${r}`} checked={v.routes[r]?.sitemap !== false} onChange={(e) => flag(r, "sitemap", e.target.checked)} /></td></tr>
        ))}</tbody></table>
      <LinesField id="noindex-paths" label={t("seoSet.indexing.noindexPaths")} value={v.noindexPaths} onChange={(x) => set({ ...v, noindexPaths: x })} />
      <div className="space-y-2"><h3 className="font-medium">{t("seoSet.indexing.canonical")}</h3>
        {v.canonicalOverrides.map((c, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <Field id={`co-p-${i}`} label={t("seoSet.indexing.path")} value={c.path} onChange={(x) => set({ ...v, canonicalOverrides: v.canonicalOverrides.map((y, j) => (j === i ? { ...y, path: x } : y)) })} />
            <Field id={`co-c-${i}`} label={t("seoSet.indexing.canonicalTo")} value={c.canonical} onChange={(x) => set({ ...v, canonicalOverrides: v.canonicalOverrides.map((y, j) => (j === i ? { ...y, canonical: x } : y)) })} />
            <Button size="sm" variant="outline" onClick={() => set({ ...v, canonicalOverrides: v.canonicalOverrides.filter((_, j) => j !== i) })}>{t("seoSet.remove")}</Button>
          </div>))}
        <Button size="sm" variant="outline" onClick={() => set({ ...v, canonicalOverrides: [...v.canonicalOverrides, { path: "", canonical: "" }] })}>{t("seoSet.add")}</Button>
      </div>
      <fieldset className="space-y-1"><legend className="font-medium">{t("seoSet.indexing.structuredData")}</legend>
        {SD_TYPES[surface].map((s) => <label key={s} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.structuredData[s] !== false} onChange={(e) => { const n = { ...v.structuredData }; if (e.target.checked) delete n[s]; else n[s] = false; set({ ...v, structuredData: n }); }} />{s}</label>)}
      </fieldset>
    </div>
  );
}

function RedirectsEditor({ v, set }: { v: Settings["redirects"]; set: (v: unknown) => void }) {
  const { t } = useTranslation();
  const upd = (i: number, p: Partial<Settings["redirects"]["rules"][number]>) => set({ rules: v.rules.map((r, j) => (j === i ? ({ ...r, ...p } as typeof r) : r)) });
  return (
    <div className="space-y-2">
      {v.rules.map((r, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2" data-testid="seo-redirect-row">
          <Field id={`rd-f-${i}`} label={t("seoSet.redirects.from")} value={r.from} onChange={(x) => upd(i, { from: x })} />
          <div className="space-y-1"><Label htmlFor={`rd-s-${i}`}>{t("seoSet.redirects.status")}</Label>
            <select id={`rd-s-${i}`} className={selectCls} value={r.status} onChange={(e) => { const s = Number(e.target.value) as 301 | 410; upd(i, s === 410 ? { status: 410, to: undefined } : { status: 301, to: r.to ?? "" }); }}>
              <option value={301}>301 {t("seoSet.redirects.moved")}</option><option value={410}>410 {t("seoSet.redirects.gone")}</option>
            </select></div>
          {r.status === 301 ? <Field id={`rd-t-${i}`} label={t("seoSet.redirects.to")} value={r.to ?? ""} onChange={(x) => upd(i, { to: x })} /> : null}
          <Button size="sm" variant="outline" onClick={() => set({ rules: v.rules.filter((_, j) => j !== i) })}>{t("seoSet.remove")}</Button>
        </div>
      ))}
      <Button size="sm" variant="outline" onClick={() => set({ rules: [...v.rules, { from: "", to: "", status: 301 }] })}>{t("seoSet.add")}</Button>
    </div>
  );
}
