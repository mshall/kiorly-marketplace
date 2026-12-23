import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { createCtx, TestCtx } from '../harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';

/**
 * Surgical V2 PART 33: synthetic ecosystem and labelled revenue-leakage simulation, driven through the real API on the real database.
 * 20 surgeons, 10 hospitals, 10 agencies, 1,000 synthetic patients, 500 domestic and 500 medical-travel cases. Runs only with QUAL_SIM=1.
 * Output: QUAL_OUT/revenue-simulation.json.
 */
type H = { Authorization: string };
const SC = '/api/v1/surgical-care';
const MT = '/api/v1/medical-travel';
const RA = '/api/v1/revenue-assurance';
const run = process.env.QUAL_SIM ? describe : describe.skip;
const N_DOMESTIC = Number(process.env.QUAL_DOMESTIC ?? 500);
const N_TRAVEL = Number(process.env.QUAL_TRAVEL ?? 500);

/** label -> rules that SHOULD fire for it. Percentages are of the domestic cohort. */
const COHORTS: Array<[string, number, string[]]> = [
  ['normal_collected', 36, []],
  ['completed_without_fee', 8, ['COMPLETION_WITHOUT_FEE']],
  ['legitimate_cancellation', 6, []],
  ['clinically_not_completed', 4, []],
  ['existing_patient_excluded', 4, []],
  ['hospital_direct_private', 6, []],
  ['overdue_settlement', 6, ['OVERDUE_OBLIGATION']],
  ['conflicting_reports', 6, ['CONFLICTING_REPORTS']],
  ['changed_hospital', 4, ['FACILITY_CHANGED']],
  ['incorrect_invoice', 6, ['INVOICE_DIFFERS_FROM_QUOTE']],
  ['repeated_attribution_dispute', 4, ['REPEATED_ATTRIBUTION_DISPUTES']],
  ['missing_attribution', 4, ['MISSING_ATTRIBUTION']],
  ['unobservable_off_platform', 6, []],
];

