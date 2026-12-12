import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/api/errors";
import { useJoinWaitlist, useWaitlist } from "@/api/services";

/** Slice C: a patient who already holds a booking can ask to be offered an EARLIER time. The booking stays exactly as it is until the Clinic accepts the move. */
export function EarlierSlotWatch({ bookingId, providerId, typeId, startsAt }: { bookingId: string; providerId: string; typeId: string; startsAt: string }) {
  const { t } = useTranslation();
  const [upcoming] = useState(() => new Date(startsAt).getTime() > Date.now());
  const list = useWaitlist(true);
  const join = useJoinWaitlist();
  const watching = list.data?.some((e) => (e as { replacesBookingId?: string | null }).replacesBookingId === bookingId && ["WAITING", "OFFERED"].includes(e.status));
  if (!upcoming) return null;
  if (watching) return <p className="flex items-center gap-2 text-sm" data-testid="earlier-watching"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />{t("waitlist.earlier.joined")}</p>;
  const go = () => join.mutate({ providerId, typeId, replacesBookingId: bookingId }, {
    onError: (e) => toast.error(e instanceof ApiError && e.code === "SLOTS_AVAILABLE" ? t("waitlist.earlier.open") : t("waitlist.earlier.failed")),
  });
  return <Button variant="outline" onClick={go} disabled={join.isPending} data-testid="earlier-watch">{t("waitlist.earlier.button")}</Button>;
}
