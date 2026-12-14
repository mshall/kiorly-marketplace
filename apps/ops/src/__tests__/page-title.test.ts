import { describe, expect, it } from "vitest";
import { composePageTitle } from "@/hooks/usePageTitle";

describe("composePageTitle", () => {
  it("joins the screen heading and the product", () => expect(composePageTitle("Kiorly Lab", "Worklist")).toBe("Worklist - Kiorly Lab"));
  it("falls back to the product", () => {
    expect(composePageTitle("Kiorly Control Center (Marketplace)", "")).toBe("Kiorly Control Center (Marketplace)");
    expect(composePageTitle("Kiorly Control Center (Marketplace)", null)).toBe("Kiorly Control Center (Marketplace)");
  });
  it("does not repeat the product and collapses whitespace", () => {
    expect(composePageTitle("Kiorly Control Center", "Kiorly Control Center")).toBe("Kiorly Control Center");
    expect(composePageTitle("X", "  Open \n orders ")).toBe("Open orders - X");
  });
});
