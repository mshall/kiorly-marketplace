import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField, PageHeader, StatusChip, type Tone } from "@/components/kit";
import { CardSkeleton, ErrorState } from "@/components/states";
import { num } from "@/components/dash/Dash";
import { useOrgOverview, useResolveOrganization, type OrgOverview, type ParticipationState } from "@/api/organizationOverview";

const BASE = "/identity-governance/organizations";
const PARTICIPATION_TONE: Record<ParticipationState, Tone> = { LIVE: "success", IN_ONBOARDING: "info", PAUSED: "warning", REJECTED: "danger", NOT_CONNECTED: "neutral" };
const statusTone = (s: string): Tone => (s === "VERIFIED" || s === "ACTIVE" ? "success" : s === "SUSPENDED" || s === "REVOKED" || s === "CLOSED" ? "danger" : s === "MERGED" ? "neutral" : "warning");

const Id = ({ children }: { children: ReactNode }) => <bdi className="break-all font-mono text-xs">{children}</bdi>;
const Section = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section className="kx-card space-y-3 p-4" aria-labelledby={`org-${id}-h`} data-testid={`org-${id}`}>
    <h2 id={`org-${id}-h`} className="text-base font-semibold">{title}</h2>
    {children}
  </section>
);
const Counts = ({ data, testid }: { data: Record<string, number>; testid: string }) => {
  const { t } = useTranslation();
  const entries = Object.entries(data);
  if (!entries.length) return <p className="text-sm text-muted-foreground">{t("orgOverview.none")}</p>;
  return <ul className="flex flex-wrap gap-2" data-testid={testid}>{entries.map(([k, v]) => <li key={k}><StatusChip tone={statusTone(k)}>{t(`idg.states.${k}`, { defaultValue: k })} · {num(v)}</StatusChip></li>)}</ul>;
};

/** `/identity-governance/organizations[/:id]`: one read-only page per organization. Opened by canonical id or an exact registration identifier; never by name or phone. */
export default function OrganizationOverviewPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  return (
    <div className="space-y-6" data-testid="ops-org-overview">
      <PageHeader title={t("orgOverview.title")} hint={t("orgOverview.hint")} icon={<Building2 />}
        actions={<Link to="/identity-governance" className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium hover:bg-accent">{t("orgOverview.back")}</Link>} />
      <Lookup />
      {id && <Overview id={id} />}
    </div>
  );
}

function Lookup() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const resolve = useResolveOrganization();
  const [id, setId] = useState("");
  const [ident, setIdent] = useState({ market: "EG", authority: "", value: "" });
  const open = (e: FormEvent) => { e.preventDefault(); if (id.trim()) nav(`${BASE}/${encodeURIComponent(id.trim())}`); };
  const find = (e: FormEvent) => { e.preventDefault(); if (ident.authority.trim() && ident.value.trim()) resolve.mutate({ market: ident.market.trim().toUpperCase(), authority: ident.authority.trim(), value: ident.value.trim() }); };
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <form onSubmit={open} className="kx-card flex flex-wrap items-end gap-2 p-4" data-testid="org-lookup-id">
        <FormField label={t("orgOverview.canonicalId")} className="min-w-48 flex-1"><Input dir="ltr" value={id} onChange={(e) => setId(e.target.value)} /></FormField>
        <Button type="submit">{t("orgOverview.openButton")}</Button>
      </form>
      <form onSubmit={find} className="kx-card space-y-2 p-4" data-testid="org-lookup-identifier">
        <div className="flex flex-wrap items-end gap-2">
          <FormField label={t("orgOverview.market")} className="w-20"><Input dir="ltr" value={ident.market} maxLength={2} onChange={(e) => setIdent({ ...ident, market: e.target.value })} /></FormField>
          <FormField label={t("orgOverview.authority")} className="min-w-32 flex-1"><Input dir="ltr" value={ident.authority} onChange={(e) => setIdent({ ...ident, authority: e.target.value })} /></FormField>
          <FormField label={t("orgOverview.registrationNumber")} className="min-w-32 flex-1"><Input dir="ltr" value={ident.value} onChange={(e) => setIdent({ ...ident, value: e.target.value })} /></FormField>
          <Button type="submit" variant="outline" disabled={resolve.isPending}>{t("orgOverview.resolve")}</Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("orgOverview.exactOnly")}</p>
        {resolve.isError && <ErrorState error={resolve.error} />}
        {resolve.data && (resolve.data.matches.length
          ? <ul className="space-y-1" data-testid="org-matches">{resolve.data.matches.map((m) => <li key={m.id}><Link className="text-primary underline-offset-2 hover:underline" to={`${BASE}/${encodeURIComponent(m.id)}`}><Id>{m.id}</Id></Link> <StatusChip tone={statusTone(m.status)}>{t(`idg.states.${m.status}`, { defaultValue: m.status })}</StatusChip></li>)}</ul>
          : <p className="text-sm text-muted-foreground" data-testid="org-no-match">{t("orgOverview.noMatch")}</p>)}
      </form>
    </div>
  );
}

