import type { ReactElement } from "react";
import { Alert } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import i18n from "@/i18n";
import { ThemeProvider } from "@/theme";
import { ApiError } from "@/api/errors";
import Passport from "../../app/(tabs)/(more)/settings/passport";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";

/** Health Passport on the app: same APIs as the web; QR holds only the token; AR and EN; flag OFF shows the unavailable state. */
const mockIssue = jest.fn(); const mockDecide = jest.fn(); const mockRevoke = jest.fn(); const mockRevokeAll = jest.fn();
let mockShares: { grants: unknown[]; events: unknown[] }; let mockPending: unknown[]; let mockSharesError: unknown = null;
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ status: "signedIn" }) }));
jest.mock("@/api/hooks", () => ({ ...jest.requireActual("@/api/hooks"), useFamily: () => ({ data: [{ id: "m1", nameEn: "Youssef", nameAr: null }] }) }));
jest.mock("@/api/passport", () => ({
  ...jest.requireActual("@/api/passport"),
  usePassportShares: () => ({ data: mockSharesError ? undefined : mockShares, error: mockSharesError, isLoading: false }),
  usePassportPending: () => ({ data: mockPending, error: null, isLoading: false }),
  useIssuePassport: () => ({ mutate: (b: unknown, o?: { onSuccess?: (r: unknown) => void; onSettled?: () => void }) => { mockIssue(b); o?.onSuccess?.({ token: "kxhp1.eyJ2IjoxfQ.sig", jti: "j1", purpose: "IDENTITY_SHARE", dependantId: null, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 120_000).toISOString(), ttlSeconds: 120 }); o?.onSettled?.(); }, isPending: false, error: null }),
  useDecidePassport: () => ({ mutate: (b: unknown) => mockDecide(b), isPending: false }),
  useRevokePassportShare: () => ({ mutate: (id: string) => mockRevoke(id), isPending: false }),
  useRevokeAllPassport: () => ({ mutate: (_: unknown, o?: { onSuccess?: () => void }) => { mockRevokeAll(); o?.onSuccess?.(); }, isPending: false }),
}));
const grant = { id: "g1", dependantId: null, providerOrgId: "org_a", providerProduct: "CLINIC", providerName: "Alpha Clinic", fields: ["name", "dob"], purpose: "IDENTITY_SHARE", grantedAt: "2026-11-30T10:00:00Z", expiresAt: null, revokedAt: null, active: true };
const approval = { id: "ap1", dependantId: null, providerOrgId: "org_b", providerProduct: "LAB", providerName: "Beta Lab", purpose: "IDENTITY_SHARE", requestedFields: ["name", "phone", "nationalIdLast4"], createdAt: "2026-11-30T10:00:00Z", expiresAt: "2026-11-30T10:10:00Z" };
const wrap = (ui: ReactElement) => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}><ThemeProvider>{ui}</ThemeProvider></SafeAreaProvider>);
const setLang = (l: string) => act(async () => { await i18n.changeLanguage(l); });
const flat = (o: unknown, p = ""): string[] => (o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k)) : [p]);
beforeEach(async () => { jest.clearAllMocks(); mockSharesError = null; mockShares = { grants: [grant], events: [{ id: "e1", kind: "APPROVED", jti: "jx", dependantId: null, providerOrgId: "org_a", providerProduct: "CLINIC", providerName: "Alpha Clinic", purpose: "IDENTITY_SHARE", fields: ["name"], reasonCode: null, createdAt: "2026-11-30T10:00:00Z" }] }; mockPending = [approval]; await setLang("en"); });
afterEach(async () => { await setLang("ar"); });

