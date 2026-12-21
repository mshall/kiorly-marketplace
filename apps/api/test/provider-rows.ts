import { normalizeText } from '@kiorly/platform/safety/safety-public';

/**
 * The Provider projection row (a provider-owned table of the shared database) for a published listing DTO (the shape FakeKiorly.provider builds). Stage 4: the
 * provider service owns the mapping; this is the test-side equivalent, used by the harness's seedProvider and by the standalone fake-provider server (CI site audit).
 */
export function providerRowFromDto(dto: any) {
  const p = dto.provider ?? {}; const c = dto.clinic ?? {};
  const fees: Array<{ amount: number; currency?: string; depositRequired?: boolean; depositAmount?: number }> = Array.isArray(p.fees) ? p.fees : [];
  const minors = fees.map((f) => Math.round(Number(f.amount) * 100)).filter((n) => Number.isFinite(n));
  const specialty = normalizeText(String(p.specialty ?? c.clinicalSpecialty ?? '')).replace(/\s+/g, '_') || null;
  const profession = ['PHYSICIAN', 'DENTIST', 'PHYSIOTHERAPIST', 'NURSE'].includes(String(dto.profession ?? '').toUpperCase()) ? String(dto.profession).toUpperCase() : null;
  return {
    id: String(dto.listingId), tenantId: dto.tenantId ?? null, clinicId: String(dto.clinicId), clinicianId: String(dto.clinicianId), status: String(dto.status), sourceVersion: String(dto.updatedAt ?? ''),
    ...(typeof dto.market === 'string' && /^[A-Za-z]{2}$/.test(dto.market.trim()) ? { market: dto.market.trim().toUpperCase() } : {}),
    profession, edition: ['CLINIC', 'NURSE'].includes(String(dto.edition ?? '').toUpperCase()) ? String(dto.edition).toUpperCase() : null,
    careType: profession === 'PHYSIOTHERAPIST' ? 'PHYSIOTHERAPY' : profession === 'NURSE' ? 'HOME_NURSING' : 'DOCTORS',
    serviceLocations: (Array.isArray(dto.serviceLocations) && dto.serviceLocations.length ? dto.serviceLocations : ['IN_CLINIC']).map((x: unknown) => String(x).toUpperCase()),
    coverageDistricts: Array.isArray(dto.coverageDistricts) ? dto.coverageDistricts.map(String) : [], assignsClinician: Boolean(dto.assignsClinician ?? p.assignsClinician),
    verificationRegister: (dto.verification?.register ?? null) as string | null,
    nameEn: p.displayNameEn ?? null, nameAr: p.displayNameAr ?? null, clinicNameEn: c.nameEn ?? null, clinicNameAr: c.nameAr ?? null, specialty,
    subSpecialties: Array.isArray(p.subSpecialties) ? p.subSpecialties.map(String) : [], languages: Array.isArray(p.languages) ? p.languages.map((x: string) => String(x).toLowerCase()) : [],
    gender: p.gender ? String(p.gender).toUpperCase() : null, governorate: p.governorate ?? c.governorate ?? null, area: p.area ?? c.area ?? null, latitude: c.latitude ?? null, longitude: c.longitude ?? null,
    minFeeMinor: minors.length ? Math.min(...minors) : null, maxFeeMinor: minors.length ? Math.max(...minors) : null, currency: fees[0]?.currency ?? 'EGP',
    acceptsDeposit: Boolean(p.acceptsDeposit ?? p.depositRequired ?? fees.some((f) => f.depositRequired || f.depositAmount)), raw: dto,
    searchText: normalizeText([p.displayNameEn, p.displayNameAr, c.nameEn, c.nameAr, specialty, p.area ?? c.area, p.governorate ?? c.governorate, ...fees.map((f: any) => f.nameEn)].filter(Boolean).join(' ')),
  };
}
