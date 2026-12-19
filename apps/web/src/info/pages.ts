// The patient information pages. One entry here plus its words in content.{en,ar}.json is a page: no new component.
// `flag` decides "open" from the control plane, fail closed. `to` is where an open page continues; without it the page offers an account.
import { FileText, FolderLock, LifeBuoy, Lock, MessageSquareWarning, Signal, Undo2, Activity, CircleHelp, CreditCard, FlaskConical, HeartPulse, IdCard, Info, LayoutGrid, Mail, MessageCircle, Pill, ScanLine, ShieldCheck, Smartphone, Stethoscope, Building2, Plane, Users, Video, ListTree, PersonStanding, BellRing, Briefcase, Route as RouteIcon, type LucideIcon } from "lucide-react";
import { SurgicalIcon, ToothIcon } from "@/components/icons/care";

export interface InfoPageDef { slug: string; icon: LucideIcon | typeof ToothIcon; flag?: string; to?: string; soon?: boolean; /** a trust or policy page: one action only (contact), no sign-up prompt */ trust?: boolean; related: string[] }

export const INFO_PAGES: readonly InfoPageDef[] = [
  { slug: "discover", icon: LayoutGrid, related: [] },
  { slug: "doctors", icon: Stethoscope, to: "/search", related: ["clinics", "specialties", "telemedicine"] },
  { slug: "specialties", icon: ListTree, to: "/search", related: ["anatomy", "doctors", "clinics"] },
  { slug: "anatomy", icon: PersonStanding, to: "/search", related: ["specialties", "doctors"] },
  { slug: "clinics", icon: Building2, to: "/search", related: ["doctors", "payments", "insurance"] },
  { slug: "pharmacy", icon: Pill, flag: "kiorly.pharmacy_orders", to: "/pharmacy", related: ["doctors", "payments", "family"] },
  { slug: "laboratory", icon: FlaskConical, flag: "kiorly.lab_bookings", to: "/lab", related: ["radiology", "health-passport"] },
  { slug: "radiology", icon: ScanLine, flag: "kiorly.radiology_bookings", to: "/imaging", related: ["laboratory", "health-passport"] },
  { slug: "dental", icon: ToothIcon, flag: "dental.patient_app", to: "/dental", related: ["family", "payments", "insurance"] },
  { slug: "nursing", icon: HeartPulse, flag: "kiorly.home_visits", to: "/care", related: ["physiotherapy", "family"] },
  { slug: "physiotherapy", icon: Activity, flag: "kiorly.home_visits", to: "/care", related: ["nursing", "doctors"] },
  { slug: "telemedicine", icon: Video, flag: "kiorly.telemedicine", to: "/telemedicine", related: ["doctors", "pharmacy"] },
  { slug: "surgery", icon: SurgicalIcon, flag: "kiorly.surgical_care", to: "/surgical-care", related: ["medical-tourism", "insurance", "payments"] },
  { slug: "medical-tourism", icon: Plane, soon: true, related: ["surgery", "payments"] },
  { slug: "health-passport", icon: IdCard, flag: "kiorly.health_passport", to: "/passport", related: ["family", "laboratory", "radiology"] },
  { slug: "health-vault", icon: FolderLock, related: ["health-passport", "family", "how-it-works"] },
  { slug: "how-it-works", icon: RouteIcon, related: ["health-vault", "health-passport", "early-access"] },
  { slug: "early-access", icon: BellRing, related: ["how-it-works", "download", "trust"] },
  { slug: "for-business", icon: Briefcase, related: ["about", "contact"] },
  { slug: "family", icon: Users, related: ["health-passport", "nursing", "pharmacy"] },
  { slug: "insurance", icon: ShieldCheck, related: ["payments", "clinics"] },
  { slug: "payments", icon: CreditCard, related: ["insurance", "clinics"] },
  { slug: "assistant", icon: MessageCircle, soon: true, related: ["doctors", "help"] },
  { slug: "download", icon: Smartphone, soon: true, related: ["health-passport", "help"] },
  { slug: "help", icon: CircleHelp, to: "/help/cases", related: ["contact"] },
  { slug: "about", icon: Info, related: ["contact", "download"] },
  { slug: "contact", icon: Mail, related: ["help", "about"] },
  // trust pages: honest structure, no approved legal text is invented (see content.*.json). Linked from the footer.
  { slug: "privacy", icon: Lock, trust: true, related: ["data-access", "terms"] },
  { slug: "terms", icon: FileText, trust: true, related: ["privacy", "refunds"] },
  { slug: "support", icon: LifeBuoy, trust: true, related: ["complaints", "status", "contact"] },
  { slug: "complaints", icon: MessageSquareWarning, trust: true, related: ["support", "refunds"] },
  { slug: "refunds", icon: Undo2, trust: true, related: ["terms", "complaints"] },
  { slug: "data-access", icon: FolderLock, trust: true, related: ["privacy", "support"] },
  { slug: "status", icon: Signal, trust: true, related: ["trust", "support", "contact"] },
  { slug: "trust", icon: ShieldCheck, trust: true, related: ["privacy", "data-access", "status", "support"] },
];

export type InfoSlug = (typeof INFO_PAGES)[number]["slug"];
export const infoPage = (slug: string) => INFO_PAGES.find((p) => p.slug === slug)!;
