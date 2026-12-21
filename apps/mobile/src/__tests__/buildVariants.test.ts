import fs from "node:fs";
import path from "node:path";
import makeConfig from "../../app.config";

/** One build variant per APP_ENV: its own application id, name and icon, and no way to reach another environment's services. */
const root = path.resolve(__dirname, "../..");
const app = JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8")).expo;
const build = (env: Record<string, string>) => {
  const saved = { ...process.env };
  delete process.env.EAS_BUILD_PROFILE;
  Object.assign(process.env, { SKIP_FIREBASE_CHECK: "1", ...env });
  try { return makeConfig({ config: app, projectRoot: root } as never); }
  finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
};

describe("build variants", () => {
  it.each([
    ["production", "com.kiorly.app", "Kiorly"],
    ["pilot", "com.kiorly.app.pilot", "Kiorly Pilot"],
    ["preview", "com.kiorly.app.test", "Kiorly Test"],
    ["development", "com.kiorly.app.dev", "Kiorly Dev"],
  ])("APP_ENV=%s builds %s", (appEnv, id, name) => {
    const c = build({ APP_ENV: appEnv });
    expect(c.ios?.bundleIdentifier).toBe(id);
    expect(c.android?.package).toBe(id);
    expect(c.name).toBe(name);
    expect((c.locales?.ar as { CFBundleDisplayName: string }).CFBundleDisplayName).toContain("كيورلي");
    for (const f of [c.icon!, c.android!.adaptiveIcon!.foregroundImage!]) {
      expect(f.includes("/env/")).toBe(appEnv !== "production");
      expect(fs.existsSync(path.join(root, f))).toBe(true);
    }
  });
  it("refuses a test build pointed at production, and a production build pointed at test", () => {
    expect(() => build({ APP_ENV: "preview", EXPO_PUBLIC_API_URL: "https://api.kiorly.com/api/v1" })).toThrow(/Environment isolation/);
    expect(() => build({ APP_ENV: "production", EXPO_PUBLIC_API_URL: "https://api.test.kiorly.com/api/v1" })).toThrow(/Environment isolation/);
    expect(() => build({ APP_ENV: "preview", EXPO_PUBLIC_API_URL: "https://api.test.kiorly.com/api/v1" })).not.toThrow();
  });
  it("every committed config/env profile passes its own isolation rule", () => {
    for (const f of fs.readdirSync(path.join(root, "config/env"))) {
      const vars = Object.fromEntries(fs.readFileSync(path.join(root, "config/env", f), "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      expect(() => build(vars)).not.toThrow();
    }
  });
  it("an unknown APP_ENV is an error, never a guess", () => { expect(() => build({ APP_ENV: "prodution" })).toThrow(/Unknown APP_ENV/); });
});
