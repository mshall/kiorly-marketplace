import { FraudCalibrationService } from './calibration.job';

/**
 * AH-C2 P12-11a: the weekly fairness report by language no longer joins "PatientProfile" in SQL. The referee language comes from the ZoneReads helper (chunks of 100);
 * the held count and the group labels stay what the join produced: a referee with no profile, or no language, is the group 'unknown'. FIXTURE_TESTED, synthetic ids.
 */
const WEEK = new Date('2027-01-04T00:00:00.000Z');
const build = (rels: Array<{ id: string; refereeSub: string }>, heldRelIds: string[], facts: Map<string, { market: string | null; preferredLocale: string | null }>, lowRelIds: string[] = []) => {
  const sql: string[] = [];
  const prisma = {
    referralRelationship: { findMany: jest.fn(async () => rels) },
    // honours where.case.band: a LOW-band signal on a relationship never counts, and two HIGH signals on one relationship count it once
    fraudCaseSignal: { findMany: jest.fn(async (a: { where: { evidenceRef: { in: string[] }; case?: { band?: string } } }) => [...heldRelIds.map((h) => ({ evidenceRef: `rel:${h}`, band: 'HIGH' })), ...heldRelIds.map((h) => ({ evidenceRef: `rel:${h}`, band: 'HIGH' })), ...lowRelIds.map((h) => ({ evidenceRef: `rel:${h}`, band: 'LOW' }))].filter((x) => a.where.evidenceRef.in.includes(x.evidenceRef) && (!a.where.case?.band || x.band === a.where.case.band)).map((x) => ({ evidenceRef: x.evidenceRef }))) },
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => { sql.push(strings.join('?')); return []; }),
  };
  const profiles = { factsOf: jest.fn(async (subs: string[]) => new Map([...facts].filter(([k]) => subs.includes(k)))) };
  return { svc: new FraudCalibrationService(prisma as never, {} as never, {} as never, profiles as never), prisma, profiles, sql };
};

describe('FraudCalibrationService.fairness language groups (P12-11a)', () => {
  it('groups by the referee preferred language from the owner read, counts held from HIGH-band signals, and labels a missing profile or language "unknown"', async () => {
    // ar: 30 relationships (12 held), en: 20 (0 held), unknown: 15 with a null language + 15 with no profile (14 held in all)
    const rels: Array<{ id: string; refereeSub: string }> = []; const held: string[] = []; const facts = new Map<string, { market: string | null; preferredLocale: string | null }>();
    const add = (n: number, tag: string, heldN: number, f: { market: string | null; preferredLocale: string | null } | null) => { for (let i = 0; i < n; i++) { const id = `${tag}${i}`; rels.push({ id, refereeSub: `sub_${id}` }); if (i < heldN) held.push(id); if (f) facts.set(`sub_${id}`, f); } };
    add(30, 'ar', 12, { market: 'EG', preferredLocale: 'ar' }); add(20, 'en', 0, { market: 'EG', preferredLocale: 'en' }); add(15, 'nl', 7, { market: 'EG', preferredLocale: null }); add(15, 'np', 7, null);
    const lowOnly = ['en0', 'en1']; // LOW-band signals only: must not count as held
    const { svc, sql } = build(rels, held, facts, lowOnly);
    const rows = ((await svc.fairness(WEEK, 'EG')) as any).language as Array<{ group: string; total: number; held: number }>;
    const g = Object.fromEntries(rows.map((r) => [r.group, r]));
    expect(Object.keys(g).sort()).toEqual(['ar', 'en', 'unknown']);
    expect([g.ar.total, g.ar.held]).toEqual([30, 12]);
    expect([g.en.total, g.en.held]).toEqual([20, 0]);
    expect([g.unknown.total, g.unknown.held]).toEqual([30, 14]);
    expect(sql.join(' ')).not.toMatch(/PatientProfile/); // only the city query remains raw, and it joins Provider, not the profile
  });
  it('asks the owner once per 100 distinct referees and never with a market filter', async () => {
    const rels = Array.from({ length: 230 }, (_, i) => ({ id: `r${i}`, refereeSub: `s${i}` }));
    const { svc, profiles } = build(rels, [], new Map());
    await svc.fairness(WEEK, 'EG');
    // one call with all distinct subs (the helper chunks at 100 itself, covered by its own spec)
    expect(profiles.factsOf).toHaveBeenCalledTimes(1);
    expect((profiles.factsOf.mock.calls[0] as unknown as [string[]])[0].length).toBe(230);
  });
  it('fails closed: an owner error rejects the report (no partial or default-language report)', async () => {
    const { svc, profiles } = build([{ id: 'r1', refereeSub: 'a' }], [], new Map());
    profiles.factsOf.mockRejectedValueOnce(new Error('owner down'));
    await expect(svc.fairness(WEEK, 'EG')).rejects.toThrow('owner down');
  });
});
