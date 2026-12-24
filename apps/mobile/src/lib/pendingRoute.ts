// A deep link that needs the existing sign-in (appointment management) is held here and replayed once the session exists. Never persisted, never contains a token.
// One pending-route store per app (`@kiorly/deep-links`); the old function names stay so callers and tests are unchanged.
import { createPendingRouteStore } from "@kiorly/deep-links";

const store = createPendingRouteStore();
export const setPendingRoute = (route: string | null) => { store.set(route); };
export const takePendingRoute = (): string | null => store.take();
export const peekPendingRoute = (): string | null => store.peek();
