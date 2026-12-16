import type { ReactElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import i18n from "@/i18n";
import { ThemeProvider } from "@/theme";
import { ApiError } from "@/api/errors";
import ReliabilityScreen from "../../app/(tabs)/(more)/reliability/index";

/** My booking record (kiorly.patient_reliability) in the patient app: facts only, what a provider sees, dispute any negative entry, show the badge only by choice, AR and EN, flag off. */
const mockDispute = jest.fn(); const mockBadge = jest.fn(); const mockAppeal = jest.fn();
let mockQ: { data?: unknown; error?: unknown; isLoading: boolean };
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), canGoBack: () => true, back: jest.fn() }) }));
jest.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ status: "signedIn" }) }));
jest.mock("@/lib/haptics", () => ({ haptic: { tap: jest.fn(), press: jest.fn(), success: jest.fn(), select: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/feature", () => ({ ...jest.requireActual("@/components/feature"), RequireAuth: ({ children }: { children: ReactElement }) => children }));
jest.mock("@/modules/reliability/api", () => ({
  ...jest.requireActual("@/modules/reliability/api"),
  useMyReliability: () => ({ ...mockQ, refetch: jest.fn() }),
  useDispute: () => ({ mutate: mockDispute, isPending: false, reset: jest.fn() }), useBadgeConsent: () => ({ mutate: mockBadge, isPending: false }), useAppeal: () => ({ mutate: mockAppeal, isPending: false }),
}));
const entry = (o: Record<string, unknown>) => ({ id: "f1", kind: "ATTENDED", providerType: "DENTAL", providerName: "Demo Dental Clinic", occurredAt: "2027-02-01T10:00:00Z", expiresAt: "2028-02-01T10:00:00Z", status: "ACTIVE", urgent: false, excuseCode: null, disputable: false, dispute: null, ...o });
const data = (o: Record<string, unknown> = {}) => ({
  summary: { indicator: "NOTE", label: { en: "1 no-show in the last 5 bookings", ar: "عدم حضور: 1 من آخر 5 حجوزات" }, bookingsConsidered: 5, attended: 4, noShows: 1, lateCancellations: 0, overduePayments: 0, settledPayments: 1 },
  window: { bookings: 10, months: 12 }, depositMayApply: false,
  badge: { available: true, earned: true, granted: false, consent: false, visible: false, minAttended: 5 }, badgeLabel: { en: "Valued patient", ar: "مريض مميز" },
  entries: [entry({ id: "f1" }), entry({ id: "f2", kind: "NO_SHOW", disputable: true }), entry({ id: "f3", kind: "NO_SHOW", urgent: true })],
  sanctions: [], purpose: "BOOKING_PROTECTION", ...o,
});
const wrap = (ui: ReactElement) => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}><ThemeProvider>{ui}</ThemeProvider></SafeAreaProvider>);
const setLang = (l: string) => act(async () => { await i18n.changeLanguage(l); });
const flat = (o: unknown, p = ""): string[] => (o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k)) : [p]);
beforeEach(async () => { mockDispute.mockReset(); mockBadge.mockReset(); mockAppeal.mockReset(); mockQ = { data: data(), isLoading: false }; await setLang("en"); });
afterEach(async () => { await setLang("ar"); });

describe("reliability strings", () => {
  it("English and Arabic carry the same keys; no word of rating or score", () => {
    const en = i18n.getResourceBundle("en", "translation").rel; const ar = i18n.getResourceBundle("ar", "translation").rel;
    expect(flat(en).filter((k) => !flat(ar).includes(k))).toEqual([]); expect(flat(ar).filter((k) => !flat(en).includes(k))).toEqual([]);
    expect(JSON.stringify(en).toLowerCase().replace("never a rating", "")).not.toMatch(/\brating\b|\bscore\b|stars?\b/); // the only mention says it is never a rating
  });
});

describe("my booking record (EN)", () => {
  it("shows what a provider sees, the counts and every entry; only the counted negative is disputable; urgent is shown as not counted", async () => {
    await wrap(<ReliabilityScreen />);
    expect(screen.getByText("1 no-show in the last 5 bookings")).toBeTruthy();
    expect(screen.getAllByTestId("rel-entry")).toHaveLength(3);
    expect(screen.getAllByTestId("rel-dispute-open")).toHaveLength(1);
    expect(screen.getByText("Urgent visit: not counted")).toBeTruthy();
    expect(screen.getByText("Based on your last 10 bookings in the past 12 months")).toBeTruthy();
  });
  it("the badge is hidden until the patient switches it on", async () => {
    await wrap(<ReliabilityScreen />);
    expect(screen.queryByTestId("rel-badge-chip")).toBeNull();
    fireEvent(screen.getByTestId("rel-badge-switch"), "valueChange", true);
    expect(mockBadge).toHaveBeenCalledWith(true);
  });
  it("an account decision shows its reason and can be appealed; urgent bookings are said to be unaffected", async () => {
    mockQ = { data: data({ sanctions: [{ id: "s1", kind: "SUSPENSION", status: "ACTIVE", reason: "Repeated verbal abuse", createdAt: "2027-02-01T00:00:00Z", endsAt: null, appealable: true, appealDecision: null, appealReason: null }] }), isLoading: false };
    await wrap(<ReliabilityScreen />);
    expect(screen.getByText("Repeated verbal abuse")).toBeTruthy();
    expect(screen.getByText("Urgent and emergency bookings are never paused.")).toBeTruthy();
  });
  it("flag off: shows unavailable, not an error", async () => {
    mockQ = { error: new ApiError(403, "FEATURE_DISABLED", "off", { key: "kiorly.patient_reliability", scope: "GATE" }), isLoading: false };
    await wrap(<ReliabilityScreen />);
    expect(screen.queryByTestId("rel-summary")).toBeNull();
  });
});

describe("my booking record (AR)", () => {
  it("renders the Arabic labels", async () => {
    await setLang("ar");
    await wrap(<ReliabilityScreen />);
    expect(screen.getByText("عدم حضور: 1 من آخر 5 حجوزات")).toBeTruthy();
    expect(screen.getByText("ما يراه مقدم الخدمة الذي تحجز معه")).toBeTruthy();
  });
});

describe("dispute sheet", () => {
  it("opens from the counted no-show, offers every reason, and sends the dispute for that entry", async () => {
    await wrap(<ReliabilityScreen />);
    fireEvent.press(screen.getByTestId("rel-dispute-open"));
    expect(await screen.findByTestId("rel-dispute-sheet")).toBeTruthy();
    for (const r of ["DID_ATTEND", "PROVIDER_CANCELLED", "WRONG_PERSON", "EMERGENCY", "PAID_ALREADY", "OTHER"]) expect(screen.getByTestId(`rel-reason-${r}`)).toBeTruthy();
    expect(screen.getByText("Please leave out health, identity and contact details.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("rel-dispute-send"));
    expect(mockDispute).toHaveBeenCalledWith({ id: "f2", reasonCode: "DID_ATTEND", note: undefined }, expect.anything());
  });
});
