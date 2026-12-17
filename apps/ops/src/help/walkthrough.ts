/** Optional walkthroughs: skip, resume, restart. State is per article and per device only; it carries no personal data and does nothing to the console. */
const KEY = "kx-help-walk:";
export interface WalkState { step: number; skipped: boolean; done: boolean }
const blank: WalkState = { step: 0, skipped: false, done: false };

export function readWalk(articleId: string, storage: Pick<Storage, "getItem"> = window.localStorage): WalkState {
  try { const raw = storage.getItem(KEY + articleId); return raw ? { ...blank, ...(JSON.parse(raw) as Partial<WalkState>) } : blank; } catch { return blank; }
}
export function writeWalk(articleId: string, s: WalkState, storage: Pick<Storage, "setItem"> = window.localStorage): void {
  try { storage.setItem(KEY + articleId, JSON.stringify(s)); } catch { /* storage unavailable: the walkthrough still works for this visit */ }
}
export const stepCount = (stepsText: string): number => stepsText.split("\n").filter((l) => /^\d+\.\s/.test(l)).length;
/** A walkthrough is offered only for an article whose feature is available now and that has numbered steps. */
export const walkthroughOffered = (state: string, steps: number): boolean => (state === "available" || state === "partial") && steps > 0;
