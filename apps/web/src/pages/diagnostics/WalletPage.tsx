import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { toast } from "sonner";
import { FlaskConical, ShieldAlert, Upload } from "lucide-react";
import { ApiError } from "@/api/errors";
import { useCaregivers, useCreateShare, useGrantCaregiver, useRevokeCaregiver, useRevokeShare, useShares, useSharedWithMe, useUploadExternal, useWalletReports, useWalletTrends, type Profile, type Trend } from "@/api/diagnostics";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CardSkeleton, EmptyState, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, SegmentedControl, StatusChip } from "@/components/kit";
import { useFeature } from "@/hooks/useFeature";
import { formatDate, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

type Tab = "reports" | "trends" | "family" | "shares";

function TrendBlock({ x, lang, t }: { x: Trend; lang: string; t: TFunction }) {
  return (
    <section className="kx-card space-y-3 p-5" data-testid="trend" aria-label={x.analyteName}>
      <h3 className="text-lg"><bdi>{x.analyteName}</bdi></h3>
      {x.series.map((s, i) => (
        <div key={i} data-testid="trend-series">
          <p className="text-xs text-muted-foreground">{s.method ? <bdi>{s.method}</bdi> : null} · <span dir="ltr">{s.unit}</span></p>
          <ol className="mt-1 space-y-1 text-sm">{s.points.map((p) => <li key={p.recordId} className="flex justify-between gap-3"><span>{p.at ? formatDate(p.at, lang) : ""} · <bdi>{p.performingLab}</bdi></span><span className="tabular-nums" dir="ltr">{formatNumber(p.value, lang, 4)} {p.unit}{p.originalUnit && p.originalUnit !== p.unit ? <span className="text-xs text-muted-foreground"> ({p.originalValue} {p.originalUnit})</span> : null}</span></li>)}</ol>
        </div>
      ))}
      {x.separate.length > 0 && (
        <div data-testid="trend-separate"><p className="text-sm font-medium">{t("dx.wallet.separateTitle")}</p>
          <ul className="mt-1 space-y-1 text-sm">{x.separate.map((s, i) => <li key={i} className="rounded-lg bg-muted/60 p-2"><span className="tabular-nums" dir="ltr">{String(s.originalValue)} {s.originalUnit ?? ""}</span>{s.method ? <> · <bdi>{s.method}</bdi></> : null} · <bdi>{s.performingLab}</bdi><br /><span className="text-xs text-muted-foreground">{t(`dx.wallet.sep.${s.reason}`)}</span></li>)}</ul></div>
      )}
    </section>
  );
}

const toB64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = () => rej(r.error); r.readAsDataURL(f); });

