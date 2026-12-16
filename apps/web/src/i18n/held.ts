import { useSyncExternalStore } from "react";

/**
 * Held (T3, NEEDS_NATIVE_REVIEW) text in French or Spanish is never shown: the person reads the approved source instead and the page says so in their
 * own language. This store records, per page (pathname), that approved-source text was used in place of a held key, so that
 *   - the layout shows the localized notice (`HeldNotice`), and
 *   - an action that needs comprehension of that text (confirm a booking, pay a deposit, delete the account, grant a consent) is held until the person
 *     switches to the approved language (`useComprehensionHold`).
 * Marking happens while rendering, so notification is deferred to a microtask; the snapshot is a plain number so React never sees a tearing value.
 */
const pages = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
let scheduled = false;

const here = () => (typeof window === "undefined" ? "" : window.location.pathname);

export function markHeldUsed(path: string = here()): void {
  if (pages.get(path)) return;
  pages.set(path, 1);
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => { scheduled = false; version += 1; listeners.forEach((f) => f()); });
}

export function heldUsedOn(path: string = here()): boolean { return pages.get(path) === 1; }
/** Test seam: forget what was recorded. */
export function resetHeld(): void { pages.clear(); version += 1; listeners.forEach((f) => f()); }

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** True while the CURRENT page shows approved-source text in place of a held key. Re-renders when it becomes true. */
export function useHeldContent(): boolean {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return heldUsedOn();
}

/**
 * Gate for a button that commits the person to something they must be able to read (confirm a booking, pay a deposit, delete the account, share a
 * record). `held` is true when the page uses approved-source text in place of a held key AND the person is reading fr or es; the caller disables the
 * action and shows `HeldNotice`'s explanation. In ar and en it is always false.
 */
export function useComprehensionHold(language: string): boolean {
  const used = useHeldContent();
  return used && (language === "fr" || language === "es");
}
