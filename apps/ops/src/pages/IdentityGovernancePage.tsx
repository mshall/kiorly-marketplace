import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Fingerprint } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CardSkeleton, ErrorState } from "@/components/states";
import { FormField, PageHeader, StatCard, StatusChip } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { useAuth } from "@/auth/AuthProvider";
import { ENTITY_TYPES, SOURCES, useCandidates, useDetail, usePost, useProposal, useQueues, useReport, useRuns, type Detail, type EntityType, type Item, type Queues } from "@/api/identityGovernance";

const ROUTE = "/identity-governance";
const select = "h-11 rounded-lg border bg-background px-3 text-sm";

/** Every change goes through here: a step-up refusal sends the person to confirm, any other refusal shows the API's code. */
function useRun() {
  const { t } = useTranslation(); const post = usePost(); const { stepUp } = useAuth();
  const run = (path: string, body?: unknown, onDone?: (r: unknown) => void) => post.mutate({ path, body }, {
    onSuccess: (r) => { toast.success(t("idg.done")); onDone?.(r); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "STEP_UP_REQUIRED") { toast.message(t("idg.stepUp")); void stepUp?.(ROUTE); return; }
      toast.error(e instanceof ApiError ? t(`idg.errors.${e.code}`, { defaultValue: e.code }) : String(e));
    },
  });
  return { run, busy: post.isPending };
}

const Id = ({ children }: { children: ReactNode }) => <bdi className="break-all font-mono text-xs">{children}</bdi>;
const Block = ({ title, empty, children, id }: { title: string; empty?: boolean; children: ReactNode; id?: string }) => {
  const { t } = useTranslation();
  return (<section className="space-y-2" data-testid={id}><h2 className="text-base font-semibold">{title}</h2>{empty ? <p className="text-sm text-muted-foreground">{t("idg.none")}</p> : children}</section>);
};
const List = ({ children }: { children: ReactNode }) => <ul className="grid gap-2 md:grid-cols-2">{children}</ul>;
const Row = ({ children }: { children: ReactNode }) => <li className="kx-card flex flex-wrap items-center justify-between gap-2 p-3">{children}</li>;

/** Reason and evidence references that every proposal needs. */
function Evidence({ value, onChange }: { value: { reason: string; evidence: string }; onChange: (v: { reason: string; evidence: string }) => void }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <FormField label={t("idg.reason")} required><Input value={value.reason} maxLength={500} onChange={(e) => onChange({ ...value, reason: e.target.value })} /></FormField>
      <FormField label={t("idg.evidence")} hint={t("idg.evidenceHint")} required><Input dir="ltr" value={value.evidence} onChange={(e) => onChange({ ...value, evidence: e.target.value })} /></FormField>
    </div>
  );
}
const evidenced = (v: { reason: string; evidence: string }) => ({ reason: v.reason.trim(), evidenceRefs: v.evidence.split(/[\s,]+/).filter(Boolean) });
const ready = (v: { reason: string; evidence: string }) => v.reason.trim().length >= 3 && v.evidence.trim().length > 0;

function ProposalPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation(); const q = useProposal(id); const { run, busy } = useRun(); const [note, setNote] = useState("");
  const p = q.data;
  if (q.isLoading) return <CardSkeleton rows={3} />;
  if (!p) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const base = p.kind.startsWith("MIGRATION") ? "migration/proposals" : "governance/proposals";
  return (
    <section className="kx-card space-y-3 p-4" data-testid="idg-proposal" aria-label={t("idg.review")}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold">{t(`idg.kinds.${p.kind}`)}</h2><StatusChip tone={p.status === "PENDING" ? "warning" : "neutral"}>{t(`idg.states.${p.status}`)}</StatusChip></div>
      <p className="text-sm">{p.reason}</p>
      <p className="text-xs text-muted-foreground">{t("idg.proposedBy")} <Id>{p.proposedBy}</Id></p>
      <ul className="text-xs">{p.evidenceRefs.map((r) => <li key={r}><Id>{r}</Id></li>)}</ul>
      <pre dir="ltr" className="max-h-60 overflow-auto rounded-lg bg-muted p-3 text-start text-xs">{JSON.stringify(p.payload, null, 2)}</pre>
      <p className="text-xs text-muted-foreground">{t("idg.hash")} <Id>{p.contentHash.slice(0, 16)}</Id></p>
      {p.status === "PENDING" && <>
        <FormField label={t("idg.rejectNote")}><Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></FormField>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => run(`${base}/${p.id}/approve`, { contentHash: p.contentHash }, onClose)}>{t("idg.approve")}</Button>
          <Button variant="outline" disabled={busy || note.trim().length < 3} onClick={() => run(`governance/proposals/${p.id}/reject`, { note: note.trim() }, onClose)}>{t("idg.reject")}</Button>
        </div>
      </>}
      <Button variant="ghost" onClick={onClose}>{t("idg.close")}</Button>
    </section>
  );
}

