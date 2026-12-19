/**
 * Caches and queued actions of the Family Health Hub.
 * Rule: nothing about a person outlives that person's authority. When the server says an authority changed (revoked, expired, narrowed, aged out),
 * every cached view of that person is dropped at once and every queued action for them is removed before it can be retried.
 */
import type { QueryClient } from "@tanstack/react-query";
import { FH_KEY, familyHubApi, type FamilyPermission } from "@/api/familyHub";

const QUEUE = "kx-fh-queue";
export interface QueuedFamilyAction { id: string; person: string; permission: FamilyPermission; stamp?: string; at: number; label?: string }

const read = (): QueuedFamilyAction[] => { try { const v = JSON.parse(localStorage.getItem(QUEUE) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
const write = (q: QueuedFamilyAction[]) => { try { if (q.length) localStorage.setItem(QUEUE, JSON.stringify(q.slice(-50))); else localStorage.removeItem(QUEUE); } catch { /* storage blocked: nothing is queued */ } };

export const queuedActions = () => read();
export function enqueueFamilyAction(a: Omit<QueuedFamilyAction, "at">, now = Date.now()) { write([...read().filter((x) => x.id !== a.id), { ...a, at: now }]); }
export function dropQueued(ids: readonly string[]) { write(read().filter((x) => !ids.includes(x.id))); }
export function dropQueuedFor(person: string) { write(read().filter((x) => x.person !== person)); }

/** Drop every cached view of one person (or of all people). Query data, the selected-person memory and any queued action for them. */
export function clearFamilyCaches(qc: QueryClient, person?: string) {
  qc.removeQueries({ queryKey: [FH_KEY] });
  if (person) dropQueuedFor(person);
  else write([]);
  try { if (!person || sessionStorage.getItem("kx-fh-subject") === person) sessionStorage.removeItem("kx-fh-subject"); } catch { /* */ }
}

/**
 * Re-check what is queued (and optionally one open file) against current authority. Denied actions are removed and their person's caches cleared.
 * Returns the people whose authority changed, so a screen can close what it had open and tell the user once, in plain words.
 */
export async function recheckFamilyQueue(qc: QueryClient, open?: { person: string; stamp?: string }): Promise<{ changed: string[]; remaining: number }> {
  const queued = read();
  const actions = [...queued.map((q) => ({ id: q.id, person: q.person, permission: q.permission, stamp: q.stamp })), ...(open ? [{ id: "open-file", person: open.person, permission: "VIEW", stamp: open.stamp }] : [])];
  if (!actions.length) return { changed: [], remaining: 0 };
  const { results } = await familyHubApi.recheck(actions);
  const denied = results.filter((r) => !r.allowed && r.clearCaches);
  const people = [...new Set(denied.map((r) => actions.find((a) => a.id === r.id)!.person))];
  dropQueued(denied.map((r) => r.id));
  for (const p of people) clearFamilyCaches(qc, p);
  return { changed: people, remaining: read().length };
}
