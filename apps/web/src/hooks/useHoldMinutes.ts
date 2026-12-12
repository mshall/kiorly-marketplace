import { useQuery } from "@tanstack/react-query";

/** Slice C: the length of a slot hold as the server reports it (the Clinic's own clock), so patient copy never hard-codes five minutes. Falls back to 5 while loading or when the call fails. */
export const DEFAULT_HOLD_MINUTES = 5;

export function useHoldMinutes(): number {
  const q = useQuery({
    queryKey: ["booking-policy"],
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: async () => {
      const r = await fetch("/api/v1/booking-policy");
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { holdMinutes?: number };
      return Number.isFinite(j.holdMinutes) && (j.holdMinutes as number) >= 1 ? (j.holdMinutes as number) : DEFAULT_HOLD_MINUTES;
    },
  });
  return q.data ?? DEFAULT_HOLD_MINUTES;
}

/** "5 minutes" / "خمس دقائق"-style phrase with correct Arabic number agreement (2 دقيقتين, 3 to 10 دقائق, 11 and over دقيقة). */
export function formatMinutes(n: number, lang: string): string {
  if (!lang.startsWith("ar")) return n === 1 ? "1 minute" : `${n} minutes`;
  if (n === 1) return "دقيقة واحدة";
  if (n === 2) return "دقيقتين";
  if (n >= 3 && n <= 10) return `${n} دقائق`;
  return `${n} دقيقة`;
}