function ItemList({ id, title, items, subject }: { id: string; title: string; items: Item[]; subject?: boolean }) {
  return (
    <Block id={`idg-${id}`} title={title} empty={!items.length}>
      <List>{items.map((i) => <Row key={i.id}><span><Id>{i.id}</Id><span className="block text-xs text-muted-foreground">{[i.type, subject ? i.subjectKind : i.targetKind].filter(Boolean).join(" · ")}</span></span>{i.status && <StatusChip tone="warning"><bdi>{i.status}</bdi></StatusChip>}</Row>)}</List>
    </Block>
  );
}

function QueuesTab({ data, open }: { data: Queues; open: (id: string) => void }) {
  const { t } = useTranslation();
  const mappings = data.domains.flatMap((d) => d.suspendedMappings.map((m) => ({ id: m.id, type: m.product, targetKind: d.entityType, status: "SUSPENDED" })));
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {data.domains.map((d) => <StatCard key={d.entityType} label={t(`idg.types.${d.entityType}`)} value={d.duplicates} hint={t("idg.domainHint", { unverified: d.unverified.length, suspended: d.suspended.length })} />)}
      </div>
      <Block id="idg-proposals" title={t("idg.pending")} empty={!data.domains.some((d) => d.pendingProposals.length)}>
        <List>{data.domains.flatMap((d) => d.pendingProposals.map((p) => <Row key={p.id}><span>{t(`idg.kinds.${p.kind}`)} · {t(`idg.types.${d.entityType}`)}<span className="block"><Id>{p.id}</Id></span></span><Button size="sm" onClick={() => open(p.id)}>{t("idg.review")}</Button></Row>))}</List>
      </Block>
      <ItemList id="disputes" title={t("idg.disputes")} items={data.domains.flatMap((d) => (d.disputes ?? []).map((x) => ({ id: x.id, type: x.entityId, targetKind: d.entityType, status: "OPEN" })))} />
      {data.patientConflicts !== null && <Block title={t("idg.patient")}><p className="text-sm">{t("idg.patientCount", { n: data.patientConflicts })} <Link className="underline" to="/identity">{t("idg.patientOpen")}</Link></p></Block>}
      <ItemList id="claims" title={t("idg.claims")} items={data.accountClaims} />
      <ItemList id="credentials" title={t("idg.credentials")} items={data.credentialVerification} subject />
      <ItemList id="revoked" title={t("idg.revoked")} items={data.revokedCredentials} subject />
      <ItemList id="ownership" title={t("idg.ownership")} items={data.ownershipDisputes} />
      <ItemList id="membership" title={t("idg.membership")} items={data.membershipDisputes} />
      <ItemList id="relationship" title={t("idg.relationship")} items={data.relationshipDisputes} />
      <ItemList id="mappings" title={t("idg.mappingConflicts")} items={mappings} />
      <ItemList id="exceptions" title={t("idg.exceptions")} items={data.migrationExceptions.map((e) => ({ id: e.runId, type: `${e.source} · ${e.count}` }))} />
      <p className="text-xs text-muted-foreground">{t("idg.elsewhere")}</p>
    </div>
  );
}

function TypeSelect({ value, onChange }: { value: EntityType; onChange: (v: EntityType) => void }) {
  const { t } = useTranslation();
  return <select className={select} aria-label={t("idg.type")} value={value} onChange={(e) => onChange(e.target.value as EntityType)}>{ENTITY_TYPES.map((x) => <option key={x} value={x}>{t(`idg.types.${x}`)}</option>)}</select>;
}

