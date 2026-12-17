import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { rawApi } from "@/api/client";
import { useAuth } from "@/auth/AuthProvider";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";

/** Allow-list mirrors API JIT_ALLOW_ROLES (product supers only). */
const JIT_ROLE_OPTIONS = ["marketplace_super_admin", "business_super_admin"] as const;

type JitStatus =
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "ACTIVE"
  | "EXPIRED"
  | "REVOKED"
  | "REJECTED"
  | "CANCELLED";

type Grant = {
  id: string;
  granteeSub: string;
  requestedBy?: string | null;
  grantedRoles: string[];
  requestedRoles?: string[];
  reason: string;
  status: string;
  effectiveStatus?: JitStatus;
  expiresAt: string;
  revokedAt?: string | null;
  createdAt: string;
};

function statusOf(row: Grant): JitStatus {
  return (row.effectiveStatus ?? row.status) as JitStatus;
}

function rolesOf(row: Grant): string {
  const active = row.grantedRoles?.filter(Boolean) ?? [];
  if (active.length) return active.join(", ");
  return (row.requestedRoles ?? []).join(", ");
}

export default function ControlCenterJitPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const me = user?.sub ?? "";
  const [granteeSub, setGrantee] = useState("");
  const [role, setRole] = useState<(typeof JIT_ROLE_OPTIONS)[number]>("marketplace_super_admin");
  const [reason, setReason] = useState("");
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["cc-jit"],
    queryFn: () => rawApi<Grant[]>("GET", "/admin/internal/control-center/jit"),
    retry: false,
  });

  const invalidate = () => void qc.invalidateQueries({ queryKey: ["cc-jit"] });

  const request = useMutation({
    mutationFn: () =>
      rawApi("POST", "/admin/internal/control-center/jit/requests", {
        granteeSub: granteeSub.trim(),
        roles: [role],
        reason: reason.trim(),
        ttlMinutes: 60,
        scope: { product: role.startsWith("business_") ? "business" : "marketplace", market: "EG" },
      }),
    onSuccess: () => {
      setGrantee("");
      setReason("");
      toast.success(t("controlCenter.jit.requestOk"));
      invalidate();
    },
    onError: (e: unknown) => toast.error((e as { message?: string })?.message ?? t("controlCenter.jit.actionFailed")),
  });

  const act = useMutation({
    mutationFn: async (v: { id: string; action: "approve" | "reject" | "cancel" | "activate" | "revoke"; note?: string }) => {
      const path =
        v.action === "approve" ? `/admin/internal/control-center/jit/${v.id}/approve`
        : v.action === "reject" ? `/admin/internal/control-center/jit/${v.id}/reject`
        : v.action === "cancel" ? `/admin/internal/control-center/jit/${v.id}/cancel`
        : v.action === "activate" ? `/admin/internal/control-center/jit/${v.id}/activate`
        : `/admin/internal/control-center/jit/${v.id}/revoke`;
      const body =
        v.action === "reject" ? { note: v.note ?? "" }
        : v.action === "revoke" ? { reason: v.note ?? t("controlCenter.jit.revokeDefaultReason") }
        : v.action === "approve" ? { note: v.note ?? "" }
        : undefined;
      return rawApi("POST", path, body);
    },
    onMutate: (v) => setBusy(`${v.id}:${v.action}`),
    onSettled: () => setBusy(null),
    onSuccess: (_d, v) => {
      toast.success(t(`controlCenter.jit.${v.action}Ok`));
      invalidate();
    },
    onError: (e: unknown) => toast.error((e as { message?: string })?.message ?? t("controlCenter.jit.actionFailed")),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!granteeSub.trim() || reason.trim().length < 10) return;
    request.mutate();
  };

  if (q.isLoading) return <LoadingState label={t("controlCenter.jit.loading")} />;
  if (q.error) return <ErrorState error={q.error as Error} onRetry={() => void q.refetch()} />;

  const rows = q.data ?? [];

  return (
    <div className="space-y-4" data-testid="cc-jit-page">
      <PageHeader title={t("controlCenter.jit.title")} hint={t("controlCenter.jit.hint")} />

      <form className="flex flex-col gap-2 md:flex-row md:flex-wrap" onSubmit={onSubmit}>
        <input aria-label={t("controlCenter.jit.grantee")}
          value={granteeSub}
          onChange={(e) => setGrantee(e.target.value)}
          placeholder={t("controlCenter.jit.grantee")}
          className="min-h-11 flex-1 rounded-lg border bg-background px-3 text-sm"
          data-testid="cc-jit-grantee"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as (typeof JIT_ROLE_OPTIONS)[number])}
          className="min-h-11 rounded-lg border bg-background px-3 text-sm"
          data-testid="cc-jit-roles"
          aria-label={t("controlCenter.jit.roles")}
        >
          {JIT_ROLE_OPTIONS.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
        <input aria-label={t("controlCenter.jit.reason")}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t("controlCenter.jit.reason")}
          className="min-h-11 flex-[2] rounded-lg border bg-background px-3 text-sm"
          data-testid="cc-jit-reason"
        />
        <Button
          type="submit"
          disabled={request.isPending || !granteeSub.trim() || reason.trim().length < 10}
          data-testid="cc-jit-request"
        >
          {t("controlCenter.jit.request")}
        </Button>
      </form>

      {rows.length === 0 ? (
        <EmptyState title={t("controlCenter.jit.empty")} />
      ) : (
        <ul className="divide-y rounded-xl border">
          {rows.map((row) => {
            const st = statusOf(row);
            const isGrantee = !!me && me === row.granteeSub;
            const isRequester = !!me && me === (row.requestedBy ?? "");
            const pending = st === "PENDING_APPROVAL";
            const approved = st === "APPROVED";
            const open = pending || approved || st === "ACTIVE";
            const canApproveReject = pending && !isGrantee && !isRequester;
            const canActivate = approved && isGrantee;
            const canCancel = (pending || approved) && (isGrantee || isRequester);
            const canRevoke = open && st === "ACTIVE";
            const rejectNote = rejectNotes[row.id] ?? "";

            return (
              <li
                key={row.id}
                className="flex flex-col gap-2 px-3 py-3 text-sm sm:flex-row sm:flex-wrap sm:items-center"
                data-testid={`cc-jit-row-${row.id}`}
              >
                <span className="font-mono text-xs">{row.granteeSub}</span>
                <span data-testid="cc-jit-row-roles">{rolesOf(row)}</span>
                <span
                  className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium"
                  data-testid="cc-jit-status"
                >
                  {t(`controlCenter.jit.status.${st}`, { defaultValue: st })}
                </span>
                <span className="text-muted-foreground">
                  {st === "ACTIVE"
                    ? t("controlCenter.jit.expires", { when: new Date(row.expiresAt).toLocaleString() })
                    : row.reason}
                </span>
                <div className="ms-auto flex flex-wrap items-center gap-2">
                  {canApproveReject ? (
                    <>
                      <Button
                        size="sm"
                        disabled={busy === `${row.id}:approve`}
                        data-testid="cc-jit-approve"
                        onClick={() => act.mutate({ id: row.id, action: "approve" })}
                      >
                        {t("controlCenter.jit.approve")}
                      </Button>
                      <input aria-label={t("controlCenter.jit.rejectNote")}
                        value={rejectNote}
                        onChange={(e) => setRejectNotes((m) => ({ ...m, [row.id]: e.target.value }))}
                        placeholder={t("controlCenter.jit.rejectNote")}
                        className="min-h-9 w-40 rounded-lg border bg-background px-2 text-xs"
                        data-testid="cc-jit-reject-note"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === `${row.id}:reject` || rejectNote.trim().length < 3}
                        data-testid="cc-jit-reject"
                        onClick={() => act.mutate({ id: row.id, action: "reject", note: rejectNote.trim() })}
                      >
                        {t("controlCenter.jit.reject")}
                      </Button>
                    </>
                  ) : null}
                  {canActivate ? (
                    <Button
                      size="sm"
                      disabled={busy === `${row.id}:activate`}
                      data-testid="cc-jit-activate"
                      onClick={() => act.mutate({ id: row.id, action: "activate" })}
                    >
                      {t("controlCenter.jit.activate")}
                    </Button>
                  ) : null}
                  {canCancel ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === `${row.id}:cancel`}
                      data-testid="cc-jit-cancel"
                      onClick={() => act.mutate({ id: row.id, action: "cancel" })}
                    >
                      {t("controlCenter.jit.cancel")}
                    </Button>
                  ) : null}
                  {canRevoke ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === `${row.id}:revoke`}
                      data-testid="cc-jit-revoke"
                      onClick={() => act.mutate({ id: row.id, action: "revoke" })}
                    >
                      {t("controlCenter.jit.revoke")}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
