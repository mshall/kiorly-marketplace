import { describe, expect, it } from "vitest";
import { canAccessWorkspace, defaultWorkspace, scopesOf, workspaceForOpsPath } from "@/lib/workspaces";

describe("Control Center workspaces (ops)", () => {
  it("defaults Business host to business when roles allow", () => {
    expect(defaultWorkspace(["business_super_admin"], "kiorly")).toBe("business");
    expect(defaultWorkspace(["marketplace_super_admin"], "kiorex")).toBe("marketplace");
    expect(defaultWorkspace(["platform_owner"], "kiorly")).toBe("business");
  });

  it("isolates product supers", () => {
    expect(canAccessWorkspace(["marketplace_super_admin"], "business")).toBe(false);
    expect(canAccessWorkspace(["business_super_admin"], "marketplace")).toBe(false);
    expect(canAccessWorkspace(["super_admin"], "business")).toBe(true);
    expect(canAccessWorkspace(["ops_admin"], "business")).toBe(true);
    expect(canAccessWorkspace(["ops_admin"], "global")).toBe(true);
  });

  it("maps nav paths", () => {
    expect(workspaceForOpsPath("/bookings")).toBe("marketplace");
    expect(workspaceForOpsPath("/providers")).toBe("business");
    expect(workspaceForOpsPath("/flags")).toBe("global");
  });

  it("scopesOf", () => {
    expect(scopesOf(["ops_admin", "finance"]).sort()).toEqual(["global", "marketplace"]);
  });
});
