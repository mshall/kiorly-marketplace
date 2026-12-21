// Memory: the integration project needs --experimental-vm-modules (Nest 12 is ESM), and Node retains every test file's vm context
// (module graph of AppModule + generated Prisma client, ~35-90 MB per file) for the life of the process even after app.close().
// ~110 files in one --runInBand process therefore exceed the default ~4.5 GB heap; `npm run test:integration` sets
// --max-old-space-size=12288 as headroom. Running the whole suite with a lower limit ends in a V8 out-of-memory crash, not a test failure.
const base = {
  preset: "ts-jest",
  testEnvironment: "node",
  transform: { "^.+\\.ts$": ["ts-jest", { diagnostics: false }] },
  moduleFileExtensions: ["ts", "js", "json"],
  rootDir: ".",
};
module.exports = {
  // Root timeout applies to hooks under --selectProjects; project-only overrides were still
  // aborting beforeEach reset() at 30s late in the full suite (growth-landing-edit).
  testTimeout: 120000,
  maxWorkers: 1,
  projects: [
    { ...base, displayName: "unit", testMatch: ["<rootDir>/src/**/*.unit.spec.ts"], testTimeout: 30000 },
    {
      ...base,
      displayName: "integration",
      testTimeout: 120000,
      testMatch: ["<rootDir>/test/**/*.int.spec.ts"],
      setupFiles: ["<rootDir>/test/env-setup.ts"],
      globalSetup: "<rootDir>/test/global-setup.ts",
      globalTeardown: "<rootDir>/test/global-teardown.ts",
    },
    // Two-service project (CI job `two-service`): the provider-flow suites run against the REAL provider service (see test/two-service.ts); needs the job's processes and TWO_SERVICE=1.
    {
      ...base,
      displayName: "two-service",
      testTimeout: 120000,
      testMatch: ["<rootDir>/test-two-service/**/*.int.spec.ts"],
      // VISIBLE ignore list: these specs import provider-owned source that no longer exists in this repository. They are being ported to kiorly-provider-services (ab6e41e2);
      // any that still need marketplace routes come back as HTTP rewrites. Remove an entry only when its replacement is green here. Nothing else is skipped.
      testPathIgnorePatterns: [
        "/test-two-service/feedback\\.int\\.spec\\.ts$", "/test-two-service/professional-round2\\.int\\.spec\\.ts$", "/test-two-service/ws5-late-success\\.int\\.spec\\.ts$",
        "/test-two-service/diagnostics-orders\\.int\\.spec\\.ts$", "/test-two-service/whatsapp-booking\\.int\\.spec\\.ts$", "/test-two-service/control-center-ao-product\\.int\\.spec\\.ts$",
        "/test-two-service/qualification/q-identity\\.int\\.spec\\.ts$", "/test-two-service/qualification/q-coordination\\.int\\.spec\\.ts$",
      ],
      setupFiles: ["<rootDir>/test/env-setup.ts"],
      globalSetup: "<rootDir>/test/global-setup.ts",
      globalTeardown: "<rootDir>/test/global-teardown.ts",
    },
    // private-stack E2E (test/e2e): needs a running Passport dev IdP (E2E_PASSPORT_URL) and listens on E2E_KIORLY_PORT; run with `npm run test:e2e:private`
    {
      ...base,
      displayName: "e2e",
      testMatch: ["<rootDir>/test/e2e/**/*.e2e.spec.ts"],
      setupFiles: ["<rootDir>/test/env-setup.ts"],
      globalSetup: "<rootDir>/test/global-setup.ts",
      globalTeardown: "<rootDir>/test/global-teardown.ts",
    },
  ],
};
