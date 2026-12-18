// PASSPORT V3 section 09 (g4): strings of the opaque link landing. Namespace `passport.link` (the `passport` namespace is held for native review in fr and es, see critical.ts), so the French
// and Spanish drafts below are REVIEW_PENDING and are not served until a reviewer releases them; they fall back to English. Nothing here names a result, an amount or a provider.
const tpl = {
  signIn: { title: "Sign in to open this link", body: "This link is for a Kiorly account. Sign in first; nothing is opened or changed until you do." },
  signInButton: "Sign in",
  retry: { title: "We could not check this link", body: "Check your connection and try again. Nothing was opened or changed." },
  retryButton: "Try again",
  confirm: { title: "Continue in Kiorly", body: "This opens the next step in the app. You will be asked to confirm before anything is paid, shared or checked in." },
  continueButton: "Continue",
  delegate: { title: "Open for someone you help", body: "You are opening this for a person who gave you access. Confirm to continue." },
  delegateButton: "Confirm and continue",
  switch: { title: "Switch who you are acting as", body: "This link is for a different profile than the one you are using. Switch first, then open the link again." },
  switchButton: "Choose profile",
  web: { title: "Open this on the web", body: "This version of the app cannot show it yet. You can finish securely in your browser, or update the app." },
  webButton: "Open in browser",
  unavailable: { title: "This link is not valid", body: "It may be incomplete. Ask the sender for a new one." },
  gone: {
    EXPIRED: { title: "This link has expired", body: "Ask the sender for a new link. Your care and records are not affected." },
    REVOKED: { title: "This link was withdrawn", body: "The sender cancelled it. Ask them for a new one if you still need it." },
    USED: { title: "This link was already used", body: "It can only be used once. If that was not you, contact the sender." },
    NOT_FOR_YOU: { title: "This link is not available for this profile", body: "Sign in with the profile it was sent to, or ask the sender for a new link." },
    UNKNOWN: { title: "This link cannot be opened", body: "Ask the sender for a new one." },
  },
  home: "Go to Home",
};
export const en = { passport: { link: tpl } };
export const ar: typeof en = { passport: { link: {
  signIn: { title: "سجّل الدخول لفتح الرابط", body: "الرابط ده لحساب كيورلي. سجّل الدخول الأول، ومفيش حاجة هتتفتح أو تتغيّر قبل كده." },
  signInButton: "تسجيل الدخول",
  retry: { title: "معرفناش نتأكد من الرابط", body: "اتأكد من الاتصال وجرّب تاني. مفيش حاجة اتفتحت أو اتغيّرت." },
  retryButton: "حاول تاني",
  confirm: { title: "كمّل في كيورلي", body: "ده بيفتح الخطوة الجاية في التطبيق. هنطلب منك تأكيد قبل أي دفع أو مشاركة أو تسجيل حضور." },
  continueButton: "كمّل",
  delegate: { title: "فتح لشخص بتساعده", body: "إنت بتفتح ده لشخص إدّاك صلاحية. أكّد عشان تكمّل." },
  delegateButton: "أكّد وكمّل",
  switch: { title: "بدّل الملف اللي بتتصرف بيه", body: "الرابط ده لملف غير اللي مستخدمه دلوقتي. بدّل الأول وبعدين افتح الرابط تاني." },
  switchButton: "اختار الملف",
  web: { title: "افتحه على الويب", body: "النسخة دي من التطبيق مش بتعرضه لسه. تقدر تكمّل بأمان من المتصفح أو تحدّث التطبيق." },
  webButton: "افتح في المتصفح",
  unavailable: { title: "الرابط ده مش صالح", body: "ممكن يكون ناقص. اطلب من المُرسِل رابط جديد." },
  gone: {
    EXPIRED: { title: "الرابط ده انتهت صلاحيته", body: "اطلب من المُرسِل رابط جديد. رعايتك وسجلاتك مش متأثرة." },
    REVOKED: { title: "الرابط ده اتسحب", body: "المُرسِل ألغاه. اطلب منه رابط جديد لو لسه محتاجه." },
    USED: { title: "الرابط ده اتستخدم قبل كده", body: "بيتستخدم مرة واحدة بس. لو ماكنتش إنت، كلّم المُرسِل." },
    NOT_FOR_YOU: { title: "الرابط ده مش متاح للملف ده", body: "سجّل الدخول بالملف اللي اتبعت له، أو اطلب رابط جديد من المُرسِل." },
    UNKNOWN: { title: "مش قادرين نفتح الرابط ده", body: "اطلب من المُرسِل رابط جديد." },
  },
  home: "الرئيسية",
} } };