function DuplicatesTab({ open }: { open: (id: string) => void }) {
  const { t } = useTranslation(); const [type, setType] = useState<EntityType>("ORGANIZATION"); const q = useCandidates(type); const { run, busy } = useRun();
  const [ev, setEv] = useState({ reason: "", evidence: "" });
  const merge = (sourceId: string, targetId: string) => run("governance/proposals/merge", { entityType: type, sourceId, targetId, ...evidenced(ev) }, (r) => open((r as { id: string }).id));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2"><TypeSelect value={type} onChange={setType} /><Button disabled={busy} onClick={() => run("governance/duplicates/scan", { entityType: type })}>{t("idg.scan")}</Button></div>
      <Evidence value={ev} onChange={setEv} />
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <CardSkeleton rows={3} /> : (
        <Block id="idg-candidates" title={t("idg.candidates")} empty={!q.data?.length}>
          <ul className="space-y-2">{q.data?.map((c) => (
            <Row key={c.id}>
              <span><Id>{c.aId}</Id> · <Id>{c.bId}</Id><span className="mt-1 flex gap-1"><StatusChip tone={c.strength === "STRONG" ? "danger" : "warning"}>{t(`idg.strength.${c.strength}`)}</StatusChip>{c.reasons.map((r) => <StatusChip key={r} dot={false}>{t(`idg.reasons.${r}`, { defaultValue: r })}</StatusChip>)}</span></span>
              <span className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy || !ready(ev)} onClick={() => merge(c.bId, c.aId)}>{t("idg.keepFirst")}</Button>
                <Button size="sm" disabled={busy || !ready(ev)} onClick={() => merge(c.aId, c.bId)}>{t("idg.keepSecond")}</Button>
                <Button size="sm" variant="outline" disabled={busy || ev.reason.trim().length < 3} onClick={() => run(`governance/duplicates/${c.id}/dismiss`, { note: ev.reason.trim() })}>{t("idg.notSame")}</Button>
              </span>
            </Row>
          ))}</ul>
        </Block>
      )}
    </div>
  );
}

const FIELDS: Record<EntityType, string[]> = {
  PRACTITIONER: ["market", "nameEn", "nameAr", "specialty", "licenceAuthority", "licenceNumber"],
  ORGANIZATION: ["market", "classifications", "legalName", "legalNameAr", "registrationAuthority", "registrationNumber"],
  FACILITY: ["market", "kind", "nameEn", "nameAr", "licenceAuthority", "licenceNumber"],
  BRANCH: ["market", "organizationId", "nameEn", "nameAr"],
  WORKFORCE: ["market", "category", "nameEn", "nameAr"],
};
const PATHS: Record<EntityType, string> = { PRACTITIONER: "practitioners", ORGANIZATION: "organizations", FACILITY: "facilities", BRANCH: "branches", WORKFORCE: "workforce" };

function RegisterForm({ type, onCreated }: { type: EntityType; onCreated: (id: string) => void }) {
  const { t } = useTranslation(); const { run, busy } = useRun(); const [v, setV] = useState<Record<string, string>>({ market: "EG" });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = Object.fromEntries(FIELDS[type].map((f) => [f, (v[f] ?? "").trim()]));
    if (type === "ORGANIZATION") body.classifications = [body.classifications];
    run(PATHS[type], body, (r) => onCreated((r as { id: string }).id));
  };
  return (
    <form onSubmit={submit} className="kx-card grid gap-3 p-4 md:grid-cols-2" data-testid="idg-register">
      {FIELDS[type].map((f) => <FormField key={f} label={t(`idg.fields.${f}`)} required><Input value={v[f] ?? ""} onChange={(e) => setV({ ...v, [f]: e.target.value })} required /></FormField>)}
      <div className="md:col-span-2"><Button type="submit" disabled={busy}>{t("idg.register")}</Button></div>
    </form>
  );
}

