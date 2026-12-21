import type { ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import i18n from "@/i18n";
import { ThemeProvider } from "@/theme";
import { resolveLink } from "@/lib/deepLink";
import { FeedbackScreen } from "@/modules/feedback/FeedbackScreen";

// Patient feedback engine (contracts 1.64.0): the mobile review form and the review-invitation deep link.
const mockGet = jest.fn(); const mockPost = jest.fn();
jest.mock("@/api/client", () => ({ api: { GET: (p: string) => mockGet(p), POST: (p: string, o: { body: unknown }) => mockPost(p, o.body) }, send: async (p: Promise<{ data: unknown }>) => (await p).data }));
const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true } });
const form = { providerType: "PHARMACY", providerName: { en: "Demo Pharmacy", ar: "صيدلية تجريبية" }, source: "PRODUCT_INVITATION", completed: true, editable: true, askRecommend: true,
  config: { maxComment: 1000, maxTags: 8, dimensions: [{ key: "overall", en: "Overall satisfaction", ar: "الرضا العام", required: true }, { key: "advice", en: "Pharmacist advice", ar: "نصيحة الصيدلي", required: false }, { key: "recommend", en: "Would recommend", ar: "أنصح به", required: false }],
    tags: [{ key: "fast_delivery", en: "Fast delivery", ar: "توصيل سريع", tone: "POSITIVE" }] }, review: null };
const TOKEN = "sv1" + "A".repeat(80);
const wrap = (ui: ReactElement) => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}><ThemeProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider></ThemeProvider></SafeAreaProvider>);

describe("mobile review form (contracts 1.64.0)", () => {
  beforeEach(async () => { mockGet.mockReset(); mockPost.mockReset(); await i18n.changeLanguage("en"); });

  it("overall first, the type's questions and tags, 0-10 for product links; one review sent", async () => {
    mockGet.mockImplementation(() => ok(form));
    mockPost.mockImplementation((_p: string, body: unknown) => ok({ outcome: "PUBLISHED", stripped: [], review: { editableUntil: new Date(Date.now() + 9e8).toISOString() }, body }));
    await wrap(<FeedbackScreen source={{ token: TOKEN }} />);
    expect(await screen.findByTestId("fb-provider")).toHaveTextContent(/Demo Pharmacy/);
    expect(screen.getByTestId("fb-dim-advice")).toBeTruthy();
    expect(screen.queryByTestId("fb-dim-recommend")).toBeNull();
    await fireEvent.press(screen.getByTestId("fb-submit"));
    expect(await screen.findByTestId("fb-need-overall")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("fb-overall-5"));
    expect(screen.getByTestId("fb-overall-5").props.accessibilityState).toMatchObject({ checked: true });
    await fireEvent.press(screen.getByTestId("fb-dim-advice-stars-4"));
    await fireEvent.press(screen.getByTestId("fb-tag-fast_delivery"));
    await fireEvent.changeText(screen.getByTestId("fb-comment"), "Helpful pharmacist");
    await fireEvent.press(screen.getByTestId("fb-nps-10"));
    await fireEvent.press(screen.getByTestId("fb-submit"));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(`/api/v1/feedback/invite/${TOKEN}`, { overall: 5, dimensions: { advice: 4, recommend: 5 }, tags: ["fast_delivery"], comment: "Helpful pharmacist", recommendNps: 10, locale: "en" }));
    expect(await screen.findByTestId("fb-thanks")).toBeTruthy();
  });

  it("a held comment is told kindly that it waits for a check (Arabic)", async () => {
    await i18n.changeLanguage("ar");
    mockGet.mockImplementation(() => ok({ ...form, askRecommend: false }));
    mockPost.mockImplementation(() => ok({ outcome: "PENDING_MODERATION", stripped: [], review: { editableUntil: new Date().toISOString() } }));
    await wrap(<FeedbackScreen source={{ kind: "pharmacy", id: "kx_ph_1" }} />);
    await fireEvent.press(await screen.findByTestId("fb-overall-2"));
    await fireEvent.press(screen.getByTestId("fb-submit"));
    expect(await screen.findByTestId("fb-thanks-outcome")).toHaveTextContent(/بعد مراجعة سريعة/);
  });

  it("review and survey invitation links open the review screen without sign-in; anything else goes home", () => {
    expect(resolveLink(`https://kiorly.com/review/${TOKEN}`)).toMatchObject({ kind: "review", route: `/review/${TOKEN}`, requiresSignIn: false });
    expect(resolveLink(`https://kiorly.com/survey/${TOKEN}`)).toMatchObject({ kind: "review", route: `/review/${TOKEN}` });
    expect(resolveLink("https://kiorly.com/review/not-a-token")).toMatchObject({ kind: "home" });
  });
});
