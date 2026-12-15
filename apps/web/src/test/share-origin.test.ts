import { describe, expect, it } from "vitest";
import { shareOrigin } from "../../scripts/share-origin.mjs";

describe("shareOrigin (SPA og/canonical bake-in)", () => {
  it("prefers VITE_SITE_URL when set", () => {
    expect(shareOrigin({ VITE_SITE_URL: "https://test.kiorly.com/" })).toBe("https://test.kiorly.com");
  });
  it("uses test.kiorly.com when KX_ENV=test and VITE_SITE_URL is unset", () => {
    expect(shareOrigin({ KX_ENV: "test" })).toBe("https://test.kiorly.com");
  });
  it("falls back to production kiorly.com (never kiorex.com)", () => {
    expect(shareOrigin({})).toBe("https://kiorly.com");
    expect(shareOrigin({ KX_ENV: "prod" })).toBe("https://kiorly.com");
  });
});