function Units({ organizationId, units }: { organizationId: string; units: NonNullable<Detail["units"]> }) {
  const { t, i18n } = useTranslation(); const { run, busy } = useRun(); const [v, setV] = useState({ kind: "DEPARTMENT", code: "", nameEn: "", nameAr: "" });
  const submit = (e: FormEvent) => { e.preventDefault(); run(`organizations/${organizationId}/units`, v, () => setV({ ...v, code: "", nameEn: "", nameAr: "" })); };
  return (
    <Block id="idg-units" title={t("idg.units")}>
      <List>{units.map((u) => <Row key={u.id}><span><bdi>{i18n.language.startsWith("ar") ? u.nameAr : u.nameEn}</bdi><span className="block text-xs text-muted-foreground">{t(`idg.unitKinds.${u.kind}`)} · <Id>{u.code}</Id></span></span>
        {u.active ? <Button size="sm" variant="outline" disabled={busy} onClick={() => run(`units/${u.id}/deactivate`, { reason: t("idg.deactivate") })}>{t("idg.deactivate")}</Button> : <StatusChip>{t("idg.states.CLOSED")}</StatusChip>}</Row>)}</List>
      <form onSubmit={submit} className="grid gap-2 md:grid-cols-4">
        <select className={select} aria-label={t("idg.unitKind")} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{["DEPARTMENT", "COST_CENTER"].map((k) => <option key={k} value={k}>{t(`idg.unitKinds.${k}`)}</option>)}</select>
        {(["code", "nameEn", "nameAr"] as const).map((f) => <Input key={f} required aria-label={t(`idg.fields.${f}`)} placeholder={t(`idg.fields.${f}`)} value={v[f]} onChange={(e) => setV({ ...v, [f]: e.target.value })} />)}
        <div className="md:col-span-4"><Button type="submit" size="sm" disabled={busy}>{t("idg.addUnit")}</Button></div>
      </form>
    </Block>
  );
}

