import { useQuery } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Operations Center queue board: counts, owners and SLA badges of existing domain queues. Read only; every decision stays on the queue's own page. */
export type QueueId = "partners" | "leads" | "flags" | "outbox" | "safety" | "labHolds" | "support" | "resolution" | "identity";
export type Workspace = "global" | "marketplace" | "business";
export type SlaState = "BREACHED" | "AT_RISK" | "ON_TRACK" | "NO_SLA";
export interface BoardItem {
  id: QueueId; to: string; workspace: Workspace; state: "ok" | "unavailable" | "disabled";
  count: number | null; oldestAt: string | null; owner: { mine: number; unassigned: number } | null;
  sla: { state: SlaState; breached: number; atRisk: number; nextDueAt: string | null };
  highPriority?: number; marketFilter: "applied" | "not_supported" | null;
}
export interface Board {
  generatedAt: string;
  totals: { open: number; breached: number; atRisk: number; mine: number; unassigned: number; unavailable: number };
  items: BoardItem[];
}
export interface BoardFilters { workspace?: Workspace; owner?: "mine" | "unassigned"; sla?: "breached" | "at_risk"; market?: string }

export const boardQuery = (f: BoardFilters): string => {
  const p = new URLSearchParams();
  for (const k of ["workspace", "owner", "sla", "market"] as const) if (f[k]) p.set(k, f[k] as string);
  const s = p.toString();
  return `/admin/internal/control-center/queue-board${s ? `?${s}` : ""}`;
};

export const useQueueBoard = (f: BoardFilters) =>
  useQuery({ queryKey: ["queue-board", f], queryFn: () => rawApi<Board>("GET", boardQuery(f)), retry: false, staleTime: 30_000, refetchOnWindowFocus: false });

export const useAllowedMarkets = () =>
  useQuery({ queryKey: ["cc-markets"], queryFn: () => rawApi<{ allowedMarkets: string[] }>("GET", "/admin/internal/control-center/markets"), retry: false, staleTime: 300_000 });
