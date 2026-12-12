import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";

type Sim = { mode: string; deltaMrrMinor: number; estimatedCommissionMinor: number; notes: string[] };

export default function ControlCenterCommercialPage() {
  const { t } = useTranslation();
  const [currentMrrMinor, setCur] = useState("0");
  const [proposedMrrMinor, setNext] = useState("0");
  const [commissionBps, setBps] = useState("0");
  const [bookingsPerMonth, setBookings] = useState("0");
  const [result, setResult] = useState<Sim | null>(null);
  const run = useMutation({
    mutationFn: () => rawApi<Sim>("POST", "/admin/internal/control-center/commercial-simulate", {
      currentMrrMinor: Number(currentMrrMinor), proposedMrrMinor: Number(proposedMrrMinor),
      commissionBps: Number(commissionBps), bookingsPerMonth: Number(bookingsPerMonth),
    }),
    onSuccess: setResult,
  });
  const onSubmit = (e: FormEvent) => { e.preventDefault(); run.mutate(); };

  return (
    <div className="space-y-4" data-testid="cc-commercial-page">
      <PageHeader title={t("controlCenter.commercial.title")} hint={t("controlCenter.commercial.hint")} />
      <form className="grid max-w-xl gap-2" onSubmit={onSubmit}>
        <input value={currentMrrMinor} onChange={(e) => setCur(e.target.value)} placeholder={t("controlCenter.commercial.currentMrr")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" />
        <input value={proposedMrrMinor} onChange={(e) => setNext(e.target.value)} placeholder={t("controlCenter.commercial.proposedMrr")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" />
        <input value={commissionBps} onChange={(e) => setBps(e.target.value)} placeholder={t("controlCenter.commercial.bps")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" />
        <input value={bookingsPerMonth} onChange={(e) => setBookings(e.target.value)} placeholder={t("controlCenter.commercial.bookings")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" />
        <Button type="submit" disabled={run.isPending} data-testid="cc-commercial-run">{t("controlCenter.commercial.run")}</Button>
      </form>
      {result ? (
        <div className="rounded-xl border p-4 text-sm" data-testid="cc-commercial-result">
          <p className="font-semibold">{result.mode}</p>
          <p>Δ MRR (minor): {result.deltaMrrMinor}</p>
          <p>Est. commission (minor): {result.estimatedCommissionMinor}</p>
          <ul className="mt-2 list-disc ps-5 text-muted-foreground">{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      ) : null}
    </div>
  );
}
