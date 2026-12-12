import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { rawApi } from "@/api/client";
import { LoadingState, ErrorState, EmptyState } from "@/components/states";

type Mapping = { current: string[]; proposed: string[]; notes: string[] };
type DirectoryRow = {
  source: string;
  id?: string;
  brand?: string;
  displayName?: string;
  workEmail?: string;
  passportSub?: string | null;
  roles: string[];
  mapping: Mapping;
};
type Preview = {
  evidence: string;
  generatedAt: string;
  directory: DirectoryRow[];
  signedIn: Array<{ source: string; passportSub: string; roles: string[]; mapping: Mapping; updatedAt?: string }>;
  policy: Record<string, string>;
};

/** Dry-run only: shows proposed Control Center role mapping. Passport grants stay founder-applied. */
export default function ControlCenterMigrationPage() {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["control-center-migration-preview"],
    queryFn: () => rawApi<Preview>("GET", "/admin/internal/control-center/migration-preview"),
    retry: false,
  });
  if (q.isLoading) return <LoadingState label={t("controlCenter.migration.loading")} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;
  if (!data) return <EmptyState title={t("controlCenter.migration.empty")} />;
  return (
    <div data-testid="control-center-migration">
      <PageHeader title={t("controlCenter.migration.title")} hint={t("controlCenter.migration.hint")} />
      <p className="mb-4 text-sm text-muted-foreground" data-testid="migration-evidence">{data.evidence}</p>
      <section className="mb-6 rounded-xl border p-4" aria-labelledby="migration-policy">
        <h2 id="migration-policy" className="mb-2 text-sm font-semibold">{t("controlCenter.migration.policy")}</h2>
        <ul className="list-inside list-disc text-sm text-muted-foreground">
          {Object.entries(data.policy).map(([k, v]) => <li key={k}><span className="font-medium text-foreground">{k}:</span> {v}</li>)}
        </ul>
      </section>
      <section className="mb-6" aria-labelledby="migration-directory">
        <h2 id="migration-directory" className="mb-2 text-sm font-semibold">{t("controlCenter.migration.directory", { n: data.directory.length })}</h2>
        {data.directory.length === 0 ? <p className="text-sm text-muted-foreground">{t("controlCenter.migration.none")}</p> : (
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="bg-muted/50 text-start"><tr>
                <th className="px-3 py-2 font-medium">{t("controlCenter.migration.colPerson")}</th>
                <th className="px-3 py-2 font-medium">{t("controlCenter.migration.colCurrent")}</th>
                <th className="px-3 py-2 font-medium">{t("controlCenter.migration.colProposed")}</th>
                <th className="px-3 py-2 font-medium">{t("controlCenter.migration.colNotes")}</th>
              </tr></thead>
              <tbody>
                {data.directory.map((r) => (
                  <tr key={r.id ?? `${r.workEmail}-${r.roles.join(",")}`} className="border-t align-top">
                    <td className="px-3 py-2"><div className="font-medium">{r.displayName ?? "—"}</div><div className="text-xs text-muted-foreground">{r.workEmail} · {r.brand}</div></td>
                    <td className="px-3 py-2 font-mono text-xs">{r.mapping.current.join(", ")}</td>
                    <td className="px-3 py-2 font-mono text-xs">{r.mapping.proposed.join(", ")}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{r.mapping.notes.join(" · ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section aria-labelledby="migration-signed-in">
        <h2 id="migration-signed-in" className="mb-2 text-sm font-semibold">{t("controlCenter.migration.signedIn", { n: data.signedIn.length })}</h2>
        {data.signedIn.length === 0 ? <p className="text-sm text-muted-foreground">{t("controlCenter.migration.none")}</p> : (
          <ul className="divide-y rounded-xl border text-sm">
            {data.signedIn.map((c) => (
              <li key={c.passportSub} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:justify-between">
                <span className="font-mono text-xs">{c.passportSub}</span>
                <span className="text-xs">{c.mapping.current.join(", ")} → <strong>{c.mapping.proposed.join(", ")}</strong></span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
