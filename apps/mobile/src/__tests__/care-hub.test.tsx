import type { ReactElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import i18n from "@/i18n";
import { ThemeProvider } from "@/theme";
import Hub from "../../app/(tabs)/(more)/care-follow-up";
import Cases from "../../app/(tabs)/(more)/help/cases";
import Case from "../../app/(tabs)/(more)/help/cases/[id]";
import { appRoute, calWhen, nextOnly, parseTimes, reminderIcs } from "@/modules/care-hub/logic";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";

const mockPush = jest.fn(); const mockAdd = jest.fn(); const mockOpen = jest.fn(); const mockVerify = jest.fn(); const mockNavigate = jest.fn();
let mockFlag = true; let mockGuide: unknown; let mockCase: Record<string, unknown>;
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useLocalSearchParams: () => ({ id: "kx_rc_1" }) }));
jest.mock("expo-crypto", () => ({ randomUUID: () => "11111111-2222-3333-4444-555555555555" }));
jest.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ status: "signedIn" }) }));
jest.mock("@/hooks/useFeature", () => ({ useFeature: () => ({ enabled: mockFlag, isLoading: false }) }));
const ok = (data: unknown) => ({ data, error: null, isLoading: false, refetch: jest.fn() });
jest.mock("@/modules/care-hub/api", () => ({
  useLoops: () => ok([{ id: "l1", kind: "RESULT_DELAYED", owner: "KIORLY_OPS", dueAt: "2027-01-01T10:00:00Z", overdue: true, status: "ESCALATED", caseId: "kx_rc_1" }]),
  useCareCalendar: () => ok({ items: [{ kind: "MEDICINE", at: "2027-01-02T09:00:00", title: "Metformin", status: null, link: "/my-care" }, { kind: "MEDICINE", at: "2027-01-03T09:00:00", title: "Metformin", status: null, link: "/my-care" }, { kind: "APPOINTMENT", at: "2027-01-03T10:00:00Z", title: null, status: "CONFIRMED", link: "/appointments/b1" }] }),
  useExpenses: () => ok({ totals: { EGP: { paidMinor: 50000, refundedMinor: 10000, netMinor: 40000, pendingRefundMinor: 0 } } }),
  useReminders: () => ok([{ id: "r1", name: "Metformin", times: ["09:00"], startsOn: "2027-01-02", endsOn: null }]),
  useReminderActions: () => ({ add: { mutate: mockAdd, isPending: false }, stop: { mutate: jest.fn(), isPending: false } }),
  useGuide: () => ({ mutate: mockNavigate, data: mockGuide, isPending: false, error: null }),
  useCases: () => ok([]),
  useCase: () => ok(mockCase),
  useCaseActions: () => ({ open: { mutate: mockOpen, isPending: false, error: null }, comment: { mutate: jest.fn(), isPending: false, error: null }, verify: { mutate: mockVerify, isPending: false, error: null } }),
}));

const wrap = (ui: ReactElement) => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}><ThemeProvider>{ui}</ThemeProvider></SafeAreaProvider>);
const setLang = (l: string) => act(async () => { await i18n.changeLanguage(l); });
const flat = (o: unknown, p = ""): string[] => (o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k)) : [p]);
beforeEach(async () => { jest.clearAllMocks(); mockFlag = true; mockGuide = undefined; mockCase = { id: "kx_rc_1", category: "PRIVACY", status: "RESOLVED", severity: "HIGH", summary: "Someone saw my record", resolveDueAt: "2027-01-05T10:00:00Z", overdue: false, outcome: "Access was removed", events: [{ type: "OPENED", note: null, at: "2027-01-01T10:00:00Z" }] }; await setLang("en"); });
afterAll(async () => { await setLang("ar"); });

