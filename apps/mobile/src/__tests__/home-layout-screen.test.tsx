import { act, fireEvent, render, screen } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { SafeAreaProvider } from "react-native-safe-area-context";
import i18n from "@/i18n";
import { ThemeProvider } from "@/theme";
import Home from "../../app/(tabs)";

/** §44 on the real home screen: hide a section, it stays hidden after reopening, restore brings it back; the next appointment cannot be hidden. */
jest.mock("@/modules/care-hub/Attention", () => ({ Attention: () => null }));
jest.mock("@/modules/inbox/api", () => ({ useUnreadCount: () => 0 }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useFocusEffect: () => {} }));
jest.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ status: "signedIn", user: { sub: "p1", name: "Amira" } }) }));
jest.mock("@/api/hooks", () => ({ useBookings: () => ({ data: [] }), useSpecialties: () => ({ data: [] }) }));
jest.mock("@/api/homecare", () => ({ useCareTypes: () => ({ data: [] }) }));
jest.mock("@/hooks/useFeature", () => ({ useFeature: () => ({ enabled: true, isLoading: false }) }));
jest.mock("@/hooks/usePatient", () => ({ usePatient: () => ({ selected: null, patients: [], selectedId: null, setSelectedId: jest.fn() }) }));
jest.mock("@/components/feature", () => ({ MarketGateBanner: () => null }));
jest.mock("@/components/BrandHeader", () => ({ BrandHeader: () => null }));
jest.mock("@/components/SignOutSheet", () => ({ SignOutSheet: () => null }));
jest.mock("@/modules/continuity/ContinuityCards", () => ({ ContinuityCards: () => null }));
jest.mock("@/components/DiscoverTeaser", () => ({ DiscoverTeaser: () => null }));

const open = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}><ThemeProvider><Home /></ThemeProvider></SafeAreaProvider>);

beforeEach(async () => { await AsyncStorage.clear(); await act(async () => { await i18n.changeLanguage("en"); }); });

it("hides a section, remembers it for this person and restores the default", async () => {
  const first = await open();
  expect(screen.getByTestId("tile-pharmacy")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("layout-open"));
  expect(screen.queryByTestId("layout-toggle-upcoming")).toBeNull();
  await fireEvent.press(screen.getByTestId("layout-toggle-services"));
  expect(screen.queryByTestId("tile-pharmacy")).toBeNull();
  await first.unmount();
  await open();
  expect(screen.queryByTestId("tile-pharmacy")).toBeNull();
  await fireEvent.press(screen.getByTestId("layout-open"));
  await fireEvent.press(screen.getByTestId("layout-restore"));
  expect(screen.getByTestId("tile-pharmacy")).toBeTruthy();
});
