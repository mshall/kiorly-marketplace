import { hasField, type CompletenessRecordExtended, type RequirementField } from '@kiorly/patient-identity';

/**
 * V4.3 sections 20-22: the fields a person must have on their own record before a surgical case is opened, checked with the shared registration rules.
 * Delegated default (reversible): name, date of birth and sex. SURGICAL_INTAKE_REQUIRED_FIELDS replaces the list; an empty value switches the check off.
 * High-assurance identity is a separate, later gate (readiness approval), so nobody needs an identity document just to ask a question.
 */
const SUPPORTED = ['name', 'dob', 'sex', 'mobile'] as const;

export function surgicalIntakeRequiredFields(env: Record<string, string | undefined> = process.env): RequirementField[] {
  const raw = env.SURGICAL_INTAKE_REQUIRED_FIELDS ?? 'name,dob,sex';
  const fields = raw.split(',').map((f) => f.trim()).filter(Boolean);
  const unknown = fields.filter((f) => !(SUPPORTED as readonly string[]).includes(f));
  // A typo must not silently drop a requirement.
  if (unknown.length) throw new Error(`SURGICAL_INTAKE_REQUIRED_FIELDS: unsupported field ${unknown.join(', ')}`);
  return fields as RequirementField[];
}

export type IntakePerson = { nameEn?: string | null; nameAr?: string | null; dateOfBirth?: Date | null; gender?: string | null; phone?: string | null } | null;

export function missingSurgicalIntakeFields(p: IntakePerson, required = surgicalIntakeRequiredFields()): RequirementField[] {
  const record = {
    nameEn: p?.nameEn ?? undefined, nameAr: p?.nameAr ?? undefined, dob: p?.dateOfBirth?.toISOString().slice(0, 10),
    sex: p?.gender?.toLowerCase() ?? undefined, mobileE164: p?.phone ?? undefined,
  } as unknown as CompletenessRecordExtended;
  return required.filter((f) => !hasField(record, f));
}
