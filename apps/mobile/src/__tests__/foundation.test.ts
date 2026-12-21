import { environmentOf, isUpdateRequired, isolationViolations, variantFor } from "@kiorly/mobile-foundation";

describe("shared mobile foundation", () => {
  it("reads the environment from the host", () => {
    expect(environmentOf("https://api.kiorly.com/api/v1")).toBe("prod");
    expect(environmentOf("https://passport.test.kiorly.com")).toBe("test");
    expect(environmentOf("http://10.0.2.2:4400")).toBe("dev");
    expect(environmentOf("https://latest.kiorly.com")).toBe("prod"); // a label, not a substring
  });
  it("lets only the pilot sign in at the production issuer, and only over https", () => {
    expect(isolationViolations("pilot", { EXPO_PUBLIC_OIDC_ISSUER: "https://passport.kiorly.com" })).toEqual([]);
    expect(isolationViolations("pilot", { EXPO_PUBLIC_API_URL: "https://api.kiorly.com" })).toHaveLength(1);
    expect(isolationViolations("test", { EXPO_PUBLIC_OIDC_ISSUER: "https://passport.kiorly.com" })).toHaveLength(1);
    expect(isolationViolations("prod", { EXPO_PUBLIC_API_URL: "http://api.kiorly.com" })).toHaveLength(1);
  });
  it("blocks only a parseable older version", () => {
    expect(isUpdateRequired("0.1.0", "0.2.0")).toBe(true);
    expect(isUpdateRequired("1.0.0", "0.9.9")).toBe(false);
    expect(isUpdateRequired("0.1.0", "0.1.0")).toBe(false);
    for (const bad of [null, "", "soon"]) expect(isUpdateRequired("0.1.0", bad)).toBe(false);
  });
  it("maps the build profiles", () => { expect(["", "kx-test", "pilot", "production"].map(variantFor)).toEqual(["dev", "test", "pilot", "prod"]); });
});
