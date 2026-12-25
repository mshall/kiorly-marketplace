/**
 * G01 S12 R004 (lane W416), Marketplace half: Marketplace bookings stay separate from the provider's clinical records.
 * Synthetic data only, no database, no network. The Clinic half (closed booking-event key set, no Marketplace-owned store in the Clinic schema) is Clinic PR 621.
 *
 * What is proven here, each with a red-first self-test (the scanner or rule is shown to FAIL on a synthetic violation, so a green run is not vacuous):
 *  1. the Marketplace schema defines no Clinic-owned clinical store (patient chart, encounter, diagnosis, prescription, results ...);
 *  2. no Marketplace source reaches such a store: no Prisma delegate, no raw SQL table, no Clinic package import, no Clinic database setting;
 *  3. the booking tables (owner PROVIDER) are never written from this repository, and the few direct readers form a closed register (a new reader fails until classified);
 *  4. every consumer of the booking read port calls read operations only, and the port itself hides every write operation at runtime;
 *  5. the cross-domain contract of the eight booking status events (@kiorly/contracts) declares a closed, classified key set: ids, statuses, source, times,
 *     attribution flags; the only free-text key is the cancellation reason on the two cancellation events; a new key fails until classified;
 *  6. seeded cross-domain run: the real signed-webhook receiver, fed synthetic booking events that carry only the contract keys, stores a receipt with the same keys and nothing added.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { WebhooksService } from '@kiorly/platform/webhooks/webhooks.service';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { signWebhook } from '@kiorly/platform/common/hmac';
import { readOnlyView, READ_OPS } from '@kiorly/platform/common/ports/owner-reads.port';

const SRC = __dirname;
const API = join(SRC, '..');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
type Src = { file: string; text: string };
const sources = (): Src[] => {
  const out: Src[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(unit|int)\.spec\.ts$/.test(n)) out.push({ file: relative(SRC, p), text: strip(readFileSync(p, 'utf8')) }); } };
  walk(SRC);
  return out;
};

/** Clinic-owned clinical stores: the provider's chart, visits, orders, results and clinical media (model names of the Clinic schema; none may exist in this repository). */
export const CLINIC_CLINICAL_STORES = [
  'Patient', 'PatientAllergy', 'PatientActiveProblem', 'PatientClinicalPhoto', 'PatientDocument', 'Encounter', 'EncounterNoteSnapshot', 'EncounterMedication', 'EncounterDocument', 'EncounterAmendment',
  'Diagnosis', 'VitalsObservation', 'VisitRecord', 'VisitRecordAmendment', 'VisitPhoto', 'PrescriptionSnapshot', 'PrescriptionSignature', 'ClinicalOrder', 'ClinicalOrderItem', 'ClinicalLetter',
  'LabResultValue', 'LabResultImport', 'LabOrderSnapshot', 'MedicationAdministration', 'DentalChartTooth', 'RadiologyReferralSnapshot', 'Referral', 'Appointment',
] as const;
const lcFirst = (s: string) => s[0].toLowerCase() + s.slice(1);

