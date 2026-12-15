// The patient-facing service directory of the landing page. A new category is one entry here plus its two words in lp.*.json: no new component.
// `flag` decides availability from the control plane, fail closed: no flag answer means "coming soon", never "available".
import { Activity, FlaskConical, HeartPulse, IdCard, Pill, ScanLine, ShieldCheck, Stethoscope, Video, type LucideIcon } from "lucide-react";
import { SurgicalIcon, ToothIcon } from "@/components/icons/care";

export interface CareEntry { id: string; icon: LucideIcon; to: string; flag?: string; info?: string }

export const CARE_DIRECTORY: CareEntry[] = [
  { id: "doctors", icon: Stethoscope, to: "/search" },
  { id: "tele", info: "/telemedicine", icon: Video, to: "/telemedicine", flag: "kiorly.telemedicine" },
  { id: "labs", info: "/laboratory", icon: FlaskConical, to: "/lab", flag: "kiorly.lab_bookings" },
  { id: "imaging", info: "/radiology", icon: ScanLine, to: "/imaging", flag: "kiorly.radiology_bookings" },
  { id: "pharmacies", info: "/pharmacy", icon: Pill, to: "/pharmacy", flag: "kiorly.pharmacy_orders" },
  { id: "dental", info: "/dental", icon: ToothIcon, to: "/dental", flag: "dental.patient_app" },
  { id: "nursing", info: "/nursing", icon: HeartPulse, to: "/care", flag: "kiorly.home_visits" },
  { id: "physio", info: "/physiotherapy", icon: Activity, to: "/care", flag: "kiorly.home_visits" },
  { id: "surgical", info: "/surgery", icon: SurgicalIcon, to: "/surgical-care", flag: "kiorly.surgical_care" },
  { id: "records", info: "/health-passport", icon: ShieldCheck, to: "/records", flag: "kiorly.record_vault" },
  { id: "passport", info: "/health-passport", icon: IdCard, to: "/passport", flag: "kiorly.health_passport" },
];

/** Surgical case journey as the patient sees it. `travel` appears only where medical travel is verified and enabled (it is not today). */
export const SURGICAL_STEPS: { id: string; owner: "you" | "kiorex" | "provider"; travelOnly?: boolean }[] = [
  { id: "discover", owner: "you" },
  { id: "inquiry", owner: "you" },
  { id: "assessment", owner: "provider" },
  { id: "quote", owner: "provider" },
  { id: "consent", owner: "provider" },
  { id: "travel", owner: "kiorex", travelOnly: true },
  { id: "procedure", owner: "provider" },
  { id: "followup", owner: "provider" },
];

export const ECOSYSTEM: { id: string; icon: LucideIcon }[] = [
  { id: "clinics", icon: Stethoscope },
  { id: "dental", icon: ToothIcon },
  { id: "labs", icon: FlaskConical },
  { id: "radiology", icon: ScanLine },
  { id: "pharmacy", icon: Pill },
  { id: "nursing", icon: HeartPulse },
  { id: "surgical", icon: SurgicalIcon },
];