describe("care hub rules", () => {
  it("lists each medicine time once, shows it as typed, and maps server links to app screens only when a screen exists", () => {
    expect(nextOnly([{ kind: "MEDICINE", at: "2027-01-02T09:00:00", title: "A", status: null, link: "" }, { kind: "MEDICINE", at: "2027-01-03T09:00:00", title: "A", status: null, link: "" }])).toHaveLength(1);
    expect(calWhen({ kind: "MEDICINE", at: "2027-01-02T23:30:00" }, "en")).toContain("23:30");
    expect(appRoute("/appointments/b1")).toBe("/appointment/b1");
    expect(appRoute("/lab/bookings/x")).toBe("/lab/booking/x");
    expect(appRoute("/account/insurance")).toBeNull();
    expect(parseTimes("09:00، 21:00")).toEqual(["09:00", "21:00"]);
    expect(parseTimes("9am")).toBeNull();
    expect(reminderIcs({ id: "r1", name: "A;B", times: ["09:00"], startsOn: "2027-01-02", endsOn: "2027-01-09" })).toContain("RRULE:FREQ=DAILY;UNTIL=20270109T235959");
  });
  it("English and Arabic carry the same keys", () => {
    expect(flat((ar as Record<string, unknown>).careHub).sort()).toEqual(flat((en as Record<string, unknown>).careHub).sort());
  });
});

describe("Care follow-up screen", () => {
  it("shows open steps, calendar and money, opens the case, and validates a reminder before sending it", async () => {
    await wrap(<Hub />);
    expect(screen.getByTestId("loop-RESULT_DELAYED")).toBeTruthy();
    expect(screen.getAllByTestId("cal-MEDICINE")).toHaveLength(1);
    await fireEvent.press(screen.getByTestId("loop-open-l1"));
    expect(mockPush).toHaveBeenCalledWith("/help/cases/kx_rc_1");
    await fireEvent.changeText(screen.getByTestId("med-times"), "25:00");
    await fireEvent.press(screen.getByTestId("med-add"));
    expect(screen.getByTestId("med-invalid")).toBeTruthy();
    expect(mockAdd).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId("med-name"), "Metformin");
    await fireEvent.changeText(screen.getByTestId("med-times"), "09:00, 21:00");
    await fireEvent.press(screen.getByTestId("med-add"));
    expect(mockAdd.mock.calls[0][0]).toMatchObject({ name: "Metformin", times: ["09:00", "21:00"] });
  });
  it("an emergency shows the ambulance number and offers no navigation", async () => {
    mockGuide = { intent: "EMERGENCY", route: null, emergency: true, emergencyNumber: "123" };
    await wrap(<Hub />);
    expect(screen.getByTestId("hub-emergency")).toBeTruthy();
    expect(screen.queryByTestId("hub-guide-go")).toBeNull();
  });
  it("flag OFF shows the unavailable state", async () => {
    mockFlag = false;
    await wrap(<Hub />);
    expect(screen.getByTestId("unavailable")).toBeTruthy();
  });
});

describe("Help cases", () => {
  it("refuses a short report and sends a full one with an idempotency key", async () => {
    await wrap(<Cases />);
    await fireEvent.changeText(screen.getByTestId("case-summary"), "short");
    await fireEvent.press(screen.getByTestId("case-send"));
    expect(screen.getByTestId("case-short")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("cat-PRIVACY"));
    await fireEvent.changeText(screen.getByTestId("case-summary"), "Someone else saw my record");
    await fireEvent.press(screen.getByTestId("case-send"));
    expect(mockOpen.mock.calls[0][0]).toEqual({ category: "PRIVACY", summary: "Someone else saw my record", requestKey: "11111111-2222-3333-4444-555555555555" });
  });
  it("asks the patient to confirm a resolved case, in Arabic too", async () => {
    await setLang("ar");
    await wrap(<Case />);
    expect(screen.getByText((ar as { careHub: { cases: { ask: string } } }).careHub.cases.ask)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("case-reopen"));
    expect(mockVerify).toHaveBeenCalledWith({ id: "kx_rc_1", confirmed: false });
  });
});
