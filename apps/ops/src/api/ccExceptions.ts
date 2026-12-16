import { useQuery } from "@tanstack/react-query";
import { rawApi } from "./client";
import type { QueueId } from "./opsQueueBoard";

/** Executive exception feed (management by exception). Read only, advisory: nothing here assigns, closes, suppresses or acts. */
export type ExceptionSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
export interface ExceptionFeedItem {
  rank: number; queueId: QueueId; to: string; kind: string; severity: ExceptionSeverity; state: string;
  ownerGap: boolean; overdue: boolean; count: number; reasons: string[];
  nextAction: "ASSIGN_OWNER" | "OPEN_QUEUE" | "VERIFY_RESOLUTION"; automaticAction: false;
}
export interface ExceptionFeed {
  feed: string; generatedAt: string; status: "DISABLED" | "OK" | "DEGRADED"; simulation: boolean;
  items: ExceptionFeedItem[]; degraded: Array<{ queueId: QueueId; dataState: string; reason: string }>;
  totals: { open: number; critical: number; overdue: number; awaitingVerification: number; complete: boolean };
  limit: number; truncated: boolean; automaticActions: false;
}

export const EXCEPTION_FEED_PATH = "/admin/internal/control-center/exceptions/feed";

/** retry:false and no throw-through: a 403 (role without a feed) or a flag-OFF answer simply hides the list. */
export const useExceptionFeed = (limit = 5) =>
  useQuery({ queryKey: ["cc-exception-feed", limit], queryFn: () => rawApi<ExceptionFeed>("GET", `${EXCEPTION_FEED_PATH}?limit=${limit}`), retry: false, staleTime: 30_000, refetchOnWindowFocus: false });
