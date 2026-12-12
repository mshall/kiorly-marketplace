import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { rawApi } from "@/api/client";
import { LoadingState, ErrorState, EmptyState } from "@/components/states";

type Me = {
  sub: string;
  roles: string[];
  productScopes?: string[];
  workspaces?: string[];
  flagConsole?: string | null;
  effectivePermissions?: Record<string, unknown>;
  roleInfo?: Array<{ role: string; brand: string; productScope?: string; department: string; stepUp?: boolean; deprecated?: boolean }>;
  stepUpFresh?: boolean;
};

/** Effective-permissions inspector — extends GET admin/internal/me. */
export default function ControlCenterEffectivePermissionsPage() {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["control-center-me"],
    queryFn: () => rawApi<Me>("GET", "/admin/internal/me"),
    retry: false,
  });
  if (q.isLoading) return <LoadingState label={t("controlCenter.permissions.loading")} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;
  if (!data) return <EmptyState title={t("controlCenter.permissions.empty")} />;
  const ep = data.effectivePermissions ?? {};
  return (
    <div data-testid="control-center-effective-permissions">
      <PageHeader title={t("controlCenter.permissions.title")} hint={t("controlCenter.permissions.hint")} />
      <section className="mb-4 rounded-xl border p-4" aria-labelledby="perm-identity">
        <h2 id="perm-identity" className="mb-2 text-sm font-semibold">{t("controlCenter.permissions.identity")}</h2>
        <p className="font-mono text-sm" data-testid="perm-sub">{data.sub}</p>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="perm-roles">{data.roles.join(", ")}</p>
        <p className="mt-1 text-sm" data-testid="perm-stepup">{t("controlCenter.permissions.stepUp", { state: data.stepUpFresh ? "fresh" : "stale" })}</p>
      </section>
      <section className="mb-4 rounded-xl border p-4" aria-labelledby="perm-scopes">
        <h2 id="perm-scopes" className="mb-2 text-sm font-semibold">{t("controlCenter.permissions.scopes")}</h2>
        <ul className="list-inside list-disc text-sm">
          <li data-testid="perm-workspaces">{t("controlCenter.permissions.workspaces")}: {(data.workspaces ?? []).join(", ") || "—"}</li>
          <li data-testid="perm-product-scopes">{t("controlCenter.permissions.productScopes")}: {(data.productScopes ?? []).join(", ") || "—"}</li>
          <li data-testid="perm-flag-console">{t("controlCenter.permissions.flagConsole")}: {data.flagConsole ?? "none"}</li>
        </ul>
      </section>
      <section className="mb-4 rounded-xl border p-4" aria-labelledby="perm-effective">
        <h2 id="perm-effective" className="mb-2 text-sm font-semibold">{t("controlCenter.permissions.effective")}</h2>
        <dl className="text-sm">
          {Object.entries(ep).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b py-2 last:border-0">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="font-mono" data-testid={`perm-ep-${k}`}>{Array.isArray(v) ? v.join(", ") : String(v)}</dd>
            </div>
          ))}
        </dl>
      </section>
      {data.roleInfo?.length ? (
        <section className="rounded-xl border p-4" aria-labelledby="perm-roleinfo">
          <h2 id="perm-roleinfo" className="mb-2 text-sm font-semibold">{t("controlCenter.permissions.roleInfo")}</h2>
          <ul className="space-y-2 text-sm">
            {data.roleInfo.map((r) => (
              <li key={r.role} className="rounded-lg border px-3 py-2" data-testid={`perm-role-${r.role}`}>
                <strong>{r.role}</strong> · {r.brand} · {r.productScope ?? "—"} · {r.department}
                {r.deprecated ? ` · ${t("controlCenter.permissions.deprecated")}` : ""}
                {r.stepUp ? ` · ${t("controlCenter.permissions.needsStepUp")}` : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}