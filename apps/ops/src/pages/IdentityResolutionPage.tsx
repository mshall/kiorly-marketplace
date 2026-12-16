import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Fingerprint } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CardSkeleton, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatCard } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { useAuth } from "@/auth/AuthProvider";
import { useIdentityAction, useIdentityQueue, useMigrationDryRun } from "@/api/identity";

function Section({ id, title, empty, children }: { id: string; title: string; empty: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby={`idr-${id}`} className="space-y-3" data-testid={`idr-${id}`}>
      <h2 id={`idr-${id}`} className="text-base font-semibold">{title}</h2>
      {empty ? <p className="text-sm text-muted-foreground">{t("idr.none")}</p> : <ul className="grid gap-3 md:grid-cols-2">{children}</ul>}
    </section>
  );
}
function Row({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <li className="kx-card flex flex-wrap items-center justify-between gap-2 p-4">
      <span><bdi className="font-mono text-xs break-all">{label}</bdi>{note && <span className="block text-xs text-muted-foreground">{note}</span>}</span>
      <span className="flex gap-2">{children}</span>
    </li>
  );
}

/** `/identity`: V4.3 item 17. The API decides who may approve and enforces maker-checker and step-up. */
export default function IdentityResolutionPage() {
  const { t } = useTranslation();
  const q = useIdentityQueue(); const act = useIdentityAction(); const dry = useMigrationDryRun(); const { stepUp } = useAuth();
  const [reason, setReason] = useState("");
  const run = (path: string, why?: string) => act.mutate({ path, reason: why }, {
    onSuccess: () => toast.success(t("idr.done")),
    onError: (e) => {
      if (e instanceof ApiError && e.code === "STEP_UP_REQUIRED") { toast.message(t("idr.stepUp")); void stepUp?.("/identity"); return; }
      toast.error(e instanceof ApiError ? e.code : String(e));
    },
  });
  const d = q.data; const busy = act.isPending; const noReason = reason.trim().length < 5;
  const off = q.error instanceof ApiError && q.error.code === "FEATURE_DISABLED";
  return (
    <div className="space-y-6" data-testid="ops-identity">
      <PageHeader title={t("idr.title")} hint={t("idr.hint")} icon={<Fingerprint />} />
      {q.isLoading ? <CardSkeleton rows={4} /> : off ? <UnavailableState featureKey="kiorly.health_passport" /> : !d ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (<>
        <Section id="proposals" title={t("idr.proposals")} empty={!d.proposals.length}>
          {d.proposals.map((p) => <Row key={p.proposalId} label={`${p.kind} · ${p.proposalId}`} note={t("idr.age", { n: p.ageHours })}>
            <Button size="sm" disabled={busy} onClick={() => run(`proposals/${p.proposalId}/approve`)}>{t("idr.approve")}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(`proposals/${p.proposalId}/reject`)}>{t("idr.reject")}</Button>
          </Row>)}
        </Section>
        <Section id="sources" title={t("idr.sources")} empty={!d.pendingSources.length}>
          {d.pendingSources.map((s) => <Row key={s.sourceRef} label={s.sourceRef} note={t("idr.age", { n: s.ageHours })}>
            <Button size="sm" disabled={busy} onClick={() => run(`sources/${encodeURIComponent(s.sourceRef)}/approve`)}>{t("idr.approve")}</Button>
          </Row>)}
        </Section>
        {(d.suspendedMappings.length > 0 || d.suspendedIdentities.length > 0) && <div className="space-y-1"><Label htmlFor="idr-reason">{t("idr.reason")}</Label><Textarea id="idr-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></div>}
        <Section id="mappings" title={t("idr.mappings")} empty={!d.suspendedMappings.length}>
          {d.suspendedMappings.map((m) => <Row key={m.mappingId} label={m.mappingId} note={m.orgRef}>
            <Button size="sm" disabled={busy || noReason} onClick={() => run(`mappings/${m.mappingId}/reinstate`, reason.trim())}>{t("idr.reinstate")}</Button>
          </Row>)}
        </Section>
        <Section id="identities" title={t("idr.identities")} empty={!d.suspendedIdentities.length}>
          {d.suspendedIdentities.map((m) => <Row key={m.kupid} label={m.kupid}>
            <Button size="sm" disabled={busy || noReason} onClick={() => run(`masters/${m.kupid}/reinstate`, reason.trim())}>{t("idr.reinstate")}</Button>
          </Row>)}
        </Section>
        <section aria-labelledby="idr-mig" className="space-y-3">
          <h2 id="idr-mig" className="text-base font-semibold">{t("idr.migration")}</h2>
          <Button variant="outline" disabled={dry.isPending} onClick={() => dry.mutate()}>{t("idr.dryRun")}</Button>
          {dry.data && <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCard label={t("idr.eligible")} value={dry.data.counts.ELIGIBLE} />
            <StatCard label={t("idr.mapped")} value={dry.data.counts.ALREADY_MAPPED} />
            <StatCard label={t("idr.unverified")} value={dry.data.counts.NEEDS_VERIFICATION} />
            <StatCard label={t("idr.conflict")} value={dry.data.counts.CONFLICT} tone={dry.data.counts.CONFLICT ? "warn" : undefined} />
          </div>}
        </section>
      </>)}
    </div>
  );
}
