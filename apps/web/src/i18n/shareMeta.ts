import type { RouteLang } from "./langRoute";

/** Open Graph / Twitter / document share copy for the SPA shell. Arabic is the product default (EG). Kept in one place so index.html, share-shells and applyLangHead stay aligned. */
export const SHARE_META: Record<
  RouteLang,
  { title: string; description: string; ogTitle: string; ogDescription: string; imageAlt: string; keywords: string }
> = {
  ar: {
    title: "كيورلي | احجز طبيبًا موثّقًا ومواعيد حقيقية",
    description:
      "كيورلي: احجز موعدًا مع طبيب موثّق، شاهد المواعيد الحقيقية من جدول العيادة والسعر قبل الحجز. أطباء وعيادات ومعامل وصيدليات وزيارات فيديو في مكان واحد — مصر والشرق الأوسط.",
    ogTitle: "كيورلي | طبيب موثّق · موعد حقيقي · السعر قبل الحجز",
    ogDescription:
      "اعثر على أطباء وعيادات موثّقة، شاهد المواعيد المتاحة من جدول العيادة نفسها، واعرف الرسوم قبل أن تحجز. رعاية أوضح للمرضى في مصر.",
    imageAlt: "كيورلي: أطباء موثّقون، مواعيد حقيقية، والسعر ظاهر مسبقًا",
    keywords:
      "كيورلي, حجز طبيب, موعد عيادة, طبيب موثّق, مواعيد حقيقية, حجز أونلاين, عيادات مصر, معامل, صيدليات, زيارة فيديو, كيركس",
  },
  en: {
    title: "Kiorly | Book verified doctors with real slots",
    description:
      "Kiorly: find verified doctors and clinics, see real availability from the clinic schedule, and know the fee before you book. Doctors, labs, pharmacies and video visits in one place — Egypt and the Middle East.",
    ogTitle: "Kiorly | Verified doctors · Real slots · Fee upfront",
    ogDescription:
      "Find verified doctors and clinics, see open slots from the clinic’s own schedule, and know the fee before you book. Clearer care booking for patients in Egypt.",
    imageAlt: "Kiorly: verified doctors, real slots, the fee shown upfront",
    keywords:
      "Kiorly, book a doctor, clinic appointment, verified doctor, real availability, online booking, Egypt clinics, labs, pharmacies, video visit, healthcare MENA",
  },
  fr: {
    title: "Kiorly | Réservez un médecin vérifié avec de vrais créneaux",
    description:
      "Kiorly : trouvez des médecins et des cabinets vérifiés, consultez les disponibilités réelles de l’agenda du cabinet et connaissez le tarif avant de réserver. Médecins, laboratoires, pharmacies et consultations vidéo au même endroit : Égypte et Moyen-Orient.",
    ogTitle: "Kiorly | Médecins vérifiés · De vrais créneaux · Tarif affiché à l’avance",
    ogDescription:
      "Trouvez des médecins vérifiés, consultez les créneaux libres de l’agenda du cabinet et connaissez le tarif avant de réserver. Une prise de rendez-vous plus claire pour les patients en Égypte.",
    imageAlt: "Kiorly : médecins vérifiés, de vrais créneaux, tarif affiché à l’avance",
    keywords:
      "Kiorly, prendre rendez-vous avec un médecin, rendez-vous au cabinet, médecin vérifié, disponibilités réelles, réservation en ligne, cabinets en Égypte, laboratoires, pharmacies, consultation vidéo, santé MENA",
  },
  es: {
    title: "Kiorly | Reserve un médico verificado con horarios reales",
    description:
      "Kiorly: encuentre médicos y consultorios verificados, vea la disponibilidad real de la agenda del consultorio y conozca la tarifa antes de reservar. Médicos, laboratorios, farmacias y consultas por video en un solo lugar: Egipto y Oriente Medio.",
    ogTitle: "Kiorly | Médicos verificados · Horarios reales · Tarifa por adelantado",
    ogDescription:
      "Encuentre médicos verificados, vea los horarios libres de la agenda del consultorio y conozca la tarifa antes de reservar. Una reserva más clara para los pacientes en Egipto.",
    imageAlt: "Kiorly: médicos verificados, horarios reales y la tarifa a la vista por adelantado",
    keywords:
      "Kiorly, reservar un médico, cita en consultorio, médico verificado, disponibilidad real, reserva en línea, consultorios en Egipto, laboratorios, farmacias, consulta por video, salud MENA",
  },
};

export function shareMetaFor(lang: RouteLang) {
  return SHARE_META[lang] ?? SHARE_META.ar;
}
