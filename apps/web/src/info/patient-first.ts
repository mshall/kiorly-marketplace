// V7-H s11/s12: the prelaunch patient messaging. Four languages. No review, partner, counter, launch date or availability claim lives here.
import en from "./content.en.json";
import ar from "./content.ar.json";
import { PF_PAGES, type PfPage } from "./patient-first-copy";

export type PfLang = "ar" | "en" | "fr" | "es";
export const pfLang = (lng: string | undefined): PfLang => { const l = (lng ?? "en").slice(0, 2); return l === "ar" || l === "fr" || l === "es" ? l : "en"; };

/** Arabic headline as approved by the founder; the other three are faithful translations of it. */
export const HEADLINE: Record<PfLang, string> = {
  ar: "كيورلي — صحتك كلها في مكان واحد",
  en: "Kiorly — all your health in one place",
  fr: "Kiorly — toute votre santé au même endroit",
  es: "Kiorly — toda tu salud en un solo lugar",
};

/** Pages a fr/es reader gets in their own language; every other page falls back to English as before. */
export function pfPage(lang: PfLang, slug: string): PfPage | null {
  if (lang === "fr" || lang === "es") return PF_PAGES[lang][slug] ?? null;
  const src = (lang === "ar" ? ar : en).pages as Record<string, PfPage>;
  return src[slug] ?? null;
}

