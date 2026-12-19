import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, CreditCard, FileText, ShieldCheck, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader, StatusBanner } from "@/components/kit";
import { CardSkeleton } from "@/components/states";
import { ApiError } from "@/api/errors";
import { familyHubApi, useFamilyOverview, useRespond, type FamilyItem, type FamilyPerson, type FamilyPermission } from "@/api/familyHub";
import { clearFamilyCaches, recheckFamilyQueue } from "./familyHubCache";
import { fmt, textFor, type FamilyHubDict } from "./familyHubText";

const SUBJECT_KEY = "kx-fh-subject";
const RECHECK_MS = 30_000;
type ActionKey = "book" | "upload" | "share" | "pay";
const ACTIONS: { key: ActionKey; permission: FamilyPermission; to: string; icon: typeof CalendarClock }[] = [
  { key: "book", permission: "BOOK", to: "/appointments", icon: CalendarClock },
  { key: "upload", permission: "BOOK", to: "/records", icon: FileText },
  { key: "share", permission: "RESHARE", to: "/records", icon: Users },
  { key: "pay", permission: "PAY", to: "/account/payments", icon: CreditCard },
];

const nameOf = (p: FamilyPerson, tx: FamilyHubDict, lang: string) => (p.relation === "SELF" ? tx.me : (lang.startsWith("ar") && p.label.nameAr ? p.label.nameAr : p.label.name) || tx.relation[p.relation]);
const when = (iso: string, lang: string) => new Date(iso).toLocaleString(lang.startsWith("ar") ? "ar-EG" : lang, { dateStyle: "medium", timeStyle: iso.length > 10 ? "short" : undefined });
const day = (iso: string, lang: string) => new Date(iso).toLocaleDateString(lang.startsWith("ar") ? "ar-EG" : lang, { dateStyle: "medium" });
const money = (minor: number | null, cur: string | null, lang: string) => (minor == null ? "" : new Intl.NumberFormat(lang.startsWith("ar") ? "ar-EG" : lang, { style: "currency", currency: cur ?? "EGP" }).format(minor / 100));

/** Remembered for this tab only; cleared as soon as the server says that person's authority changed. */
function useSubject(): [string | undefined, (k: string | undefined) => void] {
  const [k, set] = useState<string | undefined>(() => { try { return sessionStorage.getItem(SUBJECT_KEY) ?? undefined; } catch { return undefined; } });
  return [k, (v) => { set(v); try { if (v) sessionStorage.setItem(SUBJECT_KEY, v); else sessionStorage.removeItem(SUBJECT_KEY); } catch { /* */ } }];
}

