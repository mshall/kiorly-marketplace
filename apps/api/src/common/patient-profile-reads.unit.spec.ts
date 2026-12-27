import { ServiceUnavailableException } from '@nestjs/common';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { sanitizePlatformZoneRead } from '@kiorly/platform/service-ports/platform-zone-read-policy';
import { PatientProfileReads, PatientProfileZoneReads, registerLocalPatientProfileReader } from './patient-profile-reads';

/**
 * AH-C2 P12-11a: every Marketplace read of PatientProfile that the merged P12-10 allow-list covers goes through ZoneReads.of('PatientProfile').
 * In the monolith the reader is the owner's delegate; the spec checks every call the helper makes against the owner's own policy.
 * FIXTURE_TESTED (no database). Synthetic subjects only.
 */
const FULL = { id: 'x', sub: 's1', market: 'EG', preferredLocale: 'ar', nameEn: 'N', nameAr: 'N', phone: '+0', email: 'e@x', dateOfBirth: null, gender: 'male', nationalIdEnc: 'c', nationalIdHash: 'h', noShowCount: 1, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
const delegate = (rows: Record<string, unknown>[]) => ({
  findUnique: jest.fn(async (a: { where: { sub: string } }) => rows.find((r) => r.sub === a.where.sub) ?? null),
  findFirst: jest.fn(async () => rows[0] ?? null),
  findMany: jest.fn(async (a: { where: { sub: { in: string[] } } }) => rows.filter((r) => a.where.sub.in.includes(r.sub as string))),
  count: jest.fn(async () => rows.length),
});
const withLocal = (rows: Record<string, unknown>[]) => {
  const d = delegate(rows);
  const reads = new ZoneReads();
  registerLocalPatientProfileReader(reads, { patientProfile: d } as never, {});
  return { reads, d, profiles: new PatientProfileReads(reads) };
};

describe('local PatientProfile reader', () => {
  it('is the owner delegate, registered when owner-read-platform is local, and NOT registered when it is remote (the signed owner client answers instead)', () => {
    const d = delegate([]);
    const local = new ZoneReads(); registerLocalPatientProfileReader(local, { patientProfile: d } as never, {});
    expect(local.of('PatientProfile')).toBe(d);
    const remote = new ZoneReads(); registerLocalPatientProfileReader(remote, { patientProfile: d } as never, { SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE: 'true' });
    expect(remote.has('PatientProfile')).toBe(false);
  });
  it('the Nest adapter registers it on module init', () => {
    const reads = new ZoneReads();
    new PatientProfileZoneReads({ patientProfile: delegate([]) } as never, reads).onModuleInit();
    expect(reads.has('PatientProfile')).toBe(true);
  });
  it('every call the helper makes is accepted by the OWNER policy (sanitizePlatformZoneRead), so a separated owner serves it too; a wider call is refused with a typed error', async () => {
    const seen: Array<{ op: string; args: unknown }> = [];
    const rec = (op: string) => async (args: unknown) => { seen.push({ op, args }); return op === 'findMany' ? [] : null; };
    const reads = new ZoneReads(); reads.provide('PatientProfile', { findUnique: rec('findUnique'), findMany: rec('findMany') } as never);
    const p = new PatientProfileReads(reads);
    await p.marketOf('s1'); await p.exists('s1'); await p.factsOf(Array.from({ length: 230 }, (_, i) => `s${i}`)); await p.localesOf('EG', ['a']);
    expect(seen.length).toBe(2 + 3 + 1);
    for (const c of seen) expect(() => sanitizePlatformZoneRead('PatientProfile', c.op, c.args)).not.toThrow();
    const refused = (a: unknown) => { try { sanitizePlatformZoneRead('PatientProfile', 'findMany', a); } catch (e) { return (e as { status: number }).status; } return 0; };
    expect(refused({ where: { sub: { in: ['a'] }, market: 'EG' } })).toBe(403); // the old R14 shape
    expect(refused({ where: { sub: { in: ['a'] } }, select: { deletedAt: true } })).toBe(403);
    expect(refused({ where: { sub: { in: Array.from({ length: 101 }, (_, i) => `s${i}`) } } })).toBe(400); // the old chunk of 3000
    expect(refused({ where: { sub: { in: ['a'] } }, orderBy: { sub: 'asc' } })).toBe(403);
  });
});

describe('PatientProfileReads helper', () => {
  it('marketOf: the profile market, null when there is no profile; asks for market only', async () => {
    const { profiles, d } = withLocal([FULL]);
    expect(await profiles.marketOf('s1')).toBe('EG');
    expect(await profiles.marketOf('missing')).toBeNull();
    expect(d.findUnique).toHaveBeenCalledWith({ where: { sub: 's1' }, select: { market: true } });
  });
  it('exists: select sub only', async () => {
    const { profiles, d } = withLocal([FULL]);
    expect(await profiles.exists('s1')).toBe(true);
    expect(await profiles.exists('nope')).toBe(false);
    expect(d.findUnique).toHaveBeenCalledWith({ where: { sub: 's1' }, select: { sub: true } });
  });
  it('localesOf: chunks of 100 (the allow-list cap), market filtered by the caller, same result as the old single query', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ ...FULL, sub: `s${i}`, market: i % 2 ? 'AE' : 'EG', preferredLocale: i % 3 ? 'en' : 'ar' }));
    const { profiles, d } = withLocal(rows);
    const out = await profiles.localesOf('EG', rows.map((r) => r.sub as string));
    expect(d.findMany).toHaveBeenCalledTimes(3);
    for (const c of d.findMany.mock.calls) expect((c[0] as any).where.sub.in.length).toBeLessThanOrEqual(100);
    expect(out.size).toBe(125);
    expect(out.get('s0')).toBe('ar'); expect(out.has('s1')).toBe(false);
  });
  it('fails closed: no reader registered gives the typed 503, never a default market or an empty result', async () => {
    const profiles = new PatientProfileReads(new ZoneReads());
    await expect(profiles.marketOf('s1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(profiles.exists('s1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(profiles.localesOf('EG', ['s1'])).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('fails closed: an owner error propagates (no swallow, no default)', async () => {
    const reads = new ZoneReads();
    reads.provide('PatientProfile', { findUnique: async () => { throw new Error('owner down'); } } as never);
    await expect(new PatientProfileReads(reads).marketOf('s1')).rejects.toThrow('owner down');
  });
});