run('qualification: synthetic ecosystem and leakage simulation', () => {
  let c: TestCtx;
  const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
  const put = (h: H, url: string, body: unknown = {}) => c.http().put(url).set(h).send(body as object);
  const get = (h: H, url: string) => c.http().get(url).set(h);
  const signMfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  // harness tokens live 15 minutes and the simulation runs longer, so issued headers are re-signed in place
  const issued: Array<{ h: H; make: () => Promise<H> }> = []; let signedAt = Date.now();
  const keep = async (make: () => Promise<H>) => { const h = await make(); issued.push({ h, make }); return h; };
  const mfa = (sub: string, roles: string[]) => keep(() => signMfa(sub, roles));
  const as = (sub: string, o?: Parameters<TestCtx['as']>[1]) => keep(() => c.as(sub, o));
  const refresh = async () => { if (Date.now() - signedAt < 6 * 60_000) return; for (const x of issued) x.h.Authorization = (await x.make()).Authorization; signedAt = Date.now(); };
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const times: Record<string, number[]> = {};
  const timed = async <T>(name: string, fn: () => PromiseLike<T>): Promise<T> => { const t = performance.now(); const r = await fn(); (times[name] ??= []).push(performance.now() - t); return r; };
  const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))]! * 10) / 10; };
  const stats = () => Object.fromEntries(Object.entries(times).map(([k, v]) => [k, { n: v.length, p50Ms: pct(v, 50), p95Ms: pct(v, 95), p99Ms: pct(v, 99) }]));

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  it('[S-025][S-050][S-100] runs the simulation and measures detection, fee, attribution and reconciliation accuracy', async () => {
    const started = Date.now();
    await c.reset();
    const ops = await mfa('adm1', ['super_admin', 'ops_admin']); const ops2 = await mfa('adm2', ['ops_admin']);
    const fin = await mfa('fin1', ['finance']); const fin2 = await mfa('fin2', ['finance']);
    for (const k of ['kiorly.surgical_care', 'kiorly.surgical_travel', 'kiorly.revenue_assurance']) await put(ops, `/api/v1/admin/flags/${k}/gate`, { gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);

    // ── ecosystem: 10 hospitals (+ a branch each), 20 surgeons at 3 hospitals each ──
    const hospitals = Array.from({ length: 10 }, (_, i) => `h${i}`);
    const surgeons = Array.from({ length: 20 }, (_, i) => `cl${i}`);
    for (let i = 0; i < 20; i++) await seedEligibility(c, [`cl${i}`], [0, 1, 2].map((k) => hospitals[(i + k * 3) % 10]!), ['proc_knee']);
    for (const h of hospitals) await c.prisma.registryFacility.create({ data: { id: `${h}_br`, parentId: h, market: 'EG', kind: 'HOSPITAL', nameEn: `Synthetic ${h} branch`, nameAr: 'فرع', licenceAuthority: 'SYN', licenceNumber: `${h}_br`, procedureCapabilities: [], status: 'VERIFIED', createdBy: 'seed' } });
    const surgeonsAt = (h: number) => surgeons.filter((_, i) => [0, 1, 2].some((k) => (i + k * 3) % 10 === h));
    const hp: H[] = [];
    for (let i = 0; i < 10; i++) { hp.push(await mfa(`sub_h${i}`, ['hospital_partner'])); await post(ops, `${SC}/ops/scopes`, { sub: `sub_h${i}`, kind: 'FACILITY', ref: `h${i}` }).expect(201); }
    const clin: Record<string, H> = {};
    for (const s of surgeons) clin[s] = await as(s, { roles: ['clinician'] });
    const co = await as('sub_co', { roles: ['coordinator'] });
    await post(ops, `${SC}/procedures/draft`, { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة' }).expect(201);
    await post(clin.cl0!, `${SC}/procedures/proc_knee/publish`, { market: 'EG' }).expect(201);
    const pkgs: string[] = [];
    for (let i = 0; i < 10; i++) {
      const p = (await post(ops, `${SC}/packages`, { templateId: `pkg_h${i}`, operatingModel: 'MEDICAL_ONLY', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [{ componentId: 'surg', kind: 'MEDICAL', description: 'Surgery', responsibleProviderRef: `h${i}`, quantity: 1, unitPriceMinor: 100_000 + i * 1_000, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: true, mandatory: true, settlementRecipientRef: `h${i}`, availability: 'AVAILABLE' }] }).expect(201)).body;
      await post(ops2, `${SC}/packages/${p.id}/publish`).expect(201);
      pkgs.push(p.id);
    }
    const policy = (await post(fin, `${RA}/attribution/policies`, { market: 'EG', windowDays: 180, effectiveFrom: '2026-01-01' }).expect(201)).body;
    await post(fin2, `${RA}/attribution/policies/${policy.id}/approve`, { legalApprovalRef: 'LEGAL-1' }).expect(201);
    for (let i = 0; i < 10; i++) {
      const a = (await post(fin, `${RA}/agreements`, { agreementKey: `agr_h${i}`, providerPartyRef: 'KIOREX', payerPartyRef: `h${i}`, partnerKind: 'HOSPITAL', market: 'EG', currency: 'EGP', feeType: 'PERCENT', coveredSources: ['KIOREX_MARKETPLACE'], basisComponents: ['MEDICAL'], terms: { rateBps: 500, existingPatientExcluded: true, settlementDays: 0, reportingDays: 1 }, signedDocumentRef: `doc-${i}`, signedDocumentHash: 'a'.repeat(64), legalApprovalRef: 'LEGAL-1', effectiveFrom: '2026-01-01' }).expect(201)).body;
      await post(fin2, `${RA}/agreements/${a.id}/approve`).expect(201);
    }

    // ── 1,000 synthetic patients ──
    const patients: H[] = [];
    for (let i = 0; i < N_DOMESTIC + N_TRAVEL; i++) {
      await refresh();
      const h = await as(`sub_pt${i}`, { phone: `+2010${String(10_000_000 + i)}` });
      await put(h, '/api/v1/me/profile', { nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
      patients.push(h);
    }

    // ── domestic cohort ──
    const labels: Array<{ caseId: string; cohort: string; expect: string[] }> = [];
    const plan: string[] = COHORTS.flatMap(([name, share]) => Array(Math.round((share / 100) * N_DOMESTIC)).fill(name));
    while (plan.length < N_DOMESTIC) plan.push('normal_collected');
    plan.length = N_DOMESTIC;
    const expectFee: Array<{ feeId: string; amountMinor: number }> = [];
    const statementLines: Record<number, Array<Record<string, unknown>>> = {};
    for (let n = 0; n < N_DOMESTIC; n++) {
      await refresh();
      const cohort = plan[n]!;
      const p = patients[n]!;
      const h = n % 10;
      const surgeon = surgeonsAt(h)[n % surgeonsAt(h).length]!;
      const caseId = (await timed('caseCreation', () => post(p, `${SC}/cases`, { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201))).body.id as string;
      await post(ops, `${SC}/cases/${caseId}/coordinator`, { coordinatorRef: 'sub_co' }).expect(201);
      await post(ops, `${SC}/cases/${caseId}/clinician`, { clinicianRef: surgeon, reason: 'initial assignment' }).expect(201);
      await post(ops, `${SC}/cases/${caseId}/facility`, { facilityRef: `h${h}`, orgRef: `org_h${h}` }).expect(201);
      await post(clin[surgeon]!, `${SC}/cases/${caseId}/assessment`, { state: 'COMPLETED' }).expect(201);
      const q = (await post(co, `${SC}/cases/${caseId}/quotations`, { templateDbId: pkgs[h], depositRequiredMinor: 5_000, validUntil: '2999-12-31' }).expect(201)).body;
      await timed('quotationAccept', () => post(p, `${SC}/quotations/${q.quotationId}/accept`).expect(201));
      const direct = cohort === 'hospital_direct_private';
      if (cohort !== 'missing_attribution') {
        await timed('attributionCreation', () => post(ops, `${RA}/cases/${caseId}/attribution`, { source: direct ? 'HOSPITAL_DIRECT' : 'KIOREX_MARKETPLACE', ...(direct ? { originatingOrgRef: `h${h}` } : {}), authoritativeAt: later(-1), evidenceSource: 'BOOKING_SYSTEM', evidenceRef: `inq-${n}` }).expect(201));
      }
      const hospitalReport = (claim = 'OCCURRED') => post(hp[h]!, `${RA}/partner/cases/${caseId}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef: `adm-${n}`, claim, occurredAt: '2026-12-01T10:00:00Z', evidenceRef: 'ward' }).expect(201);
      const postFee = async () => (await timed('feePosting', () => post(fin, `${RA}/cases/${caseId}/fees`, { agreementKey: `agr_h${h}` }).expect(201))).body.id as string;
      const invoice = async (feeId: string) => { await post(fin, `${RA}/fees/${feeId}/invoice`, { invoiceRef: `INV-${n}` }).expect(201); await post(fin2, `${RA}/fees/${feeId}/invoice/approve`).expect(201); };
      const payable = 100_000 + h * 1_000;
      const fee = (payable * 5) / 100;
      const settle = async () => { const f = await postFee(); expectFee.push({ feeId: f, amountMinor: fee }); await invoice(f); await post(fin, `${RA}/fees/${f}/collections`, { amountMinor: fee, evidenceRef: `bank-${n}` }).expect(201); return f; };
      const line = async (invoiceAmountMinor: number, feeMinor: number) => (statementLines[h] ??= []).push({ caseRef: (await c.prisma.raCase.findUniqueOrThrow({ where: { caseId } })).externalRef, serviceCompleted: true, completedOn: '2026-12-01', invoiceRef: `H-${n}`, invoiceAmountMinor, feeMinor });
      switch (cohort) {
        case 'normal_collected': await hospitalReport(); await settle(); await line(payable, fee); break;
        case 'completed_without_fee': await hospitalReport(); break;
        case 'legitimate_cancellation': await c.prisma.surgicalCase.update({ where: { id: caseId }, data: { journeyStatus: 'CANCELLED' } }); break;
        case 'clinically_not_completed': await hospitalReport('DID_NOT_OCCUR'); break;
        case 'existing_patient_excluded': {
          await hospitalReport();
          const claim = (await post(hp[h]!, `${RA}/partner/cases/${caseId}/existing-patient`, { claimantOrgRef: `h${h}`, relationshipSince: '2024-05-01', evidenceKind: 'REGISTRATION', evidenceRef: 'mrn' }).expect(201)).body;
          await post(fin, `${RA}/existing-patient/${claim.id}/decision`, { approve: true }).expect(201);
          break;
        }
        case 'hospital_direct_private': await hospitalReport(); break;
        case 'overdue_settlement': { await hospitalReport(); const f = await postFee(); expectFee.push({ feeId: f, amountMinor: fee }); await invoice(f); await line(payable, fee); break; }
        case 'conflicting_reports': await hospitalReport(); await post(clin[surgeon]!, `${RA}/clinician/cases/${caseId}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef: `note-${n}`, claim: 'DID_NOT_OCCUR', occurredAt: '2026-12-02', evidenceRef: 'note' }).expect(201); break;
        case 'changed_hospital': {
          const to = (h + 3) % 10;
          await post(ops, `${SC}/cases/${caseId}/facility`, { facilityRef: surgeons.indexOf(surgeon) >= 0 && surgeonsAt(to).includes(surgeon) ? `h${to}` : `h${(h + 7) % 10}`, orgRef: 'org_moved' });
          break;
        }
        case 'incorrect_invoice': await hospitalReport(); await settle(); await line(payable - 20_000, fee); break;
        case 'repeated_attribution_dispute': for (const k of [1, 2]) await post(hp[h]!, `${RA}/partner/disputes`, { partnerRef: `h${h}`, kind: 'ATTRIBUTION', caseId, evidenceRef: 'reg', description: `synthetic dispute ${k}` }).expect(201); break;
        case 'missing_attribution': break;
        case 'unobservable_off_platform': break; // happened outside the platform: nothing is recorded anywhere
      }
      labels.push({ caseId, cohort, expect: COHORTS.find((x) => x[0] === cohort)![2] });
    }

    // ── partner statements: every hospital except two (delayed), plus a duplicate import ──
    let statementsAccepted = 0; let duplicateRefused = 0; let reconciliationUnmatched = 0; let reconciliationMatched = 0;
    for (let h = 0; h < 8; h++) {
      const lines = statementLines[h] ?? [];
      if (!lines.length) continue;
      const body = { partnerRef: `h${h}`, currency: 'EGP', periodStart: '2026-12-01', periodEnd: '2026-12-31', openingMinor: 0, closingMinor: lines.reduce((s, l) => s + (l.feeMinor as number), 0), lines };
      const s = await timed('statementImport', () => post(hp[h]!, `${RA}/partner/statements`, body));
      if (s.status !== 201) continue;
      statementsAccepted++;
      if ((await post(hp[h]!, `${RA}/partner/statements`, body)).status === 409) duplicateRefused++;
      const done = (await timed('reconciliation', () => post(fin, `${RA}/statements/${s.body.id}/decision`, { approve: true }).expect(201))).body;
      reconciliationMatched += done.reconciliation.matches.length;
      reconciliationUnmatched += done.reconciliation.unmatchedLedger.length;
    }

    // ── 10 agencies and the medical-travel cohort ──
    const agencies: Array<{ id: string; owner: H }> = [];
    for (let i = 0; i < 10; i++) {
      const owner = await as(`sub_ag${i}`);
      const id = (await post(owner, `${MT}/agencies`, { country: 'EG', legalName: `Synthetic Travel ${i}`, nameEn: `Travel ${i}`, nameAr: 'سفر', licenceAuthority: 'SYN-T', licenceNumber: `T-${i}`, licenceValidTo: '2999-01-01', insuranceEvidenceRef: 'ins', languages: ['ar', 'en'], destinations: ['EG'], services: ['TRANSPORT'], supportContact: '+20000000000', operatingMode: 'MARKETPLACE' }).expect(201)).body.id as string;
      await post(owner, `${MT}/agencies/${id}/submit`).expect(201);
      await post(ops, `${MT}/review/agencies/${id}`, { decision: 'APPROVED', reason: 'verified', agreementRef: `kx-${i}` }).expect(201);
      // each agency contracts two hospitals (covering practitioner services): many-to-many across the cohort
      for (const h of [i, (i + 1) % 10]) {
        const g = (await post(owner, `${MT}/agencies/${id}/agreements`, { validFrom: later(-1), counterpartyKind: 'FACILITY', counterpartyId: `h${h}`, coversPractitionerServices: true }).expect(201)).body.id;
        await post(hp[h]!, `${MT}/facilities/h${h}/agreements/${g}/decision`, { decision: 'ACTIVE' }).expect(201);
      }
      agencies.push({ id, owner });
    }
    let travelAccepted = 0;
    for (let n = 0; n < N_TRAVEL; n++) {
      await refresh();
      const p = patients[N_DOMESTIC + n]!;
      const i = n % 10;
      const { id, owner } = agencies[i]!;
      const surgeon = surgeonsAt(i)[n % surgeonsAt(i).length]!;
      const practitionerId = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: surgeon } })).id;
      const [inq] = (await post(p, `${MT}/inquiries`, { agencyIds: [id], procedureId: 'proc_knee', sourceCountry: 'DE' }).expect(201)).body;
      const q = (await timed('travelQuotation', () => post(owner, `${MT}/agencies/${id}/inquiries/${inq.id}/quotations`, { practitionerId, facilityId: `h${i}`, currency: n % 4 === 0 ? 'USD' : 'EGP', lines: [{ description: 'All', kind: 'PROCEDURE', responsibleKind: 'AGENCY', quantity: 1, unitPriceMinor: 200_000 }], validUntil: later(30), cancellationTerms: 'x', refundTerms: 'y' }).expect(201))).body;
      await timed('travelAccept', () => post(p, `${MT}/quotations/${q.id}/accept`).expect(201));
      travelAccepted++;
    }
    for (let n = 0; n < 50; n++) {
      await refresh();
      await timed('providerSearch', () => get(patients[n]!, `${SC}/discovery/surgeons?market=EG`).expect(200));
      await timed('eligibility', () => get(ops, `${SC}/registry/eligibility?practitionerId=${'x'}&facilityId=h0&procedureId=proc_knee`).expect(200));
      await timed('procedureDiscovery', () => get(patients[n]!, `${SC}/discovery/procedures/proc_knee?market=EG`).expect(200));
      await timed('packageList', () => get(patients[n]!, `${MT}/packages?market=EG`).expect(200));
    }

    // ── detection ──
    signedAt = 0; await refresh();
    const t0 = performance.now();
    const scan = (await post(fin, `${RA}/scan`).expect(201)).body;
    const scanMs = performance.now() - t0;
    const rescan = (await post(fin, `${RA}/scan`).expect(201)).body;
    await timed('dashboard', () => get(fin, `${RA}/workspace?market=EG`).expect(200));
    const alerts = await c.prisma.raAlert.findMany({ where: { status: { not: 'DISMISSED' } } });
    const scored = [...new Set(COHORTS.flatMap((x) => x[2]))];
    const byCase = new Map<string, Set<string>>();
    for (const a of alerts) { if (a.caseId) (byCase.get(a.caseId) ?? byCase.set(a.caseId, new Set()).get(a.caseId)!).add(a.ruleId); }
    const rules: Record<string, { expected: number; tp: number; fp: number; fn: number }> = {};
    for (const rule of scored) {
      const r = (rules[rule] = { expected: 0, tp: 0, fp: 0, fn: 0 });
      for (const l of labels) {
        const want = l.expect.includes(rule); const got = byCase.get(l.caseId)?.has(rule) ?? false;
        if (want) r.expected++;
        if (want && got) r.tp++; else if (!want && got) r.fp++; else if (want) r.fn++;
      }
    }
    const sum = (k: 'tp' | 'fp' | 'fn') => Object.values(rules).reduce((s, r) => s + r[k], 0);
    const unlabelled: Record<string, number> = {};
    const domesticIds = new Set(labels.map((l) => l.caseId));
    for (const a of alerts) if (!scored.includes(a.ruleId)) unlabelled[`${a.ruleId}${a.caseId && domesticIds.has(a.caseId) ? '' : ' (travel)'}`] = (unlabelled[`${a.ruleId}${a.caseId && domesticIds.has(a.caseId) ? '' : ' (travel)'}`] ?? 0) + 1;
    const fees = await c.prisma.raFee.findMany();
    const feeCorrect = expectFee.filter((e) => fees.find((f) => f.id === e.feeId)?.amountMinor === e.amountMinor).length;
    const attributions = await c.prisma.raAttribution.findMany();
    const attributionCorrect = labels.filter((l) => l.cohort !== 'missing_attribution').filter((l) => attributions.some((a) => a.caseId === l.caseId && a.source === (l.cohort === 'hospital_direct_private' ? 'HOSPITAL_DIRECT' : 'KIOREX_MARKETPLACE'))).length;
    const cohortCounts = Object.fromEntries(COHORTS.map(([n]) => [n, labels.filter((l) => l.cohort === n).length]));
    const exposure = alerts.reduce((s, a) => s + (a.exposureMinor ?? 0), 0);
    const db = (await c.prisma.$queryRawUnsafe<Array<{ bytes: bigint; audit: bigint; auditRows: bigint; connections: bigint }>>(`SELECT pg_database_size(current_database()) bytes, pg_total_relation_size('"AuditLog"') audit, (SELECT count(*) FROM "AuditLog") "auditRows", (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) connections`))[0]!;
    const out = {
      note: 'Synthetic data, one developer machine under shared load. Not a capacity claim and not evidence about real partners.',
      scale: { surgeons: 20, hospitals: 10, branches: 10, agencies: 10, patients: patients.length, domesticCases: labels.length, travelCasesAccepted: travelAccepted },
      cohorts: cohortCounts,
      detection: { perRule: rules, truePositives: sum('tp'), falsePositives: sum('fp'), falseNegatives: sum('fn'), precision: sum('tp') / Math.max(1, sum('tp') + sum('fp')), recallWithinObservableScope: sum('tp') / Math.max(1, sum('tp') + sum('fn')), unobservableCasesNotDetectable: cohortCounts.unobservable_off_platform, alertsFromUnscoredRules: unlabelled, scan: { ...scan, ms: Math.round(scanMs), secondRunRaised: rescan.raised } },
      accuracy: { feeCalculation: `${feeCorrect}/${expectFee.length}`, attribution: `${attributionCorrect}/${labels.length - cohortCounts.missing_attribution!}`, statementsAccepted, duplicateStatementImportsRefused: duplicateRefused, reconciliationMatched, reconciliationUnmatchedLedger: reconciliationUnmatched },
      money: { currency: 'EGP', estimatedExposureMinor: exposure, confirmedRecoveryMinor: 0, note: 'no investigation was run in bulk, so nothing is claimed as recovered' },
      latency: stats(),
      database: { bytes: Number(db.bytes), auditBytes: Number(db.audit), auditRows: Number(db.auditRows), connectionsAtEnd: Number(db.connections) },
      wallClockSeconds: Math.round((Date.now() - started) / 1000),
    };
    writeFileSync(`${process.env.QUAL_OUT}/revenue-simulation.json`, JSON.stringify(out, null, 2));
    expect(rescan.raised).toBe(0);
    expect(feeCorrect).toBe(expectFee.length);
  }, 3_600_000);
});