/** `/care/family-hub`: one place for the people you may help. Adding an appointment or uploading a document needs BOOK, sharing needs RESHARE, paying needs PAY. One place for the people you may help. The active subject is always visible; add, upload, share and pay name them first and re-check authority right then. */
export default function FamilyHubPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language || "en";
  const tx = textFor(lang);
  const qc = useQueryClient();
  const [subject, setSubject] = useSubject();
  const overview = useFamilyOverview(subject);
  const respond = useRespond();
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<{ action: ActionKey; person: FamilyPerson } | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const live = useRef<{ person?: string; stamp?: string }>({});

  const data = overview.data;
  const people = data?.people ?? [];
  const active = subject ? people.find((p) => p.key === subject) : undefined;
  useEffect(() => { live.current = { person: active?.key, stamp: active?.stamp }; }, [active?.key, active?.stamp]);

  // The person we were looking at is gone (revoked, expired, aged out): leave them, clear what we hold, say so once.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the server told us this person is gone: leave them and say so once
    if (subject && overview.error instanceof ApiError && overview.error.status === 404) { clearFamilyCaches(qc, subject); setSubject(undefined); setPending(null); setNotice(tx.changedNotice); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview.error]);

  // Revocation while a file is open: re-check the open person and every queued action on a timer, on focus and when the network returns.
  useEffect(() => {
    const run = async () => {
      try {
        const { changed } = await recheckFamilyQueue(qc, live.current.person ? { person: live.current.person, stamp: live.current.stamp } : undefined);
        if (changed.length) { if (live.current.person && changed.includes(live.current.person)) { setSubject(undefined); setPending(null); } setNotice(tx.changedNotice); void qc.invalidateQueries({ queryKey: ["family-hub"] }); }
      } catch { /* offline or outage: the queue stays, nothing is shown as sent */ }
    };
    const id = window.setInterval(run, RECHECK_MS);
    window.addEventListener("focus", run); window.addEventListener("online", run);
    void run();
    return () => { window.clearInterval(id); window.removeEventListener("focus", run); window.removeEventListener("online", run); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc]);

  const start = async (action: ActionKey) => {
    setErr(null);
    const def = ACTIONS.find((a) => a.key === action)!;
    const person = active ?? (people.length === 1 ? people[0] : undefined);
    if (!person) { setErr(tx.errors.subject); return; }
    setChecking(true);
    try {
      const r = await familyHubApi.preflight({ person: person.key, permission: def.permission, stamp: person.stamp });
      const p = people.find((x) => x.key === r.subject.key) ?? person;
      setPending({ action, person: { ...p, stamp: r.stamp } });
    } catch (e) {
      const a = e instanceof ApiError ? e : null;
      if (a?.status === 409 || a?.status === 404) { clearFamilyCaches(qc, person.key); setSubject(undefined); setNotice(tx.changedNotice); void qc.invalidateQueries({ queryKey: ["family-hub"] }); }
      else setErr(a?.status === 403 ? tx.errors.denied : a?.code === "ACTIVE_SUBJECT_REQUIRED" ? tx.errors.subject : tx.errors.generic);
    } finally { setChecking(false); }
  };

  const items = data?.items ?? [];
  const of = (k: FamilyItem["kind"]) => items.filter((i) => i.kind === k);
  const personOf = (key: string) => people.find((p) => p.key === key);
  const who = (key: string) => { const p = personOf(key); return p ? nameOf(p, tx, lang) : ""; };
  const itemOf = (id: string) => items.find((i) => i.id === id);
  const banner = active ?? (people.length === 1 ? people[0] : undefined);
  const disabled = overview.error instanceof ApiError && overview.error.isFeatureDisabled;

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="family-hub">
      <PageHeader title={tx.title} hint={tx.hint} icon={<Users />} />
      <StatusBanner tone="neutral" icon={<ShieldCheck />} data-testid="fh-privacy"><p>{tx.privacy}</p></StatusBanner>
      {notice && <StatusBanner tone="warning" icon={<AlertTriangle />} data-testid="fh-notice"><p role="status">{notice}</p></StatusBanner>}

      {overview.isLoading ? <CardSkeleton rows={2} /> : disabled ? <p data-testid="fh-off">{tx.errors.off}</p> : overview.error && !subject ? <p role="alert" data-testid="fh-error">{tx.errors.generic}</p> : data && (
        <>
          <fieldset className="space-y-2" data-testid="fh-switcher">
            <legend className="text-sm font-medium">{tx.subjectLabel}</legend>
            <div role="radiogroup" aria-label={tx.subjectLabel} className="flex flex-wrap gap-2">
              {people.length > 1 && (
                <label className={`min-h-11 cursor-pointer rounded-xl border px-4 py-2 ${!subject ? "border-primary bg-primary/10" : ""}`}>
                  <input type="radio" name="fh-person" className="sr-only" checked={!subject} onChange={() => setSubject(undefined)} data-testid="fh-person-all" /> {tx.everyone}
                </label>
              )}
              {people.map((p) => (
                <label key={p.key} className={`min-h-11 cursor-pointer rounded-xl border px-4 py-2 ${subject === p.key || (!subject && people.length === 1) ? "border-primary bg-primary/10" : ""}`}>
                  <input type="radio" name="fh-person" className="sr-only" checked={subject === p.key || (!subject && people.length === 1)} onChange={() => setSubject(p.key)} data-testid={`fh-person-${p.key}`} />
                  {nameOf(p, tx, lang)} <span className="text-xs text-muted-foreground">· {tx.relation[p.relation]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {banner && (
            <div className="rounded-2xl border-2 border-primary p-4" role="region" aria-label={tx.subjectLabel} data-testid="fh-active-subject">
              <p className="text-lg font-semibold">{fmt(tx.subjectBanner, { name: nameOf(banner, tx, lang), relation: tx.relation[banner.relation] })}</p>
              <p className="mt-1 text-sm">{tx.permsFor}: {banner.permissions.map((x) => tx.perm[x]).join(" · ")}</p>
              {banner.limits.map((l) => <p key={l} className="mt-1 text-sm" data-testid={`fh-limit-${l}`}>{tx.limits[l as keyof typeof tx.limits] ?? ""}</p>)}
              {banner.expiresAt && <p className="mt-1 text-xs text-muted-foreground">{fmt(tx.expires, { date: day(banner.expiresAt, lang) })}</p>}
            </div>
          )}

          <div className="flex flex-wrap gap-2" data-testid="fh-actions">
            {ACTIONS.map(({ key, icon: Icon }) => (
              <Button key={key} type="button" variant="outline" className="min-h-11" disabled={checking} onClick={() => void start(key)} data-testid={`fh-action-${key}`}>
                <Icon aria-hidden="true" className="me-2 h-4 w-4" />{tx.actions[key]}
              </Button>
            ))}
          </div>
          {err && <p role="alert" data-testid="fh-action-error">{err}</p>}

          {pending && (
            <div role="dialog" aria-modal="true" aria-labelledby="fh-confirm-title" className="rounded-2xl border-2 border-primary bg-background p-4" data-testid="fh-confirm">
              <h2 id="fh-confirm-title" className="font-semibold">{tx.confirm.title}</h2>
              <p className="mt-1" data-testid="fh-confirm-body">{fmt(tx.confirm.body, { action: tx.actions[pending.action], name: nameOf(pending.person, tx, lang), relation: tx.relation[pending.person.relation] })}</p>
              <div className="mt-3 flex gap-2">
                <Button asChild className="min-h-11"><Link to={`${ACTIONS.find((a) => a.key === pending.action)!.to}?person=${encodeURIComponent(pending.person.key)}`} data-testid="fh-confirm-go">{fmt(tx.confirm.go, { name: nameOf(pending.person, tx, lang) })}</Link></Button>
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setPending(null)} data-testid="fh-confirm-cancel">{tx.confirm.cancel}</Button>
              </div>
            </div>
          )}

          {data.delegationRequests.length > 0 && (
            <section aria-labelledby="fh-req" data-testid="fh-requests" className="space-y-2">
              <h2 id="fh-req" className="font-semibold">{tx.sections.requests}</h2>
              {data.delegationRequests.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
                  <span>{r.type === "DELEGATION" ? tx.respond.delegation : tx.respond[r.type]}</span>
                  {r.type !== "DELEGATION" && (
                    <span className="flex gap-2">
                      <Button type="button" size="sm" className="min-h-11" onClick={() => respond.mutate({ id: r.id, accept: true })}>{tx.respond.accept}</Button>
                      <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => respond.mutate({ id: r.id, accept: false })}>{tx.respond.decline}</Button>
                    </span>
                  )}
                </div>
              ))}
            </section>
          )}

          {data.conflicts.length > 0 && (
            <section aria-labelledby="fh-conf" data-testid="fh-conflicts" className="space-y-2">
              <h2 id="fh-conf" className="font-semibold">{tx.sections.conflicts}</h2>
              {data.conflicts.map((c) => {
                const a = itemOf(c.a), b = itemOf(c.b);
                return <p key={`${c.a}-${c.b}`} role="alert" className="rounded-xl border border-amber-500 p-3">{c.samePerson ? fmt(tx.conflictSame, { min: c.overlapMinutes }) : fmt(tx.conflict, { a: a ? who(a.person) : "", b: b ? who(b.person) : "", min: c.overlapMinutes })}</p>;
              })}
            </section>
          )}

          <Section id="appt" title={tx.sections.appointments} empty={tx.empty.appointments} rows={of("APPOINTMENT").map((i) => ({ id: i.id, who: people.length > 1 ? who(i.person) : "", main: when(i.at, lang), side: tx.status[i.status as keyof typeof tx.status] ?? i.status }))} />
          <Section id="docs" title={tx.sections.documents} empty={tx.empty.documents} rows={of("DOCUMENT").map((i) => ({ id: i.id, who: people.length > 1 ? who(i.person) : "", main: i.title ?? day(i.at, lang), side: day(i.at, lang) }))} />
          <Section id="pay" title={tx.sections.payments} empty={tx.empty.payments} rows={of("PAYMENT").map((i) => ({ id: i.id, who: people.length > 1 ? who(i.person) : "", main: money(i.amountMinor, i.currency, lang), side: tx.status[i.status as keyof typeof tx.status] ?? i.status }))} />
          <Section id="rem" title={tx.sections.reminders} empty={tx.empty.reminders} rows={of("REMINDER").map((i) => ({ id: i.id, who: people.length > 1 ? who(i.person) : "", main: when(i.at, lang), side: tx.status[i.status as keyof typeof tx.status] ?? i.status }))} />
          <Section id="ins" title={tx.sections.insurance} empty={tx.empty.insurance} rows={of("INSURANCE_EXPIRY").map((i) => ({ id: i.id, who: people.length > 1 ? who(i.person) : "", main: fmt(i.status === "EXPIRED" ? tx.insuranceExpired : tx.insuranceExpiring, { name: i.title ?? "", date: day(i.at, lang) }), side: "" }))} />
        </>
      )}
    </div>
  );
}

function Section({ id, title, empty, rows }: { id: string; title: string; empty: string; rows: { id: string; who: string; main: string; side: string }[] }) {
  return (
    <section aria-labelledby={`fh-${id}`} data-testid={`fh-section-${id}`} className="space-y-2">
      <h2 id={`fh-${id}`} className="font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
        <ul className="divide-y rounded-xl border">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3" data-testid="fh-row">
              <span>{r.who && <strong className="me-2">{r.who}</strong>}{r.main}</span><span className="text-sm text-muted-foreground">{r.side}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
