export const LANGS = ['ar', 'en', 'fr', 'es'] as const;
export type Lang = (typeof LANGS)[number];
export const asLang = (v: unknown): Lang => (LANGS as readonly string[]).includes(String(v)) ? (v as Lang) : 'en';

type L = Record<Lang, string>;
export const CATEGORY_LABELS: Record<string, L> = {
  CONSULTATION: { en: 'Consultation', ar: 'كشف / استشارة', fr: 'Consultation', es: 'Consulta' },
  MEDICATION: { en: 'Medication', ar: 'أدوية', fr: 'Médicaments', es: 'Medicamentos' },
  LAB: { en: 'Lab tests', ar: 'تحاليل', fr: 'Analyses', es: 'Análisis' },
  IMAGING: { en: 'Imaging', ar: 'أشعة', fr: 'Imagerie', es: 'Imágenes' },
  DENTAL: { en: 'Dental', ar: 'أسنان', fr: 'Dentaire', es: 'Dental' },
  THERAPY: { en: 'Therapy', ar: 'علاج طبيعي / علاج', fr: 'Thérapie', es: 'Terapia' },
  NURSING: { en: 'Nursing', ar: 'تمريض', fr: 'Soins infirmiers', es: 'Enfermería' },
  PROCEDURE: { en: 'Procedure', ar: 'إجراء طبي', fr: 'Intervention', es: 'Procedimiento' },
  EQUIPMENT: { en: 'Equipment', ar: 'أجهزة ومستلزمات', fr: 'Matériel', es: 'Equipo' },
  TRAVEL: { en: 'Travel for care', ar: 'مواصلات للعلاج', fr: 'Déplacement', es: 'Viaje' },
  INSURANCE_PREMIUM: { en: 'Insurance premium', ar: 'قسط تأمين', fr: "Prime d'assurance", es: 'Prima de seguro' },
  OTHER: { en: 'Other', ar: 'أخرى', fr: 'Autre', es: 'Otro' },
};
export const KIND_LABELS: Record<string, L> = {
  EXPENSE: { en: 'Expense', ar: 'مصروف', fr: 'Dépense', es: 'Gasto' },
  REIMBURSEMENT: { en: 'Reimbursement', ar: 'استرداد', fr: 'Remboursement', es: 'Reembolso' },
  REFUND: { en: 'Refund from provider', ar: 'استرجاع من مقدم الخدمة', fr: 'Remboursement du prestataire', es: 'Devolución del proveedor' },
  INSURANCE_CONTRIBUTION: { en: 'Insurance contribution', ar: 'مساهمة التأمين', fr: "Participation de l'assurance", es: 'Aportación del seguro' },
};
export const STATE_LABELS: Record<string, L> = {
  PAID: { en: 'Paid', ar: 'مدفوع', fr: 'Payé', es: 'Pagado' },
  OUTSTANDING: { en: 'Outstanding', ar: 'مستحق (لم يُدفع)', fr: 'En attente', es: 'Pendiente' },
  POSSIBLE_DUPLICATE: { en: 'Possible duplicate (not counted)', ar: 'تكرار محتمل (غير محسوب)', fr: 'Doublon possible (non compté)', es: 'Posible duplicado (no contado)' },
  VOIDED: { en: 'Removed', ar: 'ملغي', fr: 'Retiré', es: 'Eliminado' },
  ACTIVE: { en: 'Counted', ar: 'محسوب', fr: 'Compté', es: 'Contado' },
};
export const HEADERS: Record<string, L> = {
  date: { en: 'Date', ar: 'التاريخ', fr: 'Date', es: 'Fecha' },
  person: { en: 'Person', ar: 'الشخص', fr: 'Personne', es: 'Persona' },
  kind: { en: 'Type', ar: 'النوع', fr: 'Type', es: 'Tipo' },
  category: { en: 'Category', ar: 'الفئة', fr: 'Catégorie', es: 'Categoría' },
  provider: { en: 'Provider', ar: 'مقدم الخدمة', fr: 'Prestataire', es: 'Proveedor' },
  amount: { en: 'Amount', ar: 'المبلغ', fr: 'Montant', es: 'Importe' },
  currency: { en: 'Currency', ar: 'العملة', fr: 'Devise', es: 'Moneda' },
  status: { en: 'Status', ar: 'الحالة', fr: 'Statut', es: 'Estado' },
  counted: { en: 'Counted in totals', ar: 'داخل الإجماليات', fr: 'Inclus dans les totaux', es: 'Incluido en totales' },
  source: { en: 'Source', ar: 'المصدر', fr: 'Source', es: 'Origen' },
  yes: { en: 'yes', ar: 'نعم', fr: 'oui', es: 'sí' },
  no: { en: 'no', ar: 'لا', fr: 'non', es: 'no' },
  self: { en: 'Myself', ar: 'أنا', fr: 'Moi', es: 'Yo' },
  patientEntered: { en: 'Patient-entered estimate (not a provider invoice)', ar: 'مُدخل من المريض (ليس فاتورة مقدم خدمة)', fr: 'Saisi par le patient (pas une facture)', es: 'Introducido por el paciente (no es factura)' },
};
export const POLICY_TEXT: L = {
  en: 'These are private, patient-entered records. They are kept separate from provider invoices, settled payments and any institution\'s books, and are never shared with providers. Each currency is totalled on its own: Kiorly does not convert between currencies.',
  ar: 'هذه سجلات خاصة يدخلها المريض بنفسه. تُحفظ منفصلة عن فواتير مقدمي الخدمة والمدفوعات المسوّاة ودفاتر أي مؤسسة، ولا تُشارَك مع مقدمي الخدمة. كل عملة تُجمع على حدة: كيورلي لا تحوّل بين العملات.',
  fr: "Ces enregistrements sont privés et saisis par le patient. Ils sont séparés des factures des prestataires, des paiements réglés et des comptes de toute institution, et ne sont jamais partagés. Chaque devise est totalisée séparément : Kiorly ne convertit pas les devises.",
  es: 'Son registros privados introducidos por el paciente. Se mantienen separados de las facturas de proveedores, los pagos liquidados y la contabilidad de cualquier institución, y nunca se comparten. Cada moneda se suma por separado: Kiorly no convierte entre monedas.',
};
export const pick = (m: Record<string, L>, key: string, lang: Lang): string => m[key]?.[lang] ?? key;
const n2 = (minor: number) => (minor / 100).toFixed(2);
/** One accessible sentence per currency, for screen readers and plain-text export. */
export function summarySentence(lang: Lang, cur: string, t: { grossPaidMinor: number; reimbursedMinor: number; refundedMinor: number; netMinor: number; outstandingMinor: number }): string {
  const a = `${n2(t.grossPaidMinor)} ${cur}`, r = `${n2(t.reimbursedMinor + t.refundedMinor)} ${cur}`, nn = `${n2(t.netMinor)} ${cur}`, o = `${n2(t.outstandingMinor)} ${cur}`;
  switch (lang) {
    case 'ar': return `المدفوع الإجمالي ${a}، الاستردادات والمرتجعات ${r}، الصافي ${nn}، مستحق لم يُدفع بعد ${o}.`;
    case 'fr': return `Total payé ${a}, remboursements et retours ${r}, net ${nn}, en attente ${o}.`;
    case 'es': return `Total pagado ${a}, reembolsos y devoluciones ${r}, neto ${nn}, pendiente ${o}.`;
    default: return `Total paid ${a}, reimbursements and refunds ${r}, net ${nn}, outstanding ${o}.`;
  }
}