function Overview({ id }: { id: string }) {
  const q = useOrgOverview(id);
  if (q.isLoading) return <CardSkeleton rows={5} />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <OverviewBody o={q.data} />;
}

function OverviewBody({ o }: { o: OrgOverview }) {
  const { t, i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const v = o.verification;
  return (
    <div className="space-y-4">
      <Section id="identity" title={t("orgOverview.sections.identity")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-lg font-semibold"><bdi>{ar ? o.identity.legalNameAr : o.identity.legalName}</bdi> <span className="text-sm text-muted-foreground"><bdi>{ar ? o.identity.legalName : o.identity.legalNameAr}</bdi></span></p>
          <StatusChip tone={statusTone(o.identity.status)} data-testid="org-status">{t(`idg.states.${o.identity.status}`, { defaultValue: o.identity.status })}</StatusChip>
        </div>
        {o.identity.survivorId && o.identity.survivorId !== o.identity.id && (
          <p className="text-sm" role="status" data-testid="org-merged">{t("orgOverview.merged")} <Link className="text-primary underline-offset-2 hover:underline" to={`${BASE}/${encodeURIComponent(o.identity.survivorId)}`}><Id>{o.identity.survivorId}</Id></Link></p>
        )}
        <dl className="grid gap-2 text-sm md:grid-cols-3">
          <div><dt className="text-muted-foreground">{t("orgOverview.canonicalId")}</dt><dd><Id>{o.identity.id}</Id></dd></div>
          <div><dt className="text-muted-foreground">{t("orgOverview.registration")}</dt><dd><bdi dir="ltr">{o.identity.market} · {o.identity.registrationAuthority} · {o.identity.registrationNumber}</bdi></dd></div>
          <div><dt className="text-muted-foreground">{t("orgOverview.classifications")}</dt><dd>{o.identity.classifications.map((c) => t(`idg.classifications.${c}`, { defaultValue: c })).join(" · ") || "-"}</dd></div>
        </dl>
        {!!o.identity.registrations.length && <ul className="flex flex-wrap gap-2 text-xs">{o.identity.registrations.map((r) => <li key={r.id}><StatusChip tone={statusTone(r.status)}><bdi dir="ltr">{r.authority} · {r.scheme}</bdi></StatusChip></li>)}</ul>}
      </Section>

      <Section id="verification" title={t("orgOverview.sections.verification")}>
        <p className="text-sm" data-testid="org-maker-checker">{v.record.verified ? t(v.record.makerChecker ? "orgOverview.verifiedMakerChecker" : "orgOverview.verifiedSamePerson") : t("orgOverview.notVerified")}</p>
        <div className="grid gap-3 md:grid-cols-2">
          <div><h3 className="mb-1 text-sm font-medium">{t("orgOverview.facilitiesByStatus")}</h3><Counts data={v.facilitiesByStatus} testid="org-facility-status" /></div>
          <div><h3 className="mb-1 text-sm font-medium">{t("orgOverview.credentialsByStatus")}</h3><Counts data={v.credentialsByStatus} testid="org-credential-status" /></div>
        </div>
        <p className="text-sm">
          {t("orgOverview.openDisputes", { n: num(v.openDisputes) })} · {t("orgOverview.openDuplicates", { n: num(v.openDuplicateCandidates) })}
          {(v.openDisputes > 0 || v.openDuplicateCandidates > 0) && <> · <Link className="text-primary underline-offset-2 hover:underline" to="/identity-governance">{t("orgOverview.workInGovernance")}</Link></>}
        </p>
        {!!v.control.length && <ul className="space-y-1 text-sm" data-testid="org-control">{v.control.map((c) => <li key={c.id}>{t(`orgOverview.control.${c.type}`, { defaultValue: c.type })} · <Id>{c.sourceKind}:{c.sourceId}</Id> <StatusChip tone={statusTone(c.status)}>{t(`idg.states.${c.status}`, { defaultValue: c.status })}</StatusChip></li>)}</ul>}
      </Section>

      <Section id="structure" title={t("orgOverview.sections.structure")}>
        <p className="text-sm text-muted-foreground">{t("orgOverview.structureSummary", { branches: num(o.structure.branches.length), facilities: num(o.structure.facilities.length), units: num(o.structure.activeUnits) })}</p>
        <div className="grid gap-3 md:grid-cols-2">
          <ul className="space-y-1 text-sm" data-testid="org-branches">{o.structure.branches.map((b) => <li key={b.id} className="flex flex-wrap items-center gap-2"><bdi>{ar ? b.nameAr : b.nameEn}</bdi><StatusChip tone={statusTone(b.status)}>{t(`idg.states.${b.status}`, { defaultValue: b.status })}</StatusChip></li>)}</ul>
          <ul className="space-y-1 text-sm" data-testid="org-facilities">{o.structure.facilities.map((f) => <li key={f.id} className="flex flex-wrap items-center gap-2"><bdi>{ar ? f.nameAr : f.nameEn}</bdi><span className="text-muted-foreground">{f.kind}</span><StatusChip tone={statusTone(f.status)}>{t(`idg.states.${f.status}`, { defaultValue: f.status })}</StatusChip></li>)}</ul>
        </div>
      </Section>

      <Section id="participation" title={t("orgOverview.sections.participation")}>
        <p className="text-xs text-muted-foreground">{t("orgOverview.participationHint")}</p>
        {!o.participation.length ? <p className="text-sm text-muted-foreground" data-testid="org-participation-empty">{t("orgOverview.noParticipation")}</p> : (
          <ul className="space-y-2" data-testid="org-participation-list">
            {o.participation.map((p) => (
              <li key={p.mappingId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm" data-testid={`org-participation-${p.product}`}>
                <span>{t(`orgOverview.products.${p.product}`, { defaultValue: p.product })} · <Id>{p.localId}</Id></span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusChip tone={PARTICIPATION_TONE[p.state]}>{t(`orgOverview.participationStates.${p.state}`)}</StatusChip>
                  {p.listingsByStatus && <span className="text-muted-foreground">{t("orgOverview.listings", { live: num(p.listingsByStatus.LIVE ?? 0), total: num(Object.values(p.listingsByStatus).reduce((a, b) => a + b, 0)) })}</span>}
                  {p.partnerConnectionId && <Link className="text-primary underline-offset-2 hover:underline" to={`/partner-onboarding/${encodeURIComponent(p.partnerConnectionId)}`}>{t("orgOverview.openOnboarding")}</Link>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="mappings" title={t("orgOverview.sections.mappings")}>
        {!o.mappings.length ? <p className="text-sm text-muted-foreground">{t("orgOverview.none")}</p> : (
          <ul className="grid gap-2 text-sm md:grid-cols-2">{o.mappings.map((m) => <li key={m.id} className="flex flex-wrap items-center gap-2"><span>{t(`orgOverview.products.${m.product}`, { defaultValue: m.product })}</span><Id>{m.localId}</Id><StatusChip tone={statusTone(m.status)}>{t(`idg.states.${m.status}`, { defaultValue: m.status })}</StatusChip></li>)}</ul>
        )}
      </Section>

      <Section id="subscription" title={t("orgOverview.sections.subscription")}>
        <p className="text-sm" data-testid="org-subscription-state">{t("orgOverview.subscriptionOwned")}</p>
        {!!o.subscription.tenants.length && <ul className="space-y-1 text-sm">{o.subscription.tenants.map((x) => <li key={`${x.product}:${x.localId}`}>{t(`orgOverview.products.${x.product}`, { defaultValue: x.product })} · <Id>{x.localId}</Id></li>)}</ul>}
      </Section>
    </div>
  );
}