describe("Health Passport on the app", () => {
  it("English and Arabic carry the same passport keys", () => {
    const a = new Set(flat((en as Record<string, unknown>).passport)); const b = new Set(flat((ar as Record<string, unknown>).passport));
    expect([...a].filter((k) => !b.has(k))).toEqual([]); expect([...b].filter((k) => !a.has(k))).toEqual([]);
  });
  it("shows the QR for the token only with a countdown, and sends the chosen purpose and dependant", async () => {
    await wrap(<Passport />);
    await fireEvent.press(screen.getByTestId("pp-who-m1")); await fireEvent.press(screen.getByTestId("pp-purpose-CHECK_IN"));
    await fireEvent.press(screen.getByTestId("pp-show"));
    expect(mockIssue).toHaveBeenLastCalledWith({ purpose: "CHECK_IN", dependantId: "m1" });
    expect(screen.getByTestId("qr-code")).toBeTruthy();
    expect(screen.getByTestId("pp-countdown").props.children).toMatch(/Refreshes in \d+ s/);
    expect(screen.queryByText(/Amira|\+20/)).toBeNull();
  });
  it("lists who can see which fields and revokes a share", async () => {
    await wrap(<Passport />);
    expect(screen.getByText("Alpha Clinic")).toBeTruthy(); expect(screen.getByText("Name · Date of birth")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pp-revoke")); expect(mockRevoke).toHaveBeenCalledWith("g1");
    expect(screen.getByText(/You approved/)).toBeTruthy();
  });
  it("shows a pending request with exactly the requested fields; approve and deny send the decision", async () => {
    await wrap(<Passport />);
    expect(screen.getByText("Beta Lab")).toBeTruthy();
    for (const f of ["name", "phone", "nationalIdLast4"]) expect(screen.getByTestId(`pp-field-${f}`)).toBeTruthy();
    expect(screen.queryByTestId("pp-field-dob")).toBeNull();
    await fireEvent.press(screen.getByTestId("pp-approve")); expect(mockDecide).toHaveBeenLastCalledWith({ id: "ap1", decision: "approve" });
    await fireEvent.press(screen.getByTestId("pp-deny")); expect(mockDecide).toHaveBeenLastCalledWith({ id: "ap1", decision: "deny" });
  });
  it("lost device: revoke-all asks first and then cancels every code and hides the QR", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => { buttons?.find((b) => b.style === "destructive")?.onPress?.(); });
    await wrap(<Passport />);
    await fireEvent.press(screen.getByTestId("pp-show")); expect(screen.getByTestId("qr-code")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pp-revoke-all"));
    expect(alert).toHaveBeenCalled(); expect(mockRevokeAll).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("qr-code")).toBeNull(); expect(screen.getByTestId("pp-notice")).toBeTruthy();
  });
  it("a scanned code is replaced by the scanned message", async () => {
    await wrap(<Passport />);
    await fireEvent.press(screen.getByTestId("pp-show")); expect(screen.getByTestId("qr-code")).toBeTruthy();
    mockShares = { ...mockShares, events: [{ id: "e9", kind: "APPROVAL_REQUESTED", jti: "j1", dependantId: null, providerOrgId: "org_b", providerProduct: "LAB", providerName: null, purpose: "IDENTITY_SHARE", fields: [], reasonCode: null, createdAt: "2026-11-30T10:01:00Z" }] };
    await fireEvent.press(screen.getByTestId("pp-who-me")); // any re-render: in the app the history is polled every 6 s
    expect(screen.queryByTestId("qr-code")).toBeNull(); expect(screen.getByTestId("pp-scanned")).toBeTruthy();
  });
  it("flag OFF: the unavailable state, not an error", async () => {
    mockSharesError = new ApiError(403, "FEATURE_DISABLED", "off", { key: "kiorly.health_passport", scope: "GLOBAL" });
    await wrap(<Passport />);
    expect(screen.getByTestId("unavailable")).toBeTruthy(); expect(screen.queryByTestId("pp-show")).toBeNull();
  });
  it("Arabic renders the Arabic title and labels", async () => {
    await setLang("ar"); await wrap(<Passport />);
    expect(screen.getByText("إيقاف المشاركة")).toBeTruthy(); expect(screen.getByText("اعرض رمز QR")).toBeTruthy();
  });
});
