import { describe, expect, it } from "vitest";
import { isControlCenterShellPath } from "@/lib/control-center-shell-paths";

describe("R-13 ops nav vs CONTROL_CENTER_ENABLED=false", () => {
  it("hides Control Center shell and admin/internal pages", () => {
    for (const p of [
      "/control-center/approvals",
      "/control-center/jit",
      "/executive",
      "/queues",
      "/staff",
      "/access-review",
      "/support-lookup",
    ]) {
      expect(isControlCenterShellPath(p)).toBe(true);
    }
  });

  it("keeps product ops and Pay visible (Scenario J)", () => {
    for (const p of ["/bookings", "/providers", "/flags", "/pay-control", "/finance"]) {
      expect(isControlCenterShellPath(p)).toBe(false);
    }
  });
});
