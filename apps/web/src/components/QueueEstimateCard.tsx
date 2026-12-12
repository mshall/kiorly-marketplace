import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";

type Estimate =
  | { available: false; reason?: string }
  | { available: true; aheadCount: number; rangeMinutes: { low: number; high: number } | null; uncertain: boolean; contactClinic: boolean; computedAtCairo: string; reason: string | null };

/** Slice C (CM12): my own place in the queue on the day of the visit. Anonymous (a count and minutes), a range never a promise, stamped with the Cairo time it was computed. Hidden while the clinic's flag is off. */
export function QueueEstimateCard({ bookingId, active }: { bookingId: string; active: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["queue-estimate", bookingId], enabled: active, refetchInterval: 60_000, retry: false,
    queryFn: async (): Promise<Estimate> => {
      const r = await fetch(`/api/v1/bookings/${encodeURIComponent(bookingId)}/queue-estimate`, { credentials: "include" });
      if (!r.ok) return { available: false };
      return (await r.json()) as Estimate;
    },
  });
  const e = q.data;
  if (!e || !e.available) return null;
  return (
    <div role="status" className="flex gap-3 rounded-xl border border-ocean/30 bg-ocean-soft p-4" data-testid="queue-estimate">
      <Clock className="mt-0.5 h-5 w-5 shrink-0 text-ocean" aria-hidden="true" />
      <div className="space-y-1 text-sm">
        <p className="font-semibold">{t("appointment.queue.title")}</p>
        <p>{t("appointment.queue.ahead", { count: e.aheadCount })}</p>
        {e.rangeMinutes && !e.uncertain
          ? <p data-testid="queue-range">{t("appointment.queue.range", { low: e.rangeMinutes.low, high: e.rangeMinutes.high })}</p>
          : <p data-testid="queue-uncertain">{t("appointment.queue.uncertain")}</p>}
        <p className="text-muted-foreground">{t("appointment.queue.asOf", { time: e.computedAtCairo })}</p>
      </div>
    </div>
  );
}
