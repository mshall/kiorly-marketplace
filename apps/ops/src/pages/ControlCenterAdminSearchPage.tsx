import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { rawApi } from "@/api/client";
import { ErrorState } from "@/components/states";

type Card = { ref: string; kind?: string; status?: string; masked?: boolean; [k: string]: unknown };

/** Admin search wraps the existing masked support lookup — never asks for patient identifiers. */
export default function ControlCenterAdminSearchPage() {
  const { t } = useTranslation();
  const [ref, setRef] = useState("");
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true); setError(null); setCard(null);
    try {
      const r = await rawApi<Card>("GET", `/admin/internal/support/lookup?ref=${encodeURIComponent(ref.trim())}`);
      setCard(r);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="control-center-admin-search">
      <PageHeader title={t("controlCenter.search.title")} hint={t("controlCenter.search.hint")} />
      <form className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <label className="sr-only" htmlFor="cc-search-ref">{t("controlCenter.search.ref")}</label>
        <input
          id="cc-search-ref"
          data-testid="admin-search-ref"
          className="min-h-11 min-w-[16rem] flex-1 rounded-lg border bg-background px-3 text-sm"
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          placeholder={t("controlCenter.search.placeholder")}
          autoComplete="off"
        />
        <Button type="submit" disabled={busy || ref.trim().length < 4} data-testid="admin-search-go">{t("controlCenter.search.go")}</Button>
      </form>
      {error ? <ErrorState error={error as Error} onRetry={() => void run()} /> : null}
      {card ? (
        <dl className="rounded-xl border p-4 text-sm" data-testid="admin-search-result">
          {Object.entries(card).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b py-2 last:border-0">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="font-mono">{String(v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