/** `/wallet`: Diagnostic Wallet (ADR-100). Reports, trends (only comparable results are joined), family and caregivers, secure shares. */
export default function WalletPage() {
  const { t, i18n } = useTranslation(); const lang = i18n.language;
  const feat = useFeature("kiorly.diagnostic_wallet");
  const [tab, setTab] = useState<Tab>("reports");
  const [profile, setProfile] = useState<Profile>({});
  const reports = useWalletReports(profile); const trends = useWalletTrends(profile);
  const cg = useCaregivers(); const withMe = useSharedWithMe(); const shares = useShares();
  const upload = useUploadExternal(); const create = useCreateShare(); const revokeShare = useRevokeShare(); const grant = useGrantCaregiver(); const revokeCg = useRevokeCaregiver();
  const [picked, setPicked] = useState<string[]>([]); const [hours, setHours] = useState(24); const [label, setLabel] = useState(""); const [link, setLink] = useState<string | null>(null);
  const [cgSub, setCgSub] = useState(""); const [cgDays, setCgDays] = useState(30);
  const off = (reports.error instanceof ApiError && reports.error.isFeatureDisabled) || !feat.enabled;
  const readOnly = reports.data?.access === "CAREGIVER";
  const onFile = async (f: File | undefined) => { if (!f) return; try { await upload.mutateAsync({ fileName: f.name, mimeType: f.type, contentBase64: await toB64(f) }); } catch { toast.error(t("dx.wallet.errors.generic")); } };
  const mkShare = () => create.mutate({ recordIds: picked, hours, label: label || undefined, dependantId: profile.dependantId }, { onSuccess: (s) => { setLink(s.url); setPicked([]); }, onError: (e) => toast.error(e instanceof ApiError && e.code === "RECORD_WITHDRAWN" ? t("dx.wallet.errors.RECORD_WITHDRAWN") : t("dx.wallet.errors.generic")) });
  const items = reports.data?.items ?? [];
  return (
    <div className="container max-w-4xl space-y-6 py-8" data-testid="wallet-page">
      <meta name="robots" content="noindex" />
      <PageHeader title={t("dx.wallet.title")} hint={t("dx.wallet.hint")} icon={<FlaskConical />} />
      {off ? <UnavailableState featureKey="kiorly.diagnostic_wallet" awaiting={feat.awaiting} /> : (
        <>
          {(withMe.data ?? []).length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm"><Label>{t("dx.wallet.profile")}</Label>
              <Button size="sm" variant={!profile.ownerSub ? "default" : "outline"} onClick={() => setProfile({})}>{t("dx.wallet.me")}</Button>
              {withMe.data!.map((g) => <Button key={g.id} size="sm" variant={profile.ownerSub === g.ownerSub ? "default" : "outline"} onClick={() => setProfile({ ownerSub: g.ownerSub })}>{g.ownerSub}</Button>)}
            </div>)}
          {readOnly && <p role="note" className="rounded-xl border bg-card p-3 text-sm" data-testid="caregiver-banner">{t("dx.wallet.viewing")}</p>}
          <SegmentedControl label={t("dx.wallet.title")} value={tab} onChange={setTab} options={(["reports", "trends", "family", "shares"] as Tab[]).map((k) => ({ value: k, label: t(`dx.wallet.tab.${k}`), testId: `tab-${k}` }))} />
          {tab === "reports" && (
            reports.isLoading ? <CardSkeleton rows={2} /> : reports.error ? <ErrorState error={reports.error} onRetry={() => void reports.refetch()} /> : (
              <div className="space-y-4">
                {items.length === 0 ? <EmptyState title={t("dx.wallet.none")} hint={t("dx.wallet.noneHint")} icon={<FlaskConical />} /> : (
                  <ul className="space-y-3">{items.map((r) => (
                    <li key={r.id} className="kx-card flex flex-wrap items-center gap-3 p-4" data-testid="wallet-item" data-verify={r.verifyStatus}>
                      {!readOnly && !r.withdrawn && <Checkbox aria-label={t("dx.wallet.share")} checked={picked.includes(r.id)} onCheckedChange={(v) => setPicked((c) => v === true ? [...c, r.id] : c.filter((x) => x !== r.id))} />}
                      <div className="min-w-0 flex-1">
                        <p className="font-medium"><bdi>{r.title ?? t("dx.wallet.title")}</bdi></p>
                        <p className="text-xs text-muted-foreground">{r.performingLab ? t("dx.wallet.provenance", { lab: r.performingLab.name }) : ""} {r.itemCount != null ? `· ${t("dx.wallet.items", { count: r.itemCount })}` : ""} {r.collectedAt ?? r.signedAt ? `· ${formatDate((r.collectedAt ?? r.signedAt)!, lang)}` : ""}</p>
                      </div>
                      <StatusChip tone={r.withdrawn ? "danger" : r.verifyStatus === "VERIFIED" ? "success" : "warning"}>{r.withdrawn ? t("dx.wallet.withdrawn") : r.verifyStatus === "VERIFIED" ? t("dx.wallet.verified") : t("dx.wallet.unverified")}</StatusChip>
                      {r.kind === "LAB_STRUCTURED" && <Link to={`/wallet/${r.id}${profile.ownerSub ? `?ownerSub=${profile.ownerSub}` : profile.dependantId ? `?dependantId=${profile.dependantId}` : ""}`} className="min-h-11 content-center text-sm text-primary" data-testid="wallet-open">{t("dx.wallet.open")}</Link>}
                      {r.withdrawn && <ShieldAlert className="h-4 w-4 text-danger" aria-hidden="true" />}
                    </li>))}</ul>)}
                {!readOnly && <label className="kx-card flex min-h-11 cursor-pointer items-center gap-3 p-4 text-sm"><Upload className="h-5 w-5 text-primary" aria-hidden="true" /><span><span className="font-medium">{t("dx.wallet.upload")}</span><br /><span className="text-xs text-muted-foreground">{t("dx.wallet.uploadHint")}</span></span><input type="file" accept="application/pdf,image/jpeg,image/png" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} data-testid="wallet-upload" /></label>}
              </div>))}
          {tab === "trends" && (
            trends.isLoading ? <CardSkeleton rows={2} /> : trends.error ? <ErrorState error={trends.error} onRetry={() => void trends.refetch()} /> : (
              <div className="space-y-4"><p className="text-sm text-muted-foreground" data-testid="trend-rule">{t("dx.wallet.trendsHint")}</p>
                {(trends.data?.items ?? []).length === 0 ? <EmptyState title={t("dx.wallet.trendNone")} icon={<FlaskConical />} /> : trends.data!.items.map((x) => <TrendBlock key={x.analyteKey} x={x} lang={lang} t={t} />)}</div>))}
          {tab === "family" && (
            <section className="kx-card space-y-4 p-5" aria-labelledby="fam-h" data-testid="family-panel">
              <h2 id="fam-h" className="text-lg">{t("dx.wallet.familyTitle")}</h2><p className="text-sm text-muted-foreground">{t("dx.wallet.familyHint")}</p>
              {!readOnly && (<div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1"><Label htmlFor="cg-sub">{t("dx.wallet.caregiverId")}</Label><Input id="cg-sub" dir="ltr" value={cgSub} onChange={(e) => setCgSub(e.target.value)} data-testid="cg-sub" /></div>
                <div className="space-y-1"><Label htmlFor="cg-days">{t("dx.wallet.days")}</Label><Input id="cg-days" type="number" min={1} max={365} className="w-24" value={cgDays} onChange={(e) => setCgDays(Number(e.target.value) || 30)} /></div>
                <Button className="min-h-11" disabled={!cgSub.trim() || grant.isPending} onClick={() => grant.mutate({ caregiverSub: cgSub.trim(), days: cgDays }, { onSuccess: () => setCgSub(""), onError: () => toast.error(t("dx.wallet.errors.generic")) })} data-testid="cg-grant">{t("dx.wallet.grant")}</Button></div>)}
              <ul className="space-y-2">{(cg.data ?? []).filter((g) => g.status === "ACTIVE").map((g) => <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 p-3 text-sm" data-testid="cg-row"><span dir="ltr">{g.caregiverSub}</span><span>{t("dx.wallet.caregiverActive", { date: formatDate(g.expiresAt, lang) })}</span><Button size="sm" variant="outline" onClick={() => revokeCg.mutate(g.id)}>{t("dx.wallet.revoke")}</Button></li>)}</ul>
            </section>)}
          {tab === "shares" && (
            <section className="kx-card space-y-4 p-5" aria-labelledby="sh-h" data-testid="shares-panel">
              <h2 id="sh-h" className="text-lg">{t("dx.wallet.sharesTitle")}</h2><p className="text-sm text-muted-foreground">{t("dx.wallet.sharesHint")}</p>
              {!readOnly && (<div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1"><Label htmlFor="sh-label">{t("dx.wallet.label")}</Label><Input id="sh-label" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} /></div>
                <div className="space-y-1"><Label htmlFor="sh-hours">{t("dx.wallet.hours")}</Label><Input id="sh-hours" type="number" min={1} max={168} className="w-24" value={hours} onChange={(e) => setHours(Number(e.target.value) || 24)} /></div>
                <Button className="min-h-11" disabled={!picked.length || create.isPending} onClick={mkShare} data-testid="share-create">{t("dx.wallet.create")} ({picked.length})</Button></div>)}
              {!picked.length && !readOnly && <p className="text-xs text-muted-foreground">{t("dx.wallet.tab.reports")}</p>}
              {link && <div className="space-y-2" data-testid="share-link-box"><p className="text-sm">{t("dx.wallet.created")}</p><p className="select-all break-all rounded-lg bg-muted p-3 font-mono text-xs" dir="ltr" data-testid="share-link">{link}</p><Button size="sm" variant="outline" onClick={() => void navigator.clipboard?.writeText(link).then(() => toast.success(t("dx.wallet.copy")))}>{t("dx.wallet.copy")}</Button></div>}
              <ul className="space-y-2">{(shares.data ?? []).map((s) => <li key={s.id} className={cn("flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 p-3 text-sm", s.status !== "ACTIVE" && "opacity-70")} data-testid="share-row" data-status={s.status}><span><bdi>{s.label ?? s.id}</bdi> · {t("dx.wallet.items", { count: s.recordCount })}</span><span>{t(`dx.wallet.shareStatus.${s.status}`, { date: formatDate(s.expiresAt, lang) })} · {t("dx.wallet.opened", { count: s.accessCount })}</span>{s.status === "ACTIVE" && <Button size="sm" variant="outline" onClick={() => revokeShare.mutate(s.id)} data-testid="share-end">{t("dx.wallet.end")}</Button>}</li>)}</ul>
            </section>)}
        </>
      )}
    </div>
  );
}
