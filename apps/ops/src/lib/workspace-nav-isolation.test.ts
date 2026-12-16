import { describe, it, expect } from "vitest";
import { canOpen, rolesAllowedFor } from "./roleAccess";
import { OPS_PATH_WORKSPACE, canAccessWorkspace } from "./workspaces";

/** Mirrors OpsLayout `allowed`: role rule AND workspace access. */
const offered = (roles: string[], p: string, ws: Parameters<typeof canAccessWorkspace>[1]) => canOpen(roles, p) && canAccessWorkspace(roles, ws);
/** V5 closure: the SPA must never offer a product super a page whose workspace the API would refuse (presentation mirrors the API guard). */
describe("ops navigation vs workspace isolation", () => {
  const paths = OPS_PATH_WORKSPACE.map(([p, ws]) => [p, ws] as const);
  it("business_super_admin is never offered a marketplace or global page", () => {
    const leaks = paths.filter(([p, ws]) => ws !== "business" && offered(["business_super_admin"], p, ws)).map(([p]) => p);
    expect(leaks).toEqual([]);
  });
  it("marketplace_super_admin is never offered a business or global page", () => {
    const leaks = paths.filter(([p, ws]) => ws !== "marketplace" && offered(["marketplace_super_admin"], p, ws)).map(([p]) => p);
    expect(leaks).toEqual([]);
  });
  it("platform_owner may open every mapped page that has a role rule", () => {
    const miss = paths.filter(([p, ws]) => rolesAllowedFor(p).length > 0 && !offered(["platform_owner"], p, ws)).map(([p]) => p);
    expect(miss).toEqual([]);
  });
});
