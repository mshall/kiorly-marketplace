import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";

type Grant = {
  id: string; granteeSub: string; grantedRoles: string[]; reason: string;
  expiresAt: string; revokedAt?: string | null; createdAt: string;
};

export default function ControlCenterJitPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [granteeSub, setGrantee] = useState("");
  const [roles, setRoles] = useState("ops_admin");
  const [reason, setReason] = useState("");
  const q = useQuery({
    queryKey: ["cc-jit"],
    queryFn: () => rawApi<Grant[]>("GET", "/admin/internal/control-center/jit"),
    retry: false,
  });
  const grant = useMutation({
    mutationFn: () => rawApi("POST", "/admin/internal/control-center/jit", {
      granteeSub, roles: roles.split(",").map((s) => s.trim()).filter(Boolean), reason, ttlMinutes: 60,
    }),
    onSuccess: () => { setGrantee(""); setReason(""); void qc.invalidateQueries({ queryKey: ["cc-jit"] }); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => rawApi("POST", `/admin/internal/control-center/jit/${id}/revoke`, { reason: "revoked from Control Center" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cc-jit"] }),
  });
  const onSubmit = (e: FormEvent) => { e.preventDefault(); if (granteeSub && reason.length >= 3) grant.mutate(); };

  if (q.isLoading) return <LoadingState label={t("controlCenter.jit.loading")} />;
  if (q.error) return <ErrorState error={q.error as Error} onRetry={() => void q.refetch()} />;

  return (
    <div className="space-y-4" data-testid="cc-jit-page">
      <PageHeader title={t("controlCenter.jit.title")} hint={t("controlCenter.jit.hint")} />
      <form className="flex flex-col gap-2 md:flex-row" onSubmit={onSubmit}>
        <input value={granteeSub} onChange={(e) => setGrantee(e.target.value)} placeholder={t("controlCenter.jit.grantee")} className="min-h-11 flex-1 rounded-lg border bg-background px-3 text-sm" data-testid="cc-jit-grantee" />
        <input value={roles} onChange={(e) => setRoles(e.target.value)} placeholder={t("controlCenter.jit.roles")} className="min-h-11 flex-1 rounded-lg border bg-background px-3 text-sm" data-testid="cc-jit-roles" />
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("controlCenter.jit.reason")} className="min-h-11 flex-1 rounded-lg border bg-background px-3 text-sm" data-testid="cc-jit-reason" />
        <Button type="submit" disabled={grant.isPending || reason.length < 3} data-testid="cc-jit-grant">{t("controlCenter.jit.grant")}</Button>
      </form>
      <ul className="divide-y rounded-xl border">
        {(q.data ?? []).map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
            <span className="font-mono text-xs">{row.granteeSub}</span>
            <span>{row.grantedRoles.join(", ")}</span>
            <span className="text-muted-foreground">{row.revokedAt ? "revoked" : `expires ${new Date(row.expiresAt).toLocaleString()}`}</span>
            {!row.revokedAt ? <Button size="sm" variant="outline" className="ms-auto" onClick={() => revoke.mutate(row.id)}>{t("controlCenter.jit.revoke")}</Button> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
