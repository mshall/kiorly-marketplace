import type { ReactElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import i18n from "@/i18n";
import { ThemeProvider } from "@/theme";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { PatientWalletNfcCard } from "@/components/PatientWalletNfcCard";
import { getWalletCellStatus, getNfcEntryStatus } from "@/lib/walletNfcEntryPolicy";
import { WALLET_NFC_LABELS, walletNfcLabels } from "@/lib/walletNfcLabels";
import { KUXF_NFC, KUXF_WALLET, rememberKuxfFlags, resetKuxfFlagsForTests } from "@/lib/kuxfFlags";

const setLang = (l: string) => act(async () => { await i18n.changeLanguage(l); });
const wrap = (ui: ReactElement) => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}><ThemeProvider>{ui}</ThemeProvider></SafeAreaProvider>);
const labels = walletNfcLabels("en");

beforeEach(async () => { resetKuxfFlagsForTests(); await setLang("en"); });
afterAll(async () => { resetKuxfFlagsForTests(); await setLang("ar"); });

describe("WN-10 patient wallet and NFC entry policy and labels", () => {
  it("capability matrix defaults: mobile wallet PLANNED, huawei UNVERIFIED, web unknown template UNSUPPORTED; nfc mobile only", () => {
    expect(getWalletCellStatus("ios", "appointment")).toBe("PLANNED");
    expect(getWalletCellStatus("android", "appointment")).toBe("PLANNED");
    expect(getWalletCellStatus("huawei", "appointment")).toBe("UNVERIFIED");
    expect(getWalletCellStatus("web", "appointment")).toBe("UNSUPPORTED");
    expect(getWalletCellStatus("ios", "receipt")).toBe("UNSUPPORTED");
    expect(getNfcEntryStatus("ios")).not.toBe("UNSUPPORTED");
    for (const p of ["huawei", "web", "unknown"]) expect(getNfcEntryStatus(p)).toBe("UNSUPPORTED");
  });
  it("labels in ar/en/fr/es all non-empty and distinct from en where expected", () => {
    for (const l of ["ar", "en", "fr", "es"] as const) for (const v of Object.values(WALLET_NFC_LABELS[l])) expect(v.trim().length).toBeGreaterThan(3);
    for (const l of ["ar", "fr", "es"] as const) expect(WALLET_NFC_LABELS[l].addToWallet).not.toBe(labels.addToWallet);
  });
});

describe("WN-10 PatientWalletNfcCard visibility and reference code path", () => {
  it("default ON shows both buttons on mobile; OFF flags hide individually and reference code always stays", async () => {
    await wrap(<PatientWalletNfcCard platform="ios" templateId="appointment" codeText="BK-123" />);
    expect(screen.getByTestId("patient-wallet-add")).toBeTruthy();
    expect(screen.getByTestId("patient-nfc-scan")).toBeTruthy();
    expect(screen.getByText("BK-123")).toBeTruthy();

    rememberKuxfFlags({ flags: { [KUXF_WALLET]: { enabled: false } } });
    await wrap(<PatientWalletNfcCard platform="ios" templateId="appointment" codeText="BK-123" />);
    expect(screen.queryByTestId("patient-wallet-add")).toBeNull();
    expect(screen.getByTestId("patient-nfc-scan")).toBeTruthy();
    expect(screen.getByText("BK-123")).toBeTruthy();

    rememberKuxfFlags({ flags: { [KUXF_NFC]: { enabled: false } } });
    await wrap(<PatientWalletNfcCard platform="ios" templateId="appointment" codeText="BK-123" />);
    expect(screen.getByTestId("patient-wallet-add")).toBeTruthy();
    expect(screen.queryByTestId("patient-nfc-scan")).toBeNull();
    expect(screen.getByText("BK-123")).toBeTruthy();
  });

  it("matrix UNSUPPORTED on web hides buttons and keeps reference code", async () => {
    await wrap(<PatientWalletNfcCard platform="web" templateId="appointment" codeText="BK-123" />);
    expect(screen.queryByTestId("patient-wallet-add")).toBeNull();
    expect(screen.queryByTestId("patient-nfc-scan")).toBeNull();
    expect(screen.getByText("BK-123")).toBeTruthy();
  });

  it("press without native handler or with unsupported result never says added; explicit added handler shows added text once", async () => {
    await wrap(<PatientWalletNfcCard platform="ios" templateId="appointment" codeText="BK-123" />);
    await fireEvent.press(screen.getByTestId("patient-wallet-add"));
    expect(await screen.findByText(labels.walletUnavailable)).toBeTruthy();

    const unsupported = jest.fn(async () => ({ status: "unsupported" }));
    await wrap(<PatientWalletNfcCard platform="ios" templateId="appointment" codeText="BK-123" onAddToWallet={unsupported} />);
    await fireEvent.press(screen.getAllByTestId("patient-wallet-add")[0]!);
    await screen.findAllByText(labels.walletUnavailable);
    expect(screen.queryByText(labels.walletAdded)).toBeNull();

    const added = jest.fn(async () => ({ status: "added" }));
    await wrap(<PatientWalletNfcCard platform="ios" templateId="appointment" codeText="BK-123" onAddToWallet={added} />);
    await fireEvent.press(screen.getAllByTestId("patient-wallet-add")[0]!);
    expect(await screen.findAllByText(labels.walletAdded)).toHaveLength(1);
  });
});
