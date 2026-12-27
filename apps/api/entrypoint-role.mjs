/**
 * KIORLY_SERVICE_ROLE -> server entry file, for docker-entrypoint.mjs. Fail closed: only the roles listed below boot; any other value (admin, provider, a typo)
 * is refused so a mis-set or new role can never silently start the monolith (G06 root cause, Admin separation, 27 Dec 2026). Dockerfile.service refuses the same roles at build time.
 * Allowed set (behaviour unchanged): unset/empty and `platform`/`all` -> main.js (main.ts runs runService("marketplace") since #465); `marketplace` -> main-marketplace.js.
 */
export const ENTRY_BY_ROLE = Object.freeze({
  "": "main.js",
  platform: "main.js",
  all: "main.js",
  marketplace: "main-marketplace.js",
});

/** @returns {{ ok: true, role: string, entry: string } | { ok: false, role: string, message: string }} Never reads or prints any other env value. */
export function resolveServiceEntry(env) {
  const role = (env.KIORLY_SERVICE_ROLE ?? "").trim().toLowerCase();
  if (Object.hasOwn(ENTRY_BY_ROLE, role)) return { ok: true, role, entry: ENTRY_BY_ROLE[role] };
  const allowed = Object.keys(ENTRY_BY_ROLE).filter(Boolean).join(", ");
  return { ok: false, role, message: `KIORLY_SERVICE_ROLE="${role}" has no entry point in this image (allowed: unset, ${allowed}); refusing to fall back to the monolith` };
}
