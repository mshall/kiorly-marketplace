/**
 * KIORLY_SERVICE_ROLE -> server entry file, for docker-entrypoint.mjs. Fail closed: only the roles listed below boot; any other value (admin, provider, a typo)
 * is refused so a mis-set or new role can never silently start the monolith (G06 root cause, Admin separation, 27 Dec 2026). Dockerfile.service refuses the same roles at build time.
 * Allowed set: unset/empty and `platform`/`all` -> main.js (main.ts runs runService("marketplace") since #465); `marketplace` -> main-marketplace.js;
 * `control-plane` -> main-control-plane.js (Q-794 slice 2: the snapshot-only owner process on its own Nest root, not the marketplace app).
 */
export const ENTRY_BY_ROLE = Object.freeze({
  "": "main.js",
  platform: "main.js",
  all: "main.js",
  marketplace: "main-marketplace.js",
  "control-plane": "main-control-plane.js",
});

/**
 * Roles that are registered but have no composition yet (Admin Control Center separation, step E3): they resolve to a distinct entry name that must NOT exist in ENTRY_BY_ROLE
 * until its main-<role>.js is built, and they stay refused (pending) meanwhile. When the composition lands, move the role to ENTRY_BY_ROLE in the same PR.
 */
export const PENDING_ROLES = Object.freeze({ admin: "main-admin.js" });

/** @returns {{ ok: true, role: string, entry: string } | { ok: false, role: string, message: string, pending?: true }} Never reads or prints any other env value. */
export function resolveServiceEntry(env) {
  const role = (env.KIORLY_SERVICE_ROLE ?? "").trim().toLowerCase();
  if (Object.hasOwn(ENTRY_BY_ROLE, role)) return { ok: true, role, entry: ENTRY_BY_ROLE[role] };
  const allowed = Object.keys(ENTRY_BY_ROLE).filter(Boolean).join(", ");
  if (Object.hasOwn(PENDING_ROLES, role)) {
    return { ok: false, role, pending: true, message: `KIORLY_SERVICE_ROLE="${role}": the ${role} role is registered but not yet composed (${PENDING_ROLES[role]} is not built in this image; allowed now: unset, ${allowed}); refusing to start, and never falling back to the monolith` };
  }
  return { ok: false, role, message: `KIORLY_SERVICE_ROLE="${role}" has no entry point in this image (allowed: unset, ${allowed}); refusing to fall back to the monolith` };
}
