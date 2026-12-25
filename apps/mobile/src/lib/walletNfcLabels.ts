export interface WalletNfcLabels {
  readonly addToWallet: string;
  readonly scanNfc: string;
  readonly walletUnavailable: string;
  readonly nfcUnavailable: string;
  readonly inAppCodeLabel: string;
  readonly walletAdded: string;
  readonly nfcReadDone: string;
}

/** WN-10 patient wallet/NFC entry strings (ar/en/fr/es). All flagged MACHINE_DRAFT; human review remains founder-gated. */
export const WALLET_NFC_LABELS: Readonly<Record<"ar" | "en" | "fr" | "es", WalletNfcLabels>> = Object.freeze({
  en: Object.freeze({
    addToWallet: "Add to wallet",
    scanNfc: "Read NFC tag",
    walletUnavailable: "Wallet pass could not be added. Use the code in the app instead.",
    nfcUnavailable: "Tag could not be read. Enter the code manually instead.",
    inAppCodeLabel: "Reference code",
    walletAdded: "Pass added to your wallet.",
    nfcReadDone: "Tag read.",
  }),
  ar: Object.freeze({
    addToWallet: "أضف إلى المحفظة",
    scanNfc: "قراءة بطاقة NFC",
    walletUnavailable: "تعذر إضافة البطاقة إلى المحفظة. استخدم الرمز داخل التطبيق بدلا من ذلك.",
    nfcUnavailable: "تعذر قراءة البطاقة. أدخل الرمز يدويا بدلا من ذلك.",
    inAppCodeLabel: "رمز المرجع",
    walletAdded: "تمت إضافة البطاقة إلى المحفظة.",
    nfcReadDone: "تمت قراءة البطاقة.",
  }),
  fr: Object.freeze({
    addToWallet: "Ajouter au portefeuille",
    scanNfc: "Lire une étiquette NFC",
    walletUnavailable: "La carte n'a pas pu être ajoutée. Utilisez le code dans l'application à la place.",
    nfcUnavailable: "L'étiquette n'a pas pu être lue. Saisissez le code manuellement à la place.",
    inAppCodeLabel: "Code de référence",
    walletAdded: "Carte ajoutée à votre portefeuille.",
    nfcReadDone: "Étiquette lue.",
  }),
  es: Object.freeze({
    addToWallet: "Añadir a la cartera",
    scanNfc: "Leer etiqueta NFC",
    walletUnavailable: "No se pudo añadir la tarjeta. Use el código en la aplicación en su lugar.",
    nfcUnavailable: "No se pudo leer la etiqueta. Introduzca el código manualmente.",
    inAppCodeLabel: "Código de referencia",
    walletAdded: "Tarjeta añadida a su cartera.",
    nfcReadDone: "Etiqueta leída.",
  }),
});

export const WALLET_NFC_LABELS_REVIEW_STATUS: Record<"ar" | "en" | "fr" | "es", "MACHINE_DRAFT"> = Object.freeze({
  ar: "MACHINE_DRAFT", en: "MACHINE_DRAFT", fr: "MACHINE_DRAFT", es: "MACHINE_DRAFT",
});

export function walletNfcLabels(locale: string): WalletNfcLabels {
  const base = (locale || "en").slice(0, 2).toLowerCase();
  return WALLET_NFC_LABELS[base as keyof typeof WALLET_NFC_LABELS] ?? WALLET_NFC_LABELS.en;
}
