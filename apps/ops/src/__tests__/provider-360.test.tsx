import { describe, expect, it } from "vitest";
import { canOpen } from "@/lib/roleAccess";
import { workspaceForOpsPath } from "@/lib/workspaces";
import { listQueryPath, healthTone } from "@/lib/provider360";

describe("PROV Provider 360 ops surface", () => {
  it("maps Business workspace + role allow-list", () => {
    expect(workspaceForOpsPath("/control-center/providers")).toBe("business");
    expect(workspaceForOpsPath("/control-center/providers/org_x")).toBe("business");
    expect(canOpen(["kiorly_ops"], "/control-center/providers")).toBe(true);
    expect(canOpen(["kiorly_sales"], "/control-center/providers")).toBe(true);
    expect(canOpen(["marketplace_super_admin"], "/control-center/providers")).toBe(false);
  });

  it("builds server-side list query paths (never client-only filter)", () => {
    expect(listQueryPath({ activity: "ACTIVITY_UNKNOWN", page: 2, pageSize: 25 })).toBe(
      "/admin/internal/control-center/providers?activity=ACTIVITY_UNKNOWN&page=2&pageSize=25",
    );
    expect(
      listQueryPath({
        commercialReadiness: "READY",
        subscription: "UNKNOWN",
        page: 1,
      }),
    ).toBe(
      "/admin/internal/control-center/providers?commercialReadiness=READY&subscription=UNKNOWN&page=1",
    );
    expect(healthTone("RED")).toContain("rose");
  });
});