function RecordsTab({ open }: { open: (id: string) => void }) {
  const { t } = useTranslation(); const [type, setType] = useState<EntityType>("ORGANIZATION"); const [id, setId] = useState("");
  const [ref, setRef] = useState<{ type: EntityType; id: string } | null>(null); const q = useDetail(ref); const { run, busy } = useRun();
  const [ev, setEv] = useState({ reason: "", evidence: "" }); const [changes, setChanges] = useState("");
  const d = q.data;
  const opened = (r: unknown) => open((r as { id: string }).id);
  const correct = () => {
    let parsed: unknown;
    try { parsed = JSON.parse(changes); } catch { toast.error(t("idg.badJson")); return; }
    run("governance/proposals/correction", { entityType: ref!.type, id: ref!.id, changes: parsed, ...evidenced(ev) }, opened);
  };
  const name = d ? String(d.record.legalName ?? d.record.nameEn ?? "") : "";
  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (id.trim()) setRef({ type, id: id.trim() }); }}>
        <TypeSelect value={type} onChange={(x) => { setType(x); setRef(null); }} />
        <FormField label={t("idg.recordId")}><Input dir="ltr" value={id} onChange={(e) => setId(e.target.value)} /></FormField>
        <Button type="submit">{t("idg.open")}</Button>
      </form>
      {ref && q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {d && ref && (
        <section className="kx-card space-y-3 p-4" data-testid="idg-record">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold"><bdi>{name}</bdi></h2><StatusChip tone={d.record.status === "VERIFIED" ? "success" : "warning"}>{t(`idg.states.${d.record.status}`, { defaultValue: d.record.status })}</StatusChip></div>
          <Block title={t("idg.identifiers")} empty={!d.registrations.length}><List>{d.registrations.map((r) => <Row key={r.id}><span><bdi>{r.market} · {r.authority} · {r.scheme}</bdi></span><StatusChip>{r.status}</StatusChip></Row>)}</List></Block>
          <Block title={t("idg.mappings")} empty={!d.mappings.length}><List>{d.mappings.map((m) => <Row key={m.id}><span><bdi>{m.product}</bdi> · <Id>{m.localId}</Id></span><StatusChip>{m.status}</StatusChip></Row>)}</List></Block>
          {!!d.control?.length && <Block title={t("idg.control")}><List>{d.control.map((c) => <Row key={c.id}><span><bdi>{c.type}</bdi> · <Id>{c.sourceId}</Id></span><StatusChip>{c.status}</StatusChip></Row>)}</List></Block>}
          {!!d.previousNames.length && <Block title={t("idg.previousNames")}><ul className="text-sm">{d.previousNames.map((n) => <li key={n.id}><bdi>{n.legalName}</bdi> · <bdi>{n.legalNameAr}</bdi></li>)}</ul></Block>}
          {!!d.disputes?.length && <Block id="idg-record-disputes" title={t("idg.disputes")}><List>{d.disputes.map((x) => <Row key={x.id}><span><bdi>{x.reason}</bdi></span><span className="flex flex-wrap items-center gap-2"><StatusChip tone={x.status === "OPEN" ? "warning" : "neutral"}>{t(`idg.states.${x.status}`, { defaultValue: x.status })}</StatusChip>
            {x.status === "OPEN" && (["UPHELD", "DISMISSED"] as const).map((o) => <Button key={o} size="sm" variant="outline" disabled={busy || ev.reason.trim().length < 3} onClick={() => run(`disputes/${x.id}/resolve`, { outcome: o, resolution: ev.reason.trim() })}>{t(`idg.actions.${o}`)}</Button>)}</span></Row>)}</List></Block>}
          {ref.type === "ORGANIZATION" && <Link to={`${ROUTE}/organizations/${encodeURIComponent(ref.id)}`} className="text-sm font-medium text-primary underline-offset-2 hover:underline" data-testid="idg-org-overview-link">{t("orgOverview.open")}</Link>}
          {ref.type === "ORGANIZATION" && <Units key={ref.id} organizationId={ref.id} units={d.units ?? []} />}
          <Evidence value={ev} onChange={setEv} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy || !ready(ev) || d.disputes?.some((x) => x.status === "OPEN")} onClick={() => run("disputes", { entityType: ref.type, entityId: ref.id, ...evidenced(ev) })}>{t("idg.openDispute")}</Button>
            {(["VERIFIED", "SUSPENDED"] as const).map((s) => <Button key={s} variant="outline" size="sm" disabled={busy || ev.reason.trim().length < 3} onClick={() => run(`records/${ref.type}/${ref.id}/status`, { status: s, reason: ev.reason.trim() })}>{t(`idg.actions.${s}`)}</Button>)}
            {d.merges.filter((m) => !m.undoneAt).map((m) => <Button key={m.id} size="sm" variant="outline" disabled={busy || !ready(ev)} onClick={() => run("governance/proposals/unmerge", { mergeRecordId: m.id, ...evidenced(ev) }, opened)}>{t("idg.unmerge")} <Id>{m.sourceId}</Id></Button>)}
          </div>
          <FormField label={t("idg.changes")} hint={t("idg.changesHint")}><Input dir="ltr" value={changes} onChange={(e) => setChanges(e.target.value)} /></FormField>
          <Button size="sm" disabled={busy || !ready(ev) || !changes.trim()} onClick={correct}>{t("idg.proposeCorrection")}</Button>
        </section>
      )}
      <h2 className="text-base font-semibold">{t("idg.newRecord")}</h2>
      <RegisterForm key={type} type={type} onCreated={(newId) => { setId(newId); setRef({ type, id: newId }); }} />
    </div>
  );
}

