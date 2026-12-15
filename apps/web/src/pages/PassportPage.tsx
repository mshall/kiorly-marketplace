import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IdCard, ShieldOff } from "lucide-react";
import { ApiError } from "@/api/errors";
import { useFamily } from "@/api/hooks";
import { useDecidePassport, useIssuePassport, usePassportPending, usePassportShares, useRevokeAllPassport, useRevokePassportShare, type PassportApproval, type PassportPurpose, type PassportToken } from "@/api/passport";
import { CardSkeleton, UnavailableState } from "@/components/states";
import { PageHeader, SegmentedControl, StatusChip } from "@/components/kit";
import { QrImage } from "@/components/QrImage";
import { Button } from "@/components/ui/button";

const REFRESH_BEFORE_S = 15;

/** `/passport`: the Kiorly Digital Health Passport. A dynamic QR (120 s, single use, no personal details inside), pending provider requests, and who may see what. */
export default function PassportPage() {
  const { t, i18n } = useTranslation(); const lang = i18n.language;
  const family = useFamily(); const issue = useIssuePassport(); const shares = usePassportShares(); const pending = usePassportPending();
  const revokeShare = useRevokePassportShare(); const revokeAll = useRevokeAllPassport(); const decide = useDecidePassport();
  const [who, setWho] = useState<string>("me"); const [purpose, setPurpose] = useState<PassportPurpose>("IDENTITY_SHARE");
  const [issued, setTok] = useState<PassportToken | null>(null); const [left, setLeft] = useState(0); const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = useRef(false);
  const dependantId = who === "me" ? undefined : who;
  const nameOf = useCallback((id: string | null) => (id ? family.data?.find((f) => f.id === id)?.name ?? "" : ""), [family.data]);

  // the code was scanned when the history shows a REDEEMED or APPROVAL_REQUESTED event for its jti: derived, so nothing is stored twice
  const scanned = !!issued && !!shares.data?.events.some((e) => e.jti === issued.jti && (e.kind === "REDEEMED" || e.kind === "APPROVAL_REQUESTED"));
  const tok = scanned ? null : issued;

  const make = useCallback((over?: { purpose?: PassportPurpose; dependantId?: string }) => {
    if (busy.current) return; busy.current = true; setNotice(null);
    issue.mutate({ purpose: over?.purpose ?? purpose, dependantId: over && "dependantId" in over ? over.dependantId : dependantId }, { onSuccess: (r) => { setTok(r); setLeft(Math.max(0, Math.round((Date.parse(r.expiresAt) - Date.now()) / 1000))); }, onSettled: () => { busy.current = false; } });
  }, [issue, purpose, dependantId]);

  // the countdown; the code is replaced shortly BEFORE it expires so the screen never shows a dead code while the page is open
  useEffect(() => {
    if (!running || !tok) return;
    const id = window.setInterval(() => {
      const s = Math.max(0, Math.round((Date.parse(tok.expiresAt) - Date.now()) / 1000));
      setLeft(s);
      if (s <= REFRESH_BEFORE_S && document.visibilityState !== "hidden") make();
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, tok, make]);

  // another subject or purpose means another code
  const pickWho = (v: string) => { setWho(v); setTok(null); if (running) make({ dependantId: v === "me" ? undefined : v }); };
  const pickPurpose = (v: PassportPurpose) => { setPurpose(v); setTok(null); if (running) make({ purpose: v }); };

  const options = useMemo(() => [{ value: "me", label: t("passport.me"), testId: "pp-who-me" }, ...(family.data ?? []).filter((f) => !f.guardianAccessExpired).map((f) => ({ value: f.id, label: f.name, testId: `pp-who-${f.id}` }))], [family.data, t]);

  const off = [shares.error, pending.error, issue.error].find((e) => e instanceof ApiError && e.isFeatureDisabled) as ApiError | undefined;
  if (off) return <div className="container max-w-3xl py-8"><PageHeader title={t("passport.title")} icon={<IdCard />} /><UnavailableState featureKey={off.featureKey} awaiting={off.isAwaitingApproval} /></div>;

  const date = (iso: string) => new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const provider = (p: { providerName: string | null; providerProduct: string | null }) => p.providerName ?? (p.providerProduct ? t(`passport.product.${p.providerProduct}`) : t("passport.unknownProvider"));

  return (
    <div className="container max-w-3xl space-y-6 py-8" data-testid="passport-page">
      <meta name="robots" content="noindex" />
      <PageHeader title={t("passport.title")} hint={t("passport.hint")} icon={<IdCard />} />

      <section className="kx-card space-y-4 p-4" aria-label={t("passport.show")}>
        {options.length > 1 && <SegmentedControl label={t("passport.forWho")} value={who} onChange={pickWho} options={options} />}
        <SegmentedControl label={t("passport.purposeLabel")} value={purpose} onChange={pickPurpose} options={(["IDENTITY_SHARE", "CHECK_IN"] as const).map((p) => ({ value: p, label: t(`passport.purpose.${p}`), testId: `pp-purpose-${p}` }))} />
        <p className="text-sm text-muted-foreground">{t(`passport.purposeHint.${purpose}`)}</p>
        <div className="flex flex-col items-center gap-3" aria-live="polite">
          {tok ? (
            <>
              <QrImage value={tok.token} size={232} alt={t("passport.qrAlt")} testId="pp-qr" />
              <p className="text-sm font-medium" data-testid="pp-countdown" role="timer">{left > 0 ? t("passport.expiresIn", { seconds: left }) : t("passport.expired")}</p>
              <p className="text-center text-xs text-muted-foreground">{t("passport.hiddenNote")}</p>
              <Button variant="outline" onClick={() => make()} disabled={issue.isPending} data-testid="pp-refresh">{t("passport.refreshNow")}</Button>
            </>
          ) : (
            <>
              {scanned && <p role="status" className="text-sm" data-testid="pp-scanned">{t("passport.scanned")}</p>}
              <Button onClick={() => { setRunning(true); make(); }} disabled={issue.isPending} data-testid="pp-show">{t("passport.show")}</Button>
              {issue.error && !(issue.error instanceof ApiError && issue.error.isFeatureDisabled) && <p role="alert" className="text-sm text-danger">{t("passport.error")}</p>}
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">{t("passport.revokeAllNote")}</p>
          <Button variant="outline" size="sm" data-testid="pp-revoke-all" disabled={revokeAll.isPending} onClick={() => { if (window.confirm(t("passport.revokeAllConfirm"))) revokeAll.mutate(undefined, { onSuccess: () => { setTok(null); setNotice(t("passport.revokeAllDone")); } }); }}><ShieldOff className="h-4 w-4" aria-hidden="true" />{t("passport.revokeAll")}</Button>
        </div>
        {notice && <p role="status" className="text-sm" data-testid="pp-notice">{notice}</p>}
      </section>

      <section className="space-y-3" aria-labelledby="pp-pending-h" data-testid="pp-pending">
        <h2 id="pp-pending-h" className="text-lg font-semibold">{t("passport.pendingTitle")}</h2>
        {pending.isLoading ? <CardSkeleton rows={1} /> : !pending.data?.length ? <p className="text-sm text-muted-foreground">{t("passport.pendingNone")}</p> : pending.data.map((a: PassportApproval) => (
          <div key={a.id} className="kx-card space-y-3 p-4" data-testid="pp-approval">
            <p className="text-sm"><bdi className="font-semibold">{provider(a)}</bdi> <StatusChip>{t(`passport.product.${a.providerProduct}`)}</StatusChip></p>
            {a.dependantId && <p className="text-xs text-muted-foreground">{t("passport.forDependant", { name: nameOf(a.dependantId) })}</p>}
            <p className="text-sm">{t("passport.pendingAsk", { name: provider(a) })}</p>
            <ul className="list-disc ps-5 text-sm">{a.requestedFields.map((f) => <li key={f} data-field={f}>{t(`passport.field.${f}`)}</li>)}</ul>
            <div className="flex gap-2">
              <Button onClick={() => decide.mutate({ id: a.id, decision: "approve" })} disabled={decide.isPending} data-testid="pp-approve">{t("passport.approve")}</Button>
              <Button variant="outline" onClick={() => decide.mutate({ id: a.id, decision: "deny" })} disabled={decide.isPending} data-testid="pp-deny">{t("passport.deny")}</Button>
            </div>
          </div>))}
      </section>

      <section className="space-y-3" aria-labelledby="pp-shares-h" data-testid="pp-shares">
        <h2 id="pp-shares-h" className="text-lg font-semibold">{t("passport.sharesTitle")}</h2>
        {shares.isLoading ? <CardSkeleton rows={2} /> : !shares.data?.grants.length ? <p className="text-sm text-muted-foreground">{t("passport.sharesNone")}</p> : shares.data.grants.map((g) => (
          <div key={g.id} className="kx-card flex flex-wrap items-start justify-between gap-3 p-4" data-testid="pp-grant" data-active={g.active}>
            <div className="min-w-0 space-y-1">
              <p className="text-sm"><bdi className="font-semibold">{provider(g)}</bdi> <StatusChip tone={g.active ? "success" : "neutral"}>{g.active ? t("passport.active") : g.revokedAt ? t("passport.revoked") : t("passport.expiredShare")}</StatusChip></p>
              <p className="text-xs text-muted-foreground">{g.fields.map((f) => t(`passport.field.${f}`)).join(" · ")}</p>
              <p className="text-xs text-muted-foreground">{t("passport.since", { date: date(g.grantedAt) })}{g.dependantId ? ` · ${t("passport.forDependant", { name: nameOf(g.dependantId) })}` : ""}</p>
            </div>
            {g.active && <Button variant="outline" size="sm" onClick={() => revokeShare.mutate(g.id)} disabled={revokeShare.isPending} data-testid="pp-revoke">{t("passport.revoke")}</Button>}
          </div>))}
      </section>

      <section className="space-y-3" aria-labelledby="pp-history-h" data-testid="pp-history">
        <h2 id="pp-history-h" className="text-lg font-semibold">{t("passport.historyTitle")}</h2>
        {!shares.data?.events.length ? <p className="text-sm text-muted-foreground">{t("passport.historyNone")}</p> : (
          <ul className="divide-y rounded-xl border bg-card">
            {shares.data.events.slice(0, 30).map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm" data-kind={e.kind}>
                <span>{t(`passport.event.${e.kind}`, { defaultValue: e.kind })}{e.providerProduct ? <> · <bdi>{provider(e)}</bdi></> : null}</span>
                <time className="text-xs text-muted-foreground" dateTime={e.createdAt}>{date(e.createdAt)}</time>
              </li>))}
          </ul>)}
      </section>
    </div>
  );
}
