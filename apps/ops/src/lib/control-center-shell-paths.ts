/**
 * Ops routes whose APIs sit under `admin/internal/*` (R-13 shell kill).
 * Product `admin/bookings` / providers / flags / Pay stay visible when CONTROL_CENTER_ENABLED=false.
 */
const CC_SHELL_PREFIXES = [
  "/control-center",
  "/executive",
  "/queues",
  "/staff",
  "/access-review",
  "/support-lookup",
] as const;

export function isControlCenterShellPath(path: string): boolean {
  const p = path.startsWith("/") ? path : `/${path}`;
  return CC_SHELL_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}
