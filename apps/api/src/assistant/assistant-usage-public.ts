/**
 * Owner port for the Marketplace-owned AssistantUsageDaily counter (AH-C2 V22.5 CP-16a, owner map decision class A).
 * The table is owned by the MARKETPLACE zone; the shared assistant code reaches it only through this port and never through a Prisma delegate.
 * The implementation lives in the growth module (`growth/assistant-usage/assistant-usage.store.ts`) and is resolved lazily from the module graph, the same way the assistant resolves its policy.
 */
export type AssistantUsageRow = {
  day: Date;
  market: string;
  tokens: number;
  costMinor: number;
  conversations: number;
  breakerTripped: boolean;
};

export interface AssistantUsageStore {
  /** One market day, or null when no turn was recorded yet. */
  find(day: Date, market: string): Promise<AssistantUsageRow | null>;
  /** The most recent days of a market, newest first. */
  recent(market: string, take: number): Promise<AssistantUsageRow[]>;
  /** Create-or-add this turn's usage and return the row after the add (single atomic upsert). */
  add(o: { day: Date; market: string; tokens: number; costMinor: number; newConversation: boolean }): Promise<AssistantUsageRow>;
  /** Set the breaker flag of one market day. */
  setBreaker(day: Date, market: string, tripped: boolean): Promise<void>;
}

/** DI token of the owner port (a Symbol.for key, so the growth provider and the assistant resolve the same value without importing each other). */
export const ASSISTANT_USAGE_STORE = Symbol.for('kiorly.assistant.usage-store');
