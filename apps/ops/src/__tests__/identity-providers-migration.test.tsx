import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import IdentityProvidersPage from "@/pages/IdentityProvidersPage";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";

describe("FINAL-GAP-09 Identity Migration Management UI", () => {
  it("shows migration risks, disables same-provider switch, and lists jobs without secrets", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/identity-providers/migration/readiness", () =>
        HttpResponse.json({
          risks: [
            { code: "NO_IMMEDIATE_SWITCH", severity: "critical", detail: "Immediate switch disabled" },
            { code: "REAL_USER_BLOCKED", severity: "critical", detail: "BLOCKED_FOUNDER" },
          ],
          readiness: { allowRealUsers: false, passwordMigration: false },
          rollbackFeasibility: { feasible: true, liveCutoverClaimed: false },
        }),
      ),
      http.get("/api/v1/admin/internal/control-center/identity-providers/approvals", () =>
        HttpResponse.json({ approvals: [{ id: "IDPAPR-1", kind: "migration_execute", subjectRef: "job:x", status: "pending" }] }),
      ),
      http.get("/api/v1/admin/internal/control-center/identity-providers/migration/jobs", () =>
        HttpResponse.json({
          jobs: [
            {
              id: "MIGJ-11111111-1111-4111-8111-111111111111",
              status: "paused",
              direction: "cognito->keycloak",
              progress: { percent: 40 },
              checkpoint: { cursor: 1, failedCount: 0 },
            },
          ],
        }),
      ),
    );

    renderOps(
      <Routes>
        <Route path="/control-center/identity-providers/migration" element={<IdentityProvidersPage />} />
      </Routes>,
      { route: "/control-center/identity-providers/migration" },
    );

    expect(await screen.findByTestId("idp-migration-center")).toBeInTheDocument();
    expect(screen.getByTestId("idp-risk-NO_IMMEDIATE_SWITCH")).toBeInTheDocument();
    expect(screen.getByTestId("idp-no-immediate-switch")).toBeInTheDocument();
    expect(screen.getByTestId("idp-job-MIGJ-11111111-1111-4111-8111-111111111111")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.selectOptions(screen.getByTestId("idp-wizard-dest"), "cognito");
    await waitFor(() => {
      expect(screen.getByTestId("idp-wizard-unsafe-direction")).toBeInTheDocument();
    });
    expect(screen.getByTestId("idp-wizard-create-cohort")).toBeDisabled();
    expect(screen.getByTestId("idp-wizard-execute")).toBeDisabled();

    const pageText = document.body.textContent ?? "";
    expect(pageText).not.toMatch(/"password"\s*:|"refreshToken"\s*:|"recoveryCode"\s*:/i);
  });

  it("overview loads provider management fields from Passport aggregate", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/identity-providers", () =>
        HttpResponse.json({
          evidence: "BUILT",
          enabled: true,
          summary: {
            operatingMode: "COGNITO_ONLY",
            primary: "cognito",
            secondary: null,
            silentFailoverOnAuthFailure: false,
            providers: [{ kind: "cognito", enabled: true, issuer: "http://localhost:4400", clientSecretRef: "env:X" }],
            notes: ["note"],
            contractSeam: { package: "@kiorly/idp-provider", accountRef: "mshall/kiorly-account", accountSha: "abc" },
          },
          capabilities: {},
          caller: {},
          lifecycle: [{ id: "c1", provider: "cognito", revision: 1, state: "ACTIVE", note: null }],
          stubs: {},
          governance: {
            makerChecker: true,
            booleanToggleActivation: false,
            cognitoForcedCutover: false,
            productSupersAutoGrant: false,
          },
        }),
      ),
      http.get("/api/v1/admin/internal/control-center/identity-providers/provider-management", () =>
        HttpResponse.json({
          environment: "local",
          market: "EG",
          population: "all",
          pendingApprovals: 2,
          recovery: { status: "nominal" },
          activeProviders: [
            {
              provider: "cognito",
              configId: "IDPCFG-1",
              revision: 1,
              state: "ACTIVE",
              issuer: "http://localhost:4400",
              clientId: "ops",
              clientSecretRef: "env:X",
            },
          ],
          mfaPolicy: { method: "totp", requiredRoleCount: 5, note: "no secrets" },
          capabilityDifferences: {
            cognitoToKeycloak: { reenrollAspects: ["totp"], notTransferable: ["password_hash"] },
            keycloakToCognito: { reenrollAspects: ["totp"], notTransferable: ["password_hash"] },
          },
        }),
      ),
    );

    renderOps(
      <Routes>
        <Route path="/control-center/identity-providers" element={<IdentityProvidersPage />} />
      </Routes>,
      { route: "/control-center/identity-providers" },
    );

    expect(await screen.findByTestId("idp-operating-mode")).toHaveTextContent("COGNITO_ONLY");
    expect(await screen.findByTestId("idp-pending-approvals")).toHaveTextContent("2");
    expect(screen.getByTestId("idp-recovery-status")).toHaveTextContent("nominal");
    expect(screen.getByTestId("idp-active-providers")).toBeInTheDocument();
    expect(screen.getByTestId("idp-mfa-policy")).toBeInTheDocument();
    expect(screen.getByTestId("idp-capability-differences")).toBeInTheDocument();
  });
});
