import { describe, expect, it } from "vitest";
import { canAccessWorkspace, defaultWorkspace, scopesOf, workspaceForOpsPath } from "@/lib/workspaces";

describe("Control Center workspaces (ops)", () => {
  it("defaults Business host to business when roles allow", () => {
    expect(defaultWorkspace(["business_super_admin"], "kiorly")).toBe("business");
    expect(defaultWorkspace(["marketplace_super_admin"], "marketplace")).toBe("marketplace");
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
    // /flags intentionally untagged — flagOwner console, not Global workspace
    expect(workspaceForOpsPath("/flags")).toBeUndefined();
    // R11-21 calendar untagged — product seats open it from their workspace
    expect(workspaceForOpsPath("/control-center/calendar")).toBeUndefined();
    expect(workspaceForOpsPath("/executive")).toBe("global");
    expect(workspaceForOpsPath("/control-center/support")).toBe("global");
    expect(workspaceForOpsPath("/control-center/customer-success")).toBe("business");
    expect(workspaceForOpsPath("/control-center/providers")).toBe("business");
    expect(workspaceForOpsPath("/control-center/health")).toBe("global");
    expect(workspaceForOpsPath("/control-center/compliance")).toBe("global");
    // CMS-01..03 (#273) workspace-scoped hubs
    expect(workspaceForOpsPath("/control-center/content")).toBe("global");
    expect(workspaceForOpsPath("/control-center/content/marketplace")).toBe("marketplace");
    expect(workspaceForOpsPath("/control-center/content/business")).toBe("business");
    expect(workspaceForOpsPath("/control-center/commercial")).toBe("global");
    expect(workspaceForOpsPath("/control-center/commercial-management")).toBe("business");
    // R11-02 — mirror API OPS_PATH_WORKSPACE business prefixes
    expect(workspaceForOpsPath("/control-center/activity-policies")).toBe("business");
    expect(workspaceForOpsPath("/control-center/provider-followups")).toBe("business");
    expect(workspaceForOpsPath("/control-center/provider-acquisition")).toBe("business");
  });

  it("scopesOf", () => {
    expect(scopesOf(["ops_admin", "finance"]).sort()).toEqual(["global", "marketplace"]);
  });
});
