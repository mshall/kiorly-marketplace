import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { rawApi } from "@/api/client";
import { ErrorState } from "@/components/states";

type HistoryRef = { ref: string; kind: string; status: string; date: string };
type SupportCase = { id: string; status: string; priority: string; ref: string | null; subject: string };
type Card = {
  masked: boolean;
  clinical: boolean;
  accountId: string;
  accountRef: string;
  status: string;
  market?: string | null;
  displayNameMasked?: string | null;
  contact?: {
    phonePresent: boolean;
    emailPresent: boolean;
    phoneMasked: string | null;
    emailMasked: string | null;
    phoneVerified: string;
    emailVerified: string;
  };
  restrictions?: Array<{ kind: string; status: string; endsAt: string | null; sanctionId: string }>;
  recovery?: {
    accountDeleted: boolean;
    hasActiveSessions: boolean;
    hasRevokedSessionsOnly: boolean;
    suspensionHooks: string;
    restorationHooks: string;
    domainNote: string;
  };
  bookings?: { count: number; recent: HistoryRef[] };
  pharmacyOrders?: { count: number; recent: HistoryRef[] };
  supportCases?: SupportCase[];
  resolvedVia?: string;
};

/** Wave 2 C: governed patient-account admin — masked status card, never clinical 360. */
export default function ControlCenterPatientAccountsPage() {
  const { t } = useTranslation();
  const [ref, setRef] = useState("");
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true); setError(null); setCard(null);
    try {
      const r = await rawApi<Card>("GET", `/admin/internal/control-center/patient-accounts/lookup?ref=${encodeURIComponent(ref.trim())}`);
      setCard(r);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="control-center-patient-accounts">
      <PageHeader title={t("controlCenter.patientAccounts.title")} hint={t("controlCenter.patientAccounts.hint")} />
      <form className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <label className="sr-only" htmlFor="cc-patient-acct-ref">{t("controlCenter.patientAccounts.ref")}</label>
        <input
          id="cc-patient-acct-ref"
          data-testid="patient-accounts-ref"
          className="min-h-11 min-w-[16rem] flex-1 rounded-lg border bg-background px-3 text-sm"
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          placeholder={t("controlCenter.patientAccounts.placeholder")}
          autoComplete="off"
        />
        <Button type="submit" disabled={busy || ref.trim().length < 4} data-testid="patient-accounts-go">
          {t("controlCenter.patientAccounts.go")}
        </Button>
      </form>
      {error ? <ErrorState error={error as Error} onRetry={() => void run()} /> : null}
      {card ? (
        <div className="space-y-4" data-testid="patient-accounts-result">
          <dl className="rounded-xl border p-4 text-sm">
            <Row label={t("controlCenter.patientAccounts.status")} value={card.status} />
            <Row label={t("controlCenter.patientAccounts.accountId")} value={card.accountId} mono />
            <Row label={t("controlCenter.patientAccounts.accountRef")} value={card.accountRef} mono />
            <Row label={t("controlCenter.patientAccounts.market")} value={card.market ?? "—"} />
            <Row label={t("controlCenter.patientAccounts.displayName")} value={card.displayNameMasked ?? "—"} />
            <Row label={t("controlCenter.patientAccounts.resolvedVia")} value={card.resolvedVia ?? "—"} mono />
          </dl>

          <Section title={t("controlCenter.patientAccounts.contact")}>
            <dl className="rounded-xl border p-4 text-sm">
              <Row label={t("controlCenter.patientAccounts.phone")} value={card.contact?.phoneMasked ?? "—"} mono />
              <Row label={t("controlCenter.patientAccounts.email")} value={card.contact?.emailMasked ?? "—"} mono />
              <Row label={t("controlCenter.patientAccounts.phoneVerified")} value={card.contact?.phoneVerified ?? "—"} />
              <Row label={t("controlCenter.patientAccounts.emailVerified")} value={card.contact?.emailVerified ?? "—"} />
            </dl>
          </Section>

          <Section title={t("controlCenter.patientAccounts.restrictions")}>
            {(card.restrictions ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("controlCenter.patientAccounts.none")}</p>
            ) : (
              <ul className="divide-y rounded-xl border text-sm">
                {(card.restrictions ?? []).map((r) => (
                  <li key={r.sanctionId} className="flex flex-wrap gap-2 px-3 py-2">
                    <span className="font-medium">{r.kind}</span>
                    <span className="text-muted-foreground">{r.status}</span>
                    {r.endsAt ? <span className="text-xs text-muted-foreground">{r.endsAt}</span> : null}
                    <span className="ms-auto font-mono text-xs text-muted-foreground">{r.sanctionId}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title={t("controlCenter.patientAccounts.recovery")}>
            <dl className="rounded-xl border p-4 text-sm">
              <Row label={t("controlCenter.patientAccounts.deleted")} value={String(card.recovery?.accountDeleted ?? false)} />
              <Row label={t("controlCenter.patientAccounts.activeSessions")} value={String(card.recovery?.hasActiveSessions ?? false)} />
              <Row label={t("controlCenter.patientAccounts.suspensionHooks")} value={card.recovery?.suspensionHooks ?? "—"} mono />
              <Row label={t("controlCenter.patientAccounts.restorationHooks")} value={card.recovery?.restorationHooks ?? "—"} mono />
            </dl>
            {card.recovery?.domainNote ? (
              <p className="mt-2 text-xs text-muted-foreground" data-testid="patient-accounts-domain-note">{card.recovery.domainNote}</p>
            ) : null}
          </Section>

          <Section title={t("controlCenter.patientAccounts.bookings", { count: card.bookings?.count ?? 0 })}>
            <RefList rows={card.bookings?.recent ?? []} empty={t("controlCenter.patientAccounts.none")} />
          </Section>
          <Section title={t("controlCenter.patientAccounts.orders", { count: card.pharmacyOrders?.count ?? 0 })}>
            <RefList rows={card.pharmacyOrders?.recent ?? []} empty={t("controlCenter.patientAccounts.none")} />
          </Section>
          <Section title={t("controlCenter.patientAccounts.supportCases")}>
            {(card.supportCases ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("controlCenter.patientAccounts.none")}</p>
            ) : (
              <ul className="divide-y rounded-xl border text-sm">
                {(card.supportCases ?? []).map((c) => (
                  <li key={c.id} className="flex flex-wrap gap-2 px-3 py-2">
                    <span className="font-medium">{c.subject}</span>
                    <span className="text-muted-foreground">{c.status} · {c.priority}</span>
                    {c.ref ? <span className="font-mono text-xs text-muted-foreground">{c.ref}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      ) : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-4 border-b py-2 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? "font-mono" : undefined}>{value}</dd>
    </div>
  );
}

function RefList({ rows, empty }: { rows: HistoryRef[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y rounded-xl border text-sm">
      {rows.map((r) => (
        <li key={r.ref} className="flex flex-wrap gap-2 px-3 py-2">
          <span className="font-mono text-xs">{r.ref}</span>
          <span className="text-muted-foreground">{r.status}</span>
          <span className="ms-auto text-xs text-muted-foreground">{r.date}</span>
        </li>
      ))}
    </ul>
  );
}
