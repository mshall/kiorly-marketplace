import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { rawApi } from "@/api/client";
import { ErrorState } from "@/components/states";

type SearchHit = {
  category: string;
  id: string;
  title: string;
  subtitle?: string;
  meta?: Record<string, string>;
};

type SearchResponse = {
  q: string;
  category: string;
  allowedCategories: string[];
  markets: string[];
  results: SearchHit[];
  masked?: boolean;
};

const FALLBACK_CATS = ["all", "reference", "partners", "leads", "tickets", "staff"] as const;

/** Permission-aware admin search — categories from /me; never asks for patient identifiers. */
export default function ControlCenterAdminSearchPage() {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [allowed, setAllowed] = useState<string[]>(["reference"]);
  const [payload, setPayload] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const me = await rawApi<{ effectivePermissions?: { adminSearchCategories?: string[] } }>("GET", "/admin/internal/me");
        const cats = me.effectivePermissions?.adminSearchCategories ?? ["reference"];
        setAllowed(cats);
      } catch {
        /* keep reference-only fallback */
      }
    })();
  }, []);

  const run = async () => {
    setBusy(true); setError(null); setPayload(null);
    try {
      const params = new URLSearchParams({ q: q.trim() });
      if (category && category !== "all") params.set("category", category);
      const r = await rawApi<SearchResponse>("GET", `/admin/internal/control-center/admin-search?${params.toString()}`);
      setPayload(r);
      if (r.allowedCategories?.length) setAllowed(r.allowedCategories);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const catOptions = ["all", ...allowed.filter((c) => FALLBACK_CATS.includes(c as typeof FALLBACK_CATS[number]))];

  return (
    <div data-testid="control-center-admin-search">
      <PageHeader title={t("controlCenter.search.title")} hint={t("controlCenter.search.hint")} />
      <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <div className="flex min-w-[12rem] flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor="cc-search-category">{t("controlCenter.search.category")}</label>
          <select
            id="cc-search-category"
            data-testid="admin-search-category"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {catOptions.map((c) => (
              <option key={c} value={c}>{t(`controlCenter.search.categories.${c}`, { defaultValue: c })}</option>
            ))}
          </select>
        </div>
        <div className="flex min-w-[16rem] flex-1 flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor="cc-search-q">{t("controlCenter.search.query")}</label>
          <input
            id="cc-search-q"
            data-testid="admin-search-ref"
            className="min-h-11 w-full rounded-lg border bg-background px-3 text-sm"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("controlCenter.search.placeholder")}
            autoComplete="off"
          />
        </div>
        <Button type="submit" disabled={busy || q.trim().length < 2} data-testid="admin-search-go">{t("controlCenter.search.go")}</Button>
      </form>
      <p className="mb-3 text-xs text-muted-foreground" data-testid="admin-search-phi-warning">{t("controlCenter.search.phiWarning")}</p>
      {error ? <ErrorState error={error as Error} onRetry={() => void run()} /> : null}
      {payload ? (
        <div className="space-y-3" data-testid="admin-search-result">
          <p className="text-xs text-muted-foreground">
            {t("controlCenter.search.resultMeta", {
              count: payload.results.length,
              markets: payload.markets.join(", "),
            })}
          </p>
          {payload.results.length === 0 ? (
            <p className="rounded-xl border p-4 text-sm text-muted-foreground">{t("controlCenter.search.empty")}</p>
          ) : (
            <ul className="divide-y rounded-xl border">
              {payload.results.map((hit) => (
                <li key={`${hit.category}:${hit.id}`} className="flex flex-col gap-1 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="font-medium">{hit.title}</div>
                    <div className="text-xs text-muted-foreground">{hit.subtitle}</div>
                  </div>
                  <div className="font-mono text-xs text-muted-foreground">
                    <span className="me-2 rounded bg-muted px-1.5 py-0.5">{hit.category}</span>
                    {hit.id}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