export interface EaCopy {
  loading: string; unavailable: string; joinTitle: string; city: string; area: string; anyArea: string; interests: string; channel: string; contact: string; language: string; consent: string; join: string; joining: string;
  sent: string; known: string; manage: string; enrolled: string; since: string; areaStatus: string; state: Record<string, string>; fewer: string; interested: string; providers: string; slots: string; noDate: string;
  prefsTitle: string; beta: string; notify: string; marketing: string; saved: string; edit: string; save: string; withdraw: string; withdrawn: string; erase: string; erased: string; error: string;
  interestNames: Record<string, string>; channelNames: Record<string, string>; webFallback: string; webFallbackBtn: string;
  inviteTitle: string; inviteLead: string; inviteKinds: Record<string, string>; inviteSend: string; inviteSink: string; inviteNoAccess: string; inviteRevoke: string; inviteList: string; inviteStatus: Record<string, string>; inviteDuplicate: string; signIn: string; providerNeed: string;
}
const INT = { DOCTOR_VISIT: ["Doctor visit", "زيارة طبيب", "Consultation médicale", "Consulta médica"], DENTAL: ["Dental", "أسنان", "Dentaire", "Dental"], LAB_TESTS: ["Lab tests", "تحاليل", "Analyses", "Análisis"], IMAGING: ["Imaging", "أشعة", "Imagerie", "Imagen"], PHARMACY: ["Pharmacy", "صيدلية", "Pharmacie", "Farmacia"], HOME_NURSING: ["Home nursing", "تمريض منزلي", "Soins infirmiers à domicile", "Enfermería a domicilio"], PHYSIOTHERAPY: ["Physiotherapy", "علاج طبيعي", "Kinésithérapie", "Fisioterapia"] } as const;
const names = (m: Record<string, readonly string[]>, i: number) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v[i]!]));
const ORDER: PfLang[] = ["en", "ar", "fr", "es"];
const T = (en: string, ar: string, fr: string, es: string) => [en, ar, fr, es] as const;
const L = {
  loading: T("Loading…", "جارٍ التحميل…", "Chargement…", "Cargando…"),
  unavailable: T("Early access is not open in this environment. You can still use the website as it is.", "الوصول المبكر غير مفتوح في هذه البيئة. ما زال بإمكانك استخدام الموقع كما هو.", "L'accès anticipé n'est pas ouvert dans cet environnement. Vous pouvez toujours utiliser le site tel quel.", "El acceso anticipado no está abierto en este entorno. Aún puede usar el sitio tal como está."),
  joinTitle: T("Join early access", "انضم إلى الوصول المبكر", "Rejoindre l'accès anticipé", "Unirse al acceso anticipado"),
  city: T("City", "المدينة", "Ville", "Ciudad"), area: T("District (optional)", "الحي (اختياري)", "Quartier (facultatif)", "Distrito (opcional)"), anyArea: T("Not specified", "غير محدد", "Non précisé", "Sin especificar"),
  interests: T("Service types you are interested in", "أنواع الخدمات التي تهمك", "Types de services qui vous intéressent", "Tipos de servicio que le interesan"),
  channel: T("How should we reach you", "كيف نتواصل معك", "Comment vous joindre", "Cómo contactarle"), contact: T("Email or phone with country code", "البريد الإلكتروني أو الهاتف مع رمز الدولة", "E-mail ou téléphone avec indicatif", "Correo o teléfono con prefijo"), language: T("Language", "اللغة", "Langue", "Idioma"),
  consent: T("I agree that Kiorly keeps these details only to tell me about availability in my area. I can change or withdraw this at any time.", "أوافق على أن تحتفظ كيورلي بهذه البيانات فقط لإخباري بما هو متاح في منطقتي. يمكنني التعديل أو الانسحاب في أي وقت.", "J'accepte que Kiorly conserve ces informations uniquement pour m'informer de la disponibilité dans ma zone. Je peux les modifier ou me retirer à tout moment.", "Acepto que Kiorly conserve estos datos solo para informarme de la disponibilidad en mi zona. Puedo cambiarlos o retirarme en cualquier momento."),
  join: T("Join", "انضم", "Rejoindre", "Unirse"), joining: T("Joining…", "جارٍ الانضمام…", "Inscription…", "Uniéndose…"),
  sent: T("Thank you. You are enrolled. Your choices are all off until you turn them on below.", "شكرًا لك. تم تسجيلك. كل اختياراتك مغلقة حتى تفعّلها بنفسك أدناه.", "Merci. Vous êtes inscrit. Tous vos choix sont désactivés tant que vous ne les activez pas ci-dessous.", "Gracias. Está inscrito. Todas sus elecciones están desactivadas hasta que las active abajo."),
  known: T("Request received. If this contact can join, it is now on the list. To manage an existing entry, use the device where you first joined.", "تم استلام الطلب. إن كان بالإمكان انضمام هذا الاتصال فقد أُضيف. لإدارة تسجيل سابق استخدم الجهاز الذي انضممت منه أولًا.", "Demande reçue. Si ce contact peut s'inscrire, il est sur la liste. Pour gérer une inscription existante, utilisez l'appareil de la première inscription.", "Solicitud recibida. Si este contacto puede unirse, ya está en la lista. Para gestionar una inscripción existente, use el dispositivo desde el que se unió."),
  manage: T("Your early access", "وصولك المبكر", "Votre accès anticipé", "Su acceso anticipado"), enrolled: T("Enrolment", "التسجيل", "Inscription", "Inscripción"), since: T("Consent recorded", "تاريخ الموافقة", "Consentement enregistré", "Consentimiento registrado"),
  areaStatus: T("What is available in your area", "ما هو متاح في منطقتك", "Ce qui est disponible dans votre zone", "Qué hay disponible en su zona"),
  fewer: T("Fewer than 5 people have opted in so far, so we do not show a number.", "أقل من ٥ أشخاص اختاروا حتى الآن، لذلك لا نعرض رقمًا.", "Moins de 5 personnes ont choisi pour l'instant, donc nous n'affichons pas de chiffre.", "Menos de 5 personas han optado hasta ahora, por eso no mostramos una cifra."),
  interested: T("People who opted in for this area", "أشخاص اختاروا هذه المنطقة", "Personnes ayant choisi cette zone", "Personas que optaron por esta zona"), providers: T("Verified providers", "مقدمو خدمة موثقون", "Prestataires vérifiés", "Prestadores verificados"), slots: T("Providers with real open times", "مقدمو خدمة لديهم مواعيد حقيقية", "Prestataires avec de vrais créneaux", "Prestadores con horarios reales"),
  noDate: T("We do not promise a date or a place in line.", "لا نعد بتاريخ أو بمكان في الدور.", "Nous ne promettons ni date ni place dans la file.", "No prometemos una fecha ni un puesto en la cola."),
  prefsTitle: T("Your choices (each is separate)", "اختياراتك (كل واحد منفصل)", "Vos choix (chacun est distinct)", "Sus elecciones (cada una es independiente)"),
  beta: T("I am interested in testing early versions", "أرغب في تجربة النسخ المبكرة", "Je souhaite tester les premières versions", "Quiero probar versiones tempranas"), notify: T("Tell me when my area opens", "أخبرني عند فتح منطقتي", "Prévenez-moi quand ma zone ouvre", "Avíseme cuando se abra mi zona"), marketing: T("Send me Kiorly news and offers", "أرسل لي أخبار كيورلي وعروضها", "Envoyez-moi les actualités et offres Kiorly", "Envíeme novedades y ofertas de Kiorly"),
  saved: T("Saved", "تم الحفظ", "Enregistré", "Guardado"), edit: T("Change my area, services or language", "غيّر منطقتي أو خدماتي أو لغتي", "Modifier ma zone, mes services ou ma langue", "Cambiar mi zona, servicios o idioma"), save: T("Save", "حفظ", "Enregistrer", "Guardar"),
  withdraw: T("Withdraw now", "انسحب الآن", "Me retirer maintenant", "Retirarme ahora"), withdrawn: T("You are withdrawn. You will not be contacted.", "تم انسحابك. لن نتواصل معك.", "Vous êtes retiré. Vous ne serez pas contacté.", "Se ha retirado. No se le contactará."),
  erase: T("Delete my entry and contact", "احذف تسجيلي وبيانات التواصل", "Supprimer mon inscription et mon contact", "Eliminar mi inscripción y contacto"), erased: T("Your entry and contact were deleted.", "تم حذف تسجيلك وبيانات التواصل.", "Votre inscription et votre contact ont été supprimés.", "Se eliminaron su inscripción y su contacto."),
  error: T("Something went wrong. Nothing was changed. Please try again.", "حدث خطأ. لم يتغير شيء. حاول مرة أخرى.", "Une erreur s'est produite. Rien n'a été modifié. Réessayez.", "Algo salió mal. No se cambió nada. Inténtelo de nuevo."),
  webFallback: T("The app is not in the stores yet.", "التطبيق ليس في المتاجر بعد.", "L'application n'est pas encore dans les stores.", "La aplicación aún no está en las tiendas."), webFallbackBtn: T("Use Kiorly on the web", "استخدم كيورلي على الويب", "Utiliser Kiorly sur le web", "Usar Kiorly en la web"),
  inviteTitle: T("Invite someone", "ادعُ شخصًا", "Inviter quelqu'un", "Invitar a alguien"), inviteLead: T("You choose each person. An invitation is only an introduction: it never gives anyone access to your records.", "أنت تختار كل شخص. الدعوة مجرد تعريف: لا تمنح أحدًا الوصول إلى سجلاتك.", "Vous choisissez chaque personne. Une invitation n'est qu'une présentation : elle ne donne accès à aucun de vos dossiers.", "Usted elige a cada persona. Una invitación es solo una presentación: nunca da acceso a sus historiales."),
  inviteSend: T("Create invitation", "أنشئ الدعوة", "Créer l'invitation", "Crear invitación"), inviteSink: T("Test environment: nothing is really sent.", "بيئة تجريبية: لا يُرسل شيء فعلًا.", "Environnement de test : rien n'est réellement envoyé.", "Entorno de prueba: no se envía nada realmente."), inviteNoAccess: T("Grants no access to any record.", "لا تمنح الوصول إلى أي سجل.", "Ne donne accès à aucun dossier.", "No da acceso a ningún historial."), inviteRevoke: T("Revoke", "إلغاء", "Révoquer", "Revocar"), inviteList: T("My invitations", "دعواتي", "Mes invitations", "Mis invitaciones"), inviteDuplicate: T("You already have a pending invitation for this contact.", "لديك دعوة معلقة لهذا الاتصال بالفعل.", "Vous avez déjà une invitation en attente pour ce contact.", "Ya tiene una invitación pendiente para este contacto."), signIn: T("Sign in to invite someone.", "سجّل الدخول لتدعو شخصًا.", "Connectez-vous pour inviter quelqu'un.", "Inicie sesión para invitar a alguien."), providerNeed: T("Care type needed for a provider request.", "نوع الرعاية مطلوب لطلب مقدم خدمة.", "Type de soins requis pour une demande de prestataire.", "Se necesita un tipo de atención para solicitar un prestador."),
} as const;
type K = keyof typeof L;
export function eaCopy(lang: PfLang): EaCopy {
  const i = ORDER.indexOf(lang);
  const o = Object.fromEntries((Object.keys(L) as K[]).map((k) => [k, L[k][i]!])) as Record<K, string>;
  const state = { OPEN: T("Open", "مفتوحة", "Ouverte", "Abierta"), COMING_SOON: T("Coming soon", "قريبًا", "Bientôt", "Próximamente"), NOT_OPEN: T("Not open yet", "غير مفتوحة بعد", "Pas encore ouverte", "Aún no abierta"), PAUSED: T("Paused", "متوقفة مؤقتًا", "En pause", "En pausa") };
  const kinds = { FAMILY: T("Invite family", "ادعُ فردًا من العائلة", "Inviter un proche", "Invitar a un familiar"), FRIEND: T("Invite a friend", "ادعُ صديقًا", "Inviter un ami", "Invitar a un amigo"), DOCTOR: T("Invite my doctor", "ادعُ طبيبي", "Inviter mon médecin", "Invitar a mi médico"), PROVIDER_REQUEST: T("Request a provider", "اطلب مقدم خدمة", "Demander un prestataire", "Solicitar un prestador") };
  const st = { PENDING: T("Pending", "معلقة", "En attente", "Pendiente"), ACCEPTED: T("Accepted", "مقبولة", "Acceptée", "Aceptada"), DECLINED: T("Declined", "مرفوضة", "Refusée", "Rechazada"), REVOKED: T("Revoked", "ملغاة", "Révoquée", "Revocada"), EXPIRED: T("Expired", "منتهية", "Expirée", "Caducada") };
  const pick = (m: Record<string, readonly string[]>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v[i]!]));
  return { ...o, state: pick(state), interestNames: names(INT, i), channelNames: { EMAIL: ["Email", "بريد إلكتروني", "E-mail", "Correo"][i]!, SMS: ["SMS", "رسالة نصية", "SMS", "SMS"][i]!, WHATSAPP: "WhatsApp" }, inviteKinds: pick(kinds), inviteStatus: pick(st) };
}
