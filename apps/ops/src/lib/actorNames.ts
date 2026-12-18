import { toCsv } from "@/lib/format";
import type { FlagAudit } from "@/api/types";

// Audit screens show who acted by display name. The stored audit rows keep the immutable principal id; the name is resolved at read time.
export type ActorKind = "PERSON" | "SYSTEM" | "UNKNOWN";
export interface ActorName { id: string; displayName: string; kind: ActorKind }
export type ActorNames = ReadonlyMap<string, ActorName>;

/** What to show for an actor id: the person's name, 'System' for machine actors, else the id itself (the person no longer exists or is not in the directory). */
export function actorLabel(names: ActorNames | undefined, id: string | null | undefined, systemLabel: string): string {
  const raw = (id ?? "").trim();
  if (!raw) return systemLabel;
  const a = names?.get(raw);
  if (!a) return raw;
  return a.kind === "SYSTEM" ? systemLabel : a.displayName;
}
/** True when the label differs from the id, so the id is worth showing as the secondary value. */
export const showsId = (names: ActorNames | undefined, id: string | null | undefined, systemLabel: string): boolean => !!id && actorLabel(names, id, systemLabel) !== id;

export const uniqueIds = (ids: ReadonlyArray<string | null | undefined>): string[] => [...new Set(ids.map((i) => (i ?? "").trim()).filter(Boolean))].sort();

/** Audit export for auditors: the name AND the stable id in separate columns. Cells are quoted and guarded against spreadsheet formulas (lib/format toCsv). */
export function auditCsv(rows: readonly FlagAudit[], names: ActorNames | undefined, systemLabel: string): string {
  const head = ["createdAt", "flagKey", "event", "scope", "scopeId", "oldValue", "newValue", "actorName", "actorId", "reason", "ticket", "expiresAt", "emergency"];
  const body = rows.map((r) => [r.createdAt, r.flagKey, r.event ?? "", r.scope ?? "", r.scopeId ?? "", r.oldValue ?? "", r.newValue ?? "", actorLabel(names, r.actor, systemLabel), r.actor ?? "", r.reason ?? "", r.ticket ?? "", r.expiresAt ?? "", String(!!r.emergency)]);
  return toCsv([head, ...body]);
}
