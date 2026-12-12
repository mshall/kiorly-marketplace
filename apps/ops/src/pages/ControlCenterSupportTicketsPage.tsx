import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";

type Ticket = {
  id: string; subject: string; status: string; priority: string; market: string;
  ref?: string | null; note?: string | null; updatedAt: string;
};

export default function ControlCenterSupportTicketsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [subject, setSubject] = useState("");
  const [ref, setRef] = useState("");
  const q = useQuery({
    queryKey: ["cc-support-tickets"],
    queryFn: () => rawApi<Ticket[]>("GET", "/admin/internal/control-center/support-tickets"),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => rawApi("POST", "/admin/internal/control-center/support-tickets", { subject, ref: ref || undefined }),
    onSuccess: () => { setSubject(""); setRef(""); void qc.invalidateQueries({ queryKey: ["cc-support-tickets"] }); },
  });
  const patch = useMutation({
    mutationFn: (p: { id: string; status: string }) => rawApi("PATCH", `/admin/internal/control-center/support-tickets/${p.id}`, { status: p.status }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cc-support-tickets"] }),
  });
  const onSubmit = (e: FormEvent) => { e.preventDefault(); if (subject.trim().length >= 3) create.mutate(); };

  if (q.isLoading) return <LoadingState label={t("controlCenter.support.loading")} />;
  if (q.error) return <ErrorState error={q.error as Error} onRetry={() => void q.refetch()} />;

  return (
    <div className="space-y-4" data-testid="cc-support-page">
      <PageHeader title={t("controlCenter.support.title")} hint={t("controlCenter.support.hint")} />
      <form className="flex flex-wrap gap-2" onSubmit={onSubmit}>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t("controlCenter.support.subject")} className="min-h-11 min-w-[16rem] flex-1 rounded-lg border bg-background px-3 text-sm" data-testid="cc-support-subject" />
        <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t("controlCenter.support.ref")} className="min-h-11 w-48 rounded-lg border bg-background px-3 text-sm" data-testid="cc-support-ref" />
        <Button type="submit" disabled={create.isPending || subject.trim().length < 3} data-testid="cc-support-create">{t("controlCenter.support.create")}</Button>
      </form>
      <ul className="divide-y rounded-xl border">
        {(q.data ?? []).map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`cc-support-row-${row.id}`}>
            <span className="font-medium">{row.subject}</span>
            <span className="text-muted-foreground">{row.status} · {row.priority} · {row.market}</span>
            {row.ref ? <span className="text-xs text-muted-foreground">ref {row.ref}</span> : null}
            {row.status === "OPEN" || row.status === "IN_PROGRESS" ? (
              <Button size="sm" variant="outline" className="ms-auto" onClick={() => patch.mutate({ id: row.id, status: "RESOLVED" })}>{t("controlCenter.support.resolve")}</Button>
            ) : null}
          </li>
        ))}
      </ul>
      {(q.data ?? []).length === 0 ? <EmptyState title={t("controlCenter.support.empty")} /> : null}
    </div>
  );
}
