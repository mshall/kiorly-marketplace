import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";

type Ticket = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  market: string;
  productScope?: string;
  organizationId?: string | null;
  tenantId?: string | null;
  ref?: string | null;
  note?: string | null;
  updatedAt: string;
  dueAt?: string;
  ageBucket?: "fresh" | "aging" | "stale" | "critical";
  freeTextWarnings?: string[];
};

type MeShell = { productScopes?: string[]; ticketProductScopes?: string[] };

/** Mirror API heuristics for UX gate — server still hard-blocks (R-11). Not PHI detection. */
function subjectLooksSensitive(subject: string): boolean {
  const blob = subject;
  return (
    /\b\d{10,}\b/.test(blob) ||
    /\+20\d{8,}/.test(blob) ||
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(blob) ||
    /\b(MRN|diagnosis|prescription|lab result|radiology|تشخيص|روشته)\b/i.test(blob)
  );
}

export default function ControlCenterSupportTicketsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [subject, setSubject] = useState("");
  const [ref, setRef] = useState("");
  const [productScope, setProductScope] = useState("");
  const me = useQuery({
    queryKey: ["cc-me-shell"],
    queryFn: () => rawApi<MeShell>("GET", "/admin/internal/me"),
    retry: false,
    staleTime: 60_000,
  });
  const allowedScopes = me.data?.ticketProductScopes?.length
    ? me.data.ticketProductScopes
    : me.data?.productScopes?.length
      ? me.data.productScopes
      : ["marketplace"];
  const effectiveScope = productScope || (allowedScopes.length === 1 ? allowedScopes[0]! : "");
  const subjectBlocked = subjectLooksSensitive(subject);
  const q = useQuery({
    queryKey: ["cc-support-tickets"],
    queryFn: () => rawApi<Ticket[]>("GET", "/admin/internal/control-center/support-tickets"),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () =>
      rawApi("POST", "/admin/internal/control-center/support-tickets", {
        subject,
        ref: ref || undefined,
        productScope: effectiveScope || undefined,
      }),
    onSuccess: () => {
      setSubject("");
      setRef("");
      void qc.invalidateQueries({ queryKey: ["cc-support-tickets"] });
    },
  });
  const patch = useMutation({
    mutationFn: (p: { id: string; status: string }) =>
      rawApi("PATCH", `/admin/internal/control-center/support-tickets/${p.id}`, { status: p.status }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cc-support-tickets"] }),
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (subjectBlocked) return;
    if (subject.trim().length >= 3 && effectiveScope) create.mutate();
  };

  if (q.isLoading) return <LoadingState label={t("controlCenter.support.loading")} />;
  if (q.error) return <ErrorState error={q.error as Error} onRetry={() => void q.refetch()} />;

  return (
    <div className="space-y-4" data-testid="cc-support-page">
      <PageHeader title={t("controlCenter.support.title")} hint={t("controlCenter.support.hint")} />
      <p className="text-xs text-muted-foreground" data-testid="cc-support-phi-warn">
        {t("controlCenter.support.freeTextWarn")}
      </p>
      <form className="flex flex-wrap gap-2" onSubmit={onSubmit}>
        <input aria-label={t("controlCenter.support.subject")}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={t("controlCenter.support.subject")}
          className="min-h-11 min-w-[16rem] flex-1 rounded-lg border bg-background px-3 text-sm"
          data-testid="cc-support-subject"
        />
        <input aria-label={t("controlCenter.support.ref")}
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          placeholder={t("controlCenter.support.ref")}
          className="min-h-11 w-48 rounded-lg border bg-background px-3 text-sm"
          data-testid="cc-support-ref"
        />
        <select aria-label={t("controlCenter.support.productScope")}
          value={effectiveScope}
          onChange={(e) => setProductScope(e.target.value)}
          className="min-h-11 rounded-lg border bg-background px-3 text-sm"
          data-testid="cc-support-product-scope"
          disabled={allowedScopes.length === 1}
        >
          {allowedScopes.length > 1 ? (
            <option value="">{t("controlCenter.support.productScope")}</option>
          ) : null}
          {allowedScopes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <Button
          type="submit"
          disabled={create.isPending || subject.trim().length < 3 || !effectiveScope || subjectBlocked}
          data-testid="cc-support-create"
        >
          {t("controlCenter.support.create")}
        </Button>
      </form>
      {subjectBlocked ? (
        <p className="text-xs text-destructive" data-testid="cc-support-create-blocked">
          {t("controlCenter.support.freeTextBlocked")}
        </p>
      ) : null}
      {create.isError ? (
        <p className="text-xs text-destructive" data-testid="cc-support-create-error">
          {(create.error as Error)?.message || t("controlCenter.support.freeTextBlocked")}
        </p>
      ) : null}
      <ul className="divide-y rounded-xl border">
        {(q.data ?? []).map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`cc-support-row-${row.id}`}>
            <span className="font-medium">{row.subject}</span>
            <span className="text-muted-foreground">
              {row.status} · {row.priority} · {row.market} · {row.productScope ?? "—"}
              {row.ageBucket ? ` · ${t(`controlCenter.support.age.${row.ageBucket}`)}` : ""}
            </span>
            {row.ref ? <span className="text-xs text-muted-foreground">ref {row.ref}</span> : null}
            {row.status === "OPEN" || row.status === "IN_PROGRESS" ? (
              <Button disabled={patch.isPending}
                size="sm"
                variant="outline"
                className="ms-auto"
                onClick={() => patch.mutate({ id: row.id, status: "RESOLVED" })}
              >
                {t("controlCenter.support.resolve")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {(q.data ?? []).length === 0 ? <EmptyState title={t("controlCenter.support.empty")} /> : null}
    </div>
  );
}