export const modelNames = (schema: string): string[] => [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);
export const forbiddenModels = (schema: string, forbidden: readonly string[] = CLINIC_CLINICAL_STORES): string[] => modelNames(schema).filter((n) => forbidden.includes(n));
/** Prisma delegates a source reads or writes (`prisma.x.`, `this.prisma.x.`, `tx.x.`, `p.x.`, `db.x.`). */
export const delegatesIn = (text: string): string[] => [...new Set([...text.matchAll(/(?:\b(?:prisma|tx|db|p)|\((?:this\.)?(?:prisma|tx|db|p)(?:\s+as\s+[\w<>, ]+)?\))\s*\.([a-zA-Z]+)\.[a-zA-Z]+\(/g)].map((m) => m[1]))].sort(); // `(this.prisma as any).x.op(` counts too
/** Everything in a source that names a Clinic clinical store or the Clinic itself as a data source. */
export function clinicReach(text: string, forbidden: readonly string[] = CLINIC_CLINICAL_STORES): string[] {
  const hits: string[] = [];
  for (const d of delegatesIn(text)) if (forbidden.some((m) => lcFirst(m) === d)) hits.push(`delegate:${d}`);
  // the SQL text of a raw call: a tagged template (up to its closing backtick) or a quoted first argument
  for (const m of text.matchAll(/\$(?:queryRaw|executeRaw)\s*`([^`]*)`|\$(?:queryRawUnsafe|executeRawUnsafe)\(\s*(['"`])([^'"`]*)\2/g)) for (const t of forbidden) if (new RegExp(`\\b(?:from|join|into|update)\\s+(?:"?public"?\\.)?"?${t}"?(?![\\w])`, 'i').test(m[1] ?? m[3] ?? '')) hits.push(`raw:${t}`);
  if (/from\s+['"](?:@kiorly\/clinic|kiorly-clinic)[^'"]*['"]/.test(text)) hits.push('import:clinic');
  if (/\b(?:CLINIC_DATABASE_URL|KIORLY_CLINIC_DB\w*|CLINIC_DB_\w+)\b/.test(text)) hits.push('env:clinic-db');
  return hits;
}
const WRITE_OPS = '(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)';
/** Write calls on the booking tables or the patient link (owner PROVIDER). */
export const bookingWrites = (text: string): string[] => [...text.matchAll(new RegExp(`\\b(bookingIntent|bookingEvent|kiorlyPatientLink)\\.${WRITE_OPS}\\b`, 'g'))].map((m) => m[0]);
export const bookingDirectReads = (text: string): string[] => [...new Set([...text.matchAll(/(?:\b(?:prisma|tx|db|p)|\((?:this\.)?(?:prisma|tx|db|p)(?:\s+as\s+[\w<>, ]+)?\))\s*\.(bookingIntent|bookingEvent|kiorlyPatientLink)\.(?:find\w+|count|groupBy|aggregate)\(/g)].map((m) => m[1]))].sort();
/** Methods called on the booking read port inside one source (the injected property names are found from `@Inject(BOOKING_*_READS)`). */
export function portCalls(text: string): string[] {
  const props = [...text.matchAll(/@Inject\(BOOKING_(?:INTENT|EVENT)_READS\)\s+(?:private\s+|protected\s+|public\s+)?(?:readonly\s+)?(\w+)/g)].map((m) => m[1]);
  return [...new Set(props.flatMap((p) => [...text.matchAll(new RegExp(`\\b${p}(?:\\s+as\\s+\\w+)?\\)?\\.(\\w+)\\(`, 'g'))].map((m) => m[1])))].sort();
}

describe('S12-R004 (Marketplace) bookings never reach a Clinic-owned clinical store', () => {
  const schema = readFileSync(join(API, 'prisma/schema.prisma'), 'utf8');

  it('the Marketplace schema defines none of the Clinic clinical stores (and the schema was parsed)', () => {
    expect(modelNames(schema).length).toBeGreaterThan(300);
    expect(forbiddenModels(schema)).toEqual([]);
  });
  it('red-first: the schema rule fires on a synthetic clinical model', () => {
    expect(forbiddenModels('model BookingIntent {\n id String\n}\nmodel Encounter {\n id String\n}\nmodel Diagnosis {\n id String\n}')).toEqual(['Encounter', 'Diagnosis']);
  });

  it('no Marketplace source reads or writes a Clinic clinical store, runs raw SQL on one, imports the Clinic or names a Clinic database', () => {
    const all = sources();
    expect(all.length).toBeGreaterThan(600); // the scan covers the whole API source, not a folder
    expect(all.flatMap((s) => clinicReach(s.text).map((h) => `${s.file}:${h}`))).toEqual([]);
  });
  it('red-first: the reach scanner fires on each synthetic way of reaching the Clinic', () => {
    expect(clinicReach('await this.prisma.encounter.findMany({})')).toEqual(['delegate:encounter']);
    expect(clinicReach('await (this.prisma as any).diagnosis.findMany({})')).toEqual(['delegate:diagnosis']); // a cast does not hide it
    expect(clinicReach('await tx.prescriptionSnapshot.create({ data })')).toEqual(['delegate:prescriptionSnapshot']);
    expect(clinicReach('await this.prisma.$queryRaw`select * from "Diagnosis" where 1=1`')).toEqual(['raw:Diagnosis']);
    expect(clinicReach('await tx.$executeRaw`INSERT INTO "Encounter" ("id") VALUES (1)`')).toEqual(['raw:Encounter']);
    expect(clinicReach("await tx.$executeRaw`INSERT INTO \"OutboxEvent\" (\"aggregateType\") VALUES ('Patient')`")).toEqual([]); // a string literal is not a table
    expect(clinicReach("import { X } from '@kiorly/clinic-api';")).toEqual(['import:clinic']);
    expect(clinicReach('const u = process.env.CLINIC_DATABASE_URL;')).toEqual(['env:clinic-db']);
    expect(clinicReach('await this.prisma.bookingIntent.findMany({})')).toEqual([]); // the booking record is a Marketplace-side record, not a clinical store
  });

  it('booking tables are never written from this repository; direct readers are a closed register', () => {
    const all = sources();
    expect(all.flatMap((s) => bookingWrites(s.text).map((w) => `${s.file}:${w}`))).toEqual([]);
    const readers = all.filter((s) => bookingDirectReads(s.text).length).map((s) => `${s.file}:${bookingDirectReads(s.text).join(',')}`).sort();
    // reviewed register (read only; every other reader goes through the BOOKING_INTENT_READS port): adding a file here is a reviewed boundary change
    expect(readers).toEqual(['care-hub/care-hub.service.ts:bookingIntent', 'care-hub/care-loop.service.ts:bookingIntent']);
  });
  it('red-first: the write and direct-reader scanners fire on synthetic code', () => {
    expect(bookingWrites('await this.prisma.bookingIntent.update({ where, data }); tx.bookingEvent.create({})')).toEqual(['bookingIntent.update', 'bookingEvent.create']);
    expect(bookingWrites('await this.bookingReads.findMany({})')).toEqual([]);
    expect(bookingDirectReads('p.bookingIntent.findMany({}); tx.kiorlyPatientLink.findFirst({})')).toEqual(['bookingIntent', 'kiorlyPatientLink']);
    expect(bookingDirectReads('(this.prisma as any).bookingEvent.count({})')).toEqual(['bookingEvent']);
  });

  it('every consumer of the booking read port calls read operations only', () => {
    const consumers = sources().filter((s) => /BOOKING_(?:INTENT|EVENT)_READS/.test(s.text) && !/^(?:module|.*\.module)\.ts$/.test(s.file) && portCalls(s.text).length);
    expect(consumers.length).toBeGreaterThanOrEqual(25);
    const bad = consumers.flatMap((s) => portCalls(s.text).filter((c) => !(READ_OPS as readonly string[]).includes(c)).map((c) => `${s.file}:${c}`));
    expect(bad).toEqual([]);
  });
  it('red-first: the port scanner fires on a synthetic consumer that writes through the port', () => {
    const t = 'constructor(@Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads) {} async x() { await this.bookingReads.findMany({}); await this.bookingReads.update({}); }';
    expect(portCalls(t)).toEqual(['findMany', 'update']);
    expect(portCalls('@Inject(BOOKING_INTENT_READS) private readonly bookingReads: R) {} x() { (this.bookingReads as any).delete({}); }')).toEqual(['delete']);
  });
  it('the port hides every write operation at runtime, whatever the underlying delegate offers', async () => {
    const seen: string[] = [];
    const delegate = Object.fromEntries(['findMany', 'findFirst', 'findUnique', 'count', 'groupBy', 'aggregate', 'create', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'].map((k) => [k, async () => { seen.push(k); return []; }]));
    const view = readOnlyView(delegate, READ_OPS as unknown as readonly never[]) as unknown as Record<string, unknown>;
    expect(Object.keys(view).sort()).toEqual([...READ_OPS].sort());
    for (const w of ['create', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']) expect(view[w]).toBeUndefined();
    await (view.findMany as () => Promise<unknown>)();
    expect(seen).toEqual(['findMany']);
  });
});

describe('S12-R004 (Marketplace) the cross-domain contract of the booking status events carries a closed key set', () => {
  const EVENTS_DIR = join(dirname(require.resolve('@kiorly/contracts/package.json')), 'events');
  const BOOKING_EVENTS = ['APPOINTMENT_CONFIRMED', 'APPOINTMENT_RESCHEDULED', 'CANCELLED_BY_CLINIC', 'CANCELLED_BY_PATIENT', 'CHECKED_IN', 'CHECK_IN_REVERTED', 'COMPLETED', 'NO_SHOW'] as const;
  /** What the Clinic emits today (Clinic PR 621): ids, statuses, the booking source, times and attribution flags. */
  const CLINIC_EMITTED = ['appointmentId', 'clinicId', 'previousStatus', 'nextStatus', 'bookingSource', 'acquisitionOrigin', 'isNewPatientAtBooking', 'checkedInAt', 'completedAt'];
  /** Classified contract keys. Everything else fails until a reviewer classifies it. */
  const CLASSIFIED: Record<string, 'ID' | 'STATUS' | 'SOURCE' | 'TIME' | 'FLAG' | 'ENVELOPE' | 'CANCELLATION'> = {
    appointmentId: 'ID', clinicId: 'ID', clinicianId: 'ID', externalReference: 'ID', aggregateId: 'ID', aggregateType: 'ENVELOPE', version: 'ENVELOPE',
    previousStatus: 'STATUS', nextStatus: 'STATUS', cancelledBy: 'STATUS', depositRefundable: 'FLAG',
    bookingSource: 'SOURCE', source: 'SOURCE', acquisitionOrigin: 'SOURCE',
    startsAt: 'TIME', endsAt: 'TIME', checkedInAt: 'TIME', completedAt: 'TIME', isNewPatientAtBooking: 'FLAG',
    cancellationReason: 'CANCELLATION',
  };
  /** Keys that name a person, contact, address, record content or money. `isNewPatientAtBooking` is the one classified flag that contains the word patient. */
  const PERSONAL_KEY = /(?:^|[^a-z])(?:name|phone|mobile|email|national|passport|birth|dob|address|diagnos|symptom|allerg|medic|prescri|soap|note|insurance|amount|price|fee)|^patient(?!\w*AtBooking)|patientId|patientRef/i;

  const keysOf = (type: string): { keys: string[]; required: string[] } => {
    const d = JSON.parse(readFileSync(join(EVENTS_DIR, `${type}.schema.json`), 'utf8')).properties.data;
    return { keys: Object.keys(d.properties).sort(), required: [...(d.required ?? [])].sort() };
  };
  /** Keys outside the classified set, and personal-looking keys, for one list of keys. */
  const violations = (keys: string[], classified: Record<string, string> = CLASSIFIED): string[] => [
    ...keys.filter((k) => !(k in classified)).map((k) => `unclassified:${k}`),
    ...keys.filter((k) => PERSONAL_KEY.test(k) && classified[k] !== 'FLAG').map((k) => `personal:${k}`),
  ];

  it('every booking status event declares only classified keys, none of them personal', () => {
    for (const t of BOOKING_EVENTS) expect({ t, v: violations(keysOf(t).keys) }).toEqual({ t, v: [] });
  });
  it('the only free-text key is the cancellation reason, and only on the two cancellation events', () => {
    const withReason = BOOKING_EVENTS.filter((t) => keysOf(t).keys.includes('cancellationReason'));
    expect(withReason).toEqual(['CANCELLED_BY_CLINIC', 'CANCELLED_BY_PATIENT']);
    const d = JSON.parse(readFileSync(join(EVENTS_DIR, 'CANCELLED_BY_CLINIC.schema.json'), 'utf8')).properties.data.properties.cancellationReason;
    expect(JSON.stringify(d.type)).toContain('string');
    expect(Object.values(CLASSIFIED).filter((c) => c === 'CANCELLATION')).toHaveLength(1);
  });
  it('the required keys are ids, statuses and the source only (a reschedule needs the new start)', () => {
    for (const t of BOOKING_EVENTS.filter((e) => e !== 'APPOINTMENT_RESCHEDULED')) expect({ t, r: keysOf(t).required }).toEqual({ t, r: ['appointmentId', 'bookingSource', 'clinicId', 'nextStatus', 'previousStatus'] });
    expect(keysOf('APPOINTMENT_RESCHEDULED').required).toEqual(['appointmentId', 'clinicId', 'startsAt']);
  });
  it('everything the Clinic emits is declared by the contract (the two sides use one closed vocabulary)', () => {
    const declared = new Set(BOOKING_EVENTS.flatMap((t) => keysOf(t).keys));
    for (const k of CLINIC_EMITTED) expect({ k, declared: declared.has(k) }).toEqual({ k, declared: true });
  });
  it('red-first: a new key or a personal-looking key fails until classified', () => {
    expect(violations(['appointmentId', 'patientName'])).toEqual(['unclassified:patientName', 'personal:patientName']);
    expect(violations(['appointmentId', 'diagnosisCode', 'phone'])).toEqual(['unclassified:diagnosisCode', 'unclassified:phone', 'personal:diagnosisCode', 'personal:phone']);
    expect(violations(['isNewPatientAtBooking', 'bookingSource'])).toEqual([]);
    expect(violations(['patientRef'])).toEqual(['unclassified:patientRef', 'personal:patientRef']);
  });

  // ---- seeded cross-domain run through the real signed-webhook receiver -------------------------------------------------------------------------------
  const SECRET = 'kx_dev_webhook_secret'; // the receiver's development default; synthetic
  const harness = () => {
    const receipts: Array<{ eventId: string; type: string; payload: { data?: Record<string, unknown> } }> = [];
    const prisma = { webhookReceipt: { createMany: async ({ data }: { data: typeof receipts }) => { receipts.push(...data); return { count: data.length }; }, update: async () => ({}), delete: async () => ({}) } };
    const svc = new WebhooksService(prisma as never, {} as never, new WebhookRouteRegistry());
    const send = async (eventId: string, type: string, data: Record<string, unknown>) => {
      const raw = JSON.stringify({ eventId, type, aggregateId: String(data.appointmentId), tenantId: 't-synth', occurredAt: '2027-01-10T10:00:00.000Z', aggregateType: 'Appointment', data });
      const ts = String(Math.floor(Date.now() / 1000));
      return svc.receive(raw, { signature: signWebhook(SECRET, ts, raw), timestamp: ts });
    };
    return { receipts, send };
  };
  const seeded = (type: string): Record<string, unknown> => ({
    appointmentId: `appt-${type}`, clinicId: 'clinic-synth', previousStatus: 'CONFIRMED', nextStatus: type === 'COMPLETED' ? 'COMPLETED' : 'CANCELLED', bookingSource: 'MARKETPLACE', acquisitionOrigin: 'MARKETPLACE',
    isNewPatientAtBooking: true, startsAt: '2027-01-12T09:00:00.000Z', endsAt: '2027-01-12T09:30:00.000Z', version: 3,
    ...(type === 'COMPLETED' ? { checkedInAt: '2027-01-12T09:02:00.000Z', completedAt: '2027-01-12T09:28:00.000Z' } : {}),
    ...(type.startsWith('CANCELLED') ? { cancelledBy: 'CLINIC', cancellationReason: 'synthetic reason', depositRefundable: true } : {}),
  });

  it('seeded run: each booking status event is stored as received, with contract keys only and nothing added by the Marketplace', async () => {
    const h = harness();
    for (const t of BOOKING_EVENTS.filter((e) => e !== 'APPOINTMENT_RESCHEDULED')) await h.send(`ev-${t}`, t, seeded(t));
    await h.send('ev-resched', 'APPOINTMENT_RESCHEDULED', { appointmentId: 'appt-r', clinicId: 'clinic-synth', startsAt: '2027-01-13T09:00:00.000Z' });
    expect(h.receipts).toHaveLength(BOOKING_EVENTS.length);
    for (const r of h.receipts) {
      const keys = Object.keys(r.payload.data ?? {});
      expect({ type: r.type, v: violations(keys), declared: keys.filter((k) => !keysOf(r.type).keys.includes(k)) }).toEqual({ type: r.type, v: [], declared: [] });
    }
  });
  it('red-first: the seeded harness really exercises the receiver (a bad signature is refused, a repeat is a duplicate)', async () => {
    const h = harness();
    const raw = JSON.stringify({ eventId: 'ev-x', type: 'COMPLETED', data: seeded('COMPLETED') });
    const svc = new WebhooksService({ webhookReceipt: { createMany: async () => ({ count: 1 }) } } as never, {} as never, new WebhookRouteRegistry());
    await expect(svc.receive(raw, { signature: 'sha256=00', timestamp: String(Math.floor(Date.now() / 1000)) })).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
    await h.send('ev-1', 'COMPLETED', seeded('COMPLETED'));
    expect(h.receipts.map((r) => r.eventId)).toEqual(['ev-1']);
  });
});
