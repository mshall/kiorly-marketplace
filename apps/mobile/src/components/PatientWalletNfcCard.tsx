import { useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button, Card, Row, T } from "@/components/ui";
import { KUXF_NFC, KUXF_WALLET, isKuxfPatientFlagOn } from "@/lib/kuxfFlags";
import { isNfcEntryAllowed, isWalletEntryAllowed } from "@/lib/walletNfcEntryPolicy";
import { walletNfcLabels } from "@/lib/walletNfcLabels";

export interface PatientWalletNfcCardProps {
  readonly platform: string;
  readonly templateId: string;
  readonly codeText: string;
  readonly onAddToWallet?: () => Promise<{ status: string }>;
  readonly onReadNfc?: () => Promise<{ status: string }>;
}

/** Appointment wallet/NFC entry card. Hidden when kuxf.wallet / kuxf.nfc OFF or matrix UNSUPPORTED; reference code block always stays. */
export function PatientWalletNfcCard({ platform, templateId, codeText, onAddToWallet, onReadNfc }: PatientWalletNfcCardProps) {
  const { i18n } = useTranslation();
  const labels = walletNfcLabels(i18n.language);
  const [statusText, setStatusText] = useState<string | null>(null);

  const walletVisible = isWalletEntryAllowed({ flagOn: isKuxfPatientFlagOn(KUXF_WALLET), platform, templateId });
  const nfcVisible = isNfcEntryAllowed({ flagOn: isKuxfPatientFlagOn(KUXF_NFC), platform });

  const pressWallet = async () => {
    if (!onAddToWallet) { setStatusText(labels.walletUnavailable); return; }
    try {
      const r = await onAddToWallet();
      setStatusText(r && r.status === "added" ? labels.walletAdded : labels.walletUnavailable);
    } catch {
      setStatusText(labels.walletUnavailable);
    }
  };
  const pressNfc = async () => {
    if (!onReadNfc) { setStatusText(labels.nfcUnavailable); return; }
    try {
      const r = await onReadNfc();
      setStatusText(r && r.status === "read" ? labels.nfcReadDone : labels.nfcUnavailable);
    } catch {
      setStatusText(labels.nfcUnavailable);
    }
  };

  return (
    <Card testID="patient-wallet-nfc-card" style={{ gap: 8 }}>
      {walletVisible || nfcVisible ? (
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {walletVisible ? <Button small variant="secondary" title={labels.addToWallet} onPress={() => void pressWallet()} testID="patient-wallet-add" /> : null}
          {nfcVisible ? <Button small variant="secondary" title={labels.scanNfc} onPress={() => void pressNfc()} testID="patient-nfc-scan" /> : null}
        </Row>
      ) : null}
      {statusText !== null ? <T variant="small" testID="patient-wallet-nfc-status" accessibilityLiveRegion="polite">{statusText}</T> : null}
      <View testID="patient-in-app-code" style={{ gap: 2 }}>
        <T variant="small" muted>{labels.inAppCodeLabel}</T>
        <T forceLatin>{codeText}</T>
      </View>
    </Card>
  );
}
