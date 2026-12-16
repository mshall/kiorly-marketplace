import { FormEvent, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

type Membership = {
  id: string;
  insurerName: string;
  planName?: string | null;
  memberNumberLast4?: string | null;
  isPrimary: boolean;
  verificationStatus: string;
  coverage: { displayAsApproved: boolean; label: string };
  disclaimer: string;
};

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data?.message ?? res.statusText), { code: data?.code, status: res.status });
  return data as T;
}

/** Patient insurance profile (flag `kiorly.patient_insurance`). Coverage never implied from declaration alone. */
export default function InsuranceProfilePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [insurerName, setInsurerName] = useState("");
  const [memberNumber, setMemberNumber] = useState("");
  const list = useQuery({
    queryKey: ["me", "insurance"],
    queryFn: () => api<{ memberships: Membership[] }>("GET", "/me/insurance/memberships"),
    retry: false,
  });
  const add = useMutation({
    mutationFn: () => api<Membership>("POST", "/me/insurance/memberships", { insurerName, memberNumber, isPrimary: true }),
    onSuccess: () => {
      setInsurerName("");
      setMemberNumber("");
      void qc.invalidateQueries({ queryKey: ["me", "insurance"] });
    },
  });
  const end = useMutation({
    mutationFn: (id: string) => api("DELETE", `/me/insurance/memberships/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["me", "insurance"] }),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };

  const disabled = list.isError && (list.error as { code?: string })?.code === "FEATURE_DISABLED";

  return (
    <main className="mx-auto max-w-2xl px-4 py-8" data-testid="insurance-profile">
      <h1 className="text-2xl font-semibold">{t("insuranceProfile.title", { defaultValue: "My insurance" })}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {t("insuranceProfile.disclaimer", {
          defaultValue: "Adding a card records your declaration only. It is not coverage confirmation or payer approval.",
        })}
      </p>
      {disabled && (
        <p className="mt-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" data-testid="insurance-flag-off">
          {t("insuranceProfile.off", { defaultValue: "Insurance profile is not enabled yet." })}
        </p>
      )}
      {!disabled && (
        <>
          <ul className="mt-6 divide-y rounded-md border">
            {(list.data?.memberships ?? []).map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-sm" data-testid={`membership-${m.id}`}>
                <div>
                  <div className="font-medium">
                    {m.insurerName}
                    {m.isPrimary ? " · primary" : ""}
                  </div>
                  <div className="text-muted-foreground">
                    {m.planName ?? "—"} · •••• {m.memberNumberLast4 ?? "????"} · {m.coverage.label}
                  </div>
                </div>
                <button type="button" className="text-sm underline" onClick={() => end.mutate(m.id)}>
                  {t("insuranceProfile.end", { defaultValue: "End" })}
                </button>
              </li>
            ))}
          </ul>
          <form className="mt-6 space-y-3" onSubmit={onSubmit}>
            <label className="block text-sm">
              {t("insuranceProfile.insurer", { defaultValue: "Insurer" })}
              <input className="mt-1 w-full rounded border px-3 py-2" value={insurerName} onChange={(e) => setInsurerName(e.target.value)} required maxLength={120} />
            </label>
            <label className="block text-sm">
              {t("insuranceProfile.memberNumber", { defaultValue: "Member number" })}
              <input className="mt-1 w-full rounded border px-3 py-2" value={memberNumber} onChange={(e) => setMemberNumber(e.target.value)} maxLength={64} autoComplete="off" />
            </label>
            <button type="submit" className="rounded bg-primary px-4 py-2 text-sm text-primary-foreground" disabled={add.isPending}>
              {t("insuranceProfile.add", { defaultValue: "Add membership" })}
            </button>
          </form>
        </>
      )}
    </main>
  );
}