function MigrationTab({ open, locked }: { open: (id: string) => void; locked: boolean }) {
  const { t } = useTranslation(); const [source, setSource] = useState<(typeof SOURCES)[number]>("MARKETPLACE_LISTINGS");
  const runs = useRuns(); const [runId, setRunId] = useState<string | null>(null); const report = useReport(runId); const { run, busy } = useRun();
  const [ev, setEv] = useState({ reason: "", evidence: "" });
  const r = report.data;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t(locked ? "idg.migrationLocked" : "idg.migrationOpen")}</p>
      <div className="flex flex-wrap gap-2">
        <select className={select} aria-label={t("idg.source")} value={source} onChange={(e) => setSource(e.target.value as typeof source)}>{SOURCES.map((s) => <option key={s} value={s}>{t(`idg.sources.${s}`)}</option>)}</select>
        <Button disabled={busy} onClick={() => run("migration/dry-runs", { platformSource: source }, (x) => setRunId((x as { id: string }).id))}>{t("idg.dryRun")}</Button>
      </div>
      <Block id="idg-runs" title={t("idg.runs")} empty={!runs.data?.length}>
        <List>{runs.data?.map((x) => <Row key={x.id}><span><bdi>{x.source}</bdi> <StatusChip>{t(`idg.states.${x.status}`, { defaultValue: x.status })}</StatusChip><span className="block"><Id>{x.id}</Id></span></span><Button size="sm" variant="outline" onClick={() => setRunId(x.id)}>{t("idg.report")}</Button></Row>)}</List>
      </Block>
      {r && (
        <section className="space-y-3" data-testid="idg-report">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCard label={t("idg.plan.mapOnApply")} value={r.plan.mapOnApply} />
            <StatCard label={t("idg.plan.alreadyMapped")} value={r.plan.alreadyMapped} />
            <StatCard label={t("idg.plan.needsReview")} value={r.plan.needsReview} tone={r.plan.needsReview ? "warn" : undefined} />
            <StatCard label={t("idg.plan.notInRegistry")} value={r.plan.notInRegistry} />
          </div>
          <Block title={t("idg.sourceDuplicates")} empty={!r.duplicatesInSources.length}><ul className="space-y-1">{r.duplicatesInSources.map((g) => <li key={g.map((x) => x.localId).join()}><Id>{g.map((x) => `${x.product}:${x.localId}`).join("  ·  ")}</Id></li>)}</ul></Block>
          <Block title={t("idg.ambiguous")} empty={!r.ambiguous.length}><ul className="space-y-1">{r.ambiguous.map((a) => <li key={a.localId}><Id>{a.product}:{a.localId} → {a.candidateIds.join(", ")}</Id></li>)}</ul></Block>
          {r.status !== "ROLLED_BACK" && <>
            <Evidence value={ev} onChange={setEv} />
            <Button disabled={busy || !ready(ev)} onClick={() => run(`migration/runs/${r.runId}/proposals`, { kind: r.status === "APPLIED" ? "MIGRATION_ROLLBACK" : "MIGRATION_APPLY", ...evidenced(ev) }, (x) => open((x as { id: string }).id))}>{t(r.status === "APPLIED" ? "idg.proposeRollback" : "idg.proposeApply")}</Button>
          </>}
        </section>
      )}
    </div>
  );
}

/** `/identity-governance`: stewards work on their own identity domains; a second person approves anything consequential. */
export default function IdentityGovernancePage() {
  const { t } = useTranslation(); const q = useQueues(); const [proposal, setProposal] = useState<string | null>(null);
  return (
    <div className="space-y-6" data-testid="ops-identity-governance">
      <PageHeader title={t("idg.title")} hint={t("idg.hint")} icon={<Fingerprint />} actions={<Link to={`${ROUTE}/organizations`} className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium hover:bg-accent" data-testid="idg-org-overview-nav">{t("orgOverview.title")}</Link>} />
      {q.isLoading ? <CardSkeleton rows={4} /> : !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (<>
        {q.data.locks.merge && <p className="kx-card p-3 text-sm" role="status" data-testid="idg-locked">{t("idg.mergeLocked")}</p>}
        {proposal && <ProposalPanel key={proposal} id={proposal} onClose={() => setProposal(null)} />}
        <Tabs defaultValue="queues">
          <TabsList className="h-auto flex-wrap">{["queues", "duplicates", "records", "migration"].map((x) => <TabsTrigger key={x} value={x} className="min-h-11">{t(`idg.tabs.${x}`)}</TabsTrigger>)}</TabsList>
          <TabsContent value="queues"><QueuesTab data={q.data} open={setProposal} /></TabsContent>
          <TabsContent value="duplicates"><DuplicatesTab open={setProposal} /></TabsContent>
          <TabsContent value="records"><RecordsTab open={setProposal} /></TabsContent>
          <TabsContent value="migration"><MigrationTab open={setProposal} locked={q.data.locks.migrationApply} /></TabsContent>
        </Tabs>
      </>)}
    </div>
  );
}
