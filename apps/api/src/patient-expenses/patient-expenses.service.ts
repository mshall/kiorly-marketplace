import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PassportFinanceService } from '../passport-finance/passport-finance-public';
import { STORAGE, type StorageAdapter } from '../records/records-public';
import { GuardianReads } from '../common/ports/guardian-reads';
import { payOrchestrationOn } from '@kiorly/platform/patient-pay/patient-pay-public';
import {
  ADVANCED_KINDS, CATEGORIES, CURRENCY_POLICY, KINDS, MAX_RECEIPT_BYTES, RECEIPT_TYPES, addMonthsIso, byPerson, csvCell, currencyAllowed, findDuplicates, inPeriod, isAmount, isIsoDate,
  minorToDecimal, monthlyBreakdown, normalizeProvider, receiptTypeOk, splitInstalments, totalsByCurrency, type Entry, type Kind,
} from './patient-expenses-core';
import { expensesAdvancedOn } from './patient-expenses-flags';
import { CATEGORY_LABELS, HEADERS, KIND_LABELS, POLICY_TEXT, STATE_LABELS, asLang, pick, summarySentence, type Lang } from './patient-expenses-i18n';

type Row = NonNullable<Awaited<ReturnType<PrismaService['patientExpense']['findFirst']>>>;
export type CreateInput = {
  kind?: string; category?: string; providerName?: string; note?: string; amountMinor?: number; currency?: string; occurredOn?: string; dependantId?: string | null;
  relatedExpenseId?: string; counterparty?: string; paymentState?: string; dueOn?: string;
};
const MAX_ROWS = 5000;
const todayIso = () => new Date().toISOString().slice(0, 10);
const asEntry = (r: Row): Entry => ({ id: r.id, person: r.person, kind: r.kind as Kind, category: r.category, providerKey: r.providerKey, amountMinor: r.amountMinor, currency: r.currency, occurredOn: r.occurredOn, paymentState: r.paymentState as Entry['paymentState'], state: r.state as Entry['state'], receiptSha256: r.receiptSha256, relatedExpenseId: r.relatedExpenseId, dupReviewed: r.dupReviewed });
/** Public shape: never the storage key, never the sub, only what the patient entered plus its honest label. */
const view = (r: Row) => ({
  id: r.id, person: r.person, kind: r.kind, category: r.category, providerName: r.providerName, note: r.note, amountMinor: r.amountMinor, currency: r.currency, occurredOn: r.occurredOn,
  paymentState: r.paymentState, dueOn: r.dueOn, installment: r.installmentGroupId ? { groupId: r.installmentGroupId, seq: r.installmentSeq, of: r.installmentCount } : null,
  relatedExpenseId: r.relatedExpenseId, counterparty: r.counterparty, hasReceipt: !!r.receiptKey, receiptMime: r.receiptMime, state: r.state, counted: r.state === 'ACTIVE',
  duplicateOfId: r.duplicateOfId, duplicateReason: r.duplicateReason, source: r.source, createdAt: r.createdAt, updatedAt: r.updatedAt,
});

@Injectable()
export class PatientExpensesService {
  constructor(private readonly prisma: PrismaService, @Inject(STORAGE) private readonly storage: StorageAdapter, private readonly finance: PassportFinanceService, private readonly guardians: GuardianReads) {}

  policy() {
    return {
      currencies: Object.entries(CURRENCY_POLICY).map(([code, p]) => ({ code, conversion: p.policy, decimals: p.decimals })),
      conversion: 'NONE: each currency is totalled on its own; no rate is applied and none is ever added across currencies',
      kinds: KINDS, categories: CATEGORIES, advancedKinds: ADVANCED_KINDS,
      definitions: {
        grossPaid: 'counted EXPENSE entries that are PAID', outstanding: 'counted EXPENSE entries not yet paid; never part of paid totals',
        net: 'gross paid - reimbursements - refunds', insuranceContribution: 'what an insurer paid directly; shown, never subtracted a second time',
        possibleDuplicate: 'held out of every total until you review it',
      },
      separation: 'Private patient-entered records. Not provider invoices, not settled payments, not any institution\'s books; never visible to a provider.',
      text: POLICY_TEXT,
    };
  }

  /** Self or a dependant the caller is guardian of. Anything else is the same 404 as an unknown id. */
  private async person(sub: string, dependantId?: string | null): Promise<string> {
    if (!dependantId) return `sub:${sub}`;
    // AH-C2 P12-12b (D12): G1 guardianFacts, `linked` only - this site has NO expiry rule today, so `expired` is ignored to keep its answers.
    // An unavailable owner throws the typed 503 (no expense is created under a guessed person).
    const d = await this.guardians.guardianFacts(sub, dependantId);
    if (!d.linked) throw notFound('PERSON_NOT_FOUND', 'Person not found');
    return `dep:${dependantId.trim()}`;
  }
  private async visiblePersons(sub: string): Promise<Set<string>> {
    // AH-C2 P12-12b (D13): G4 guardianDependantIds - every non-deleted link (expired included: no expiry rule today), opaque ids only.
    // More than the owner's cap is its 413 refusal; an unavailable owner is the typed 503: never a truncated or self-only list, never an empty success.
    const deps = await this.guardians.guardianDependantIds(sub);
    return new Set([`sub:${sub}`, ...deps.map((d) => `dep:${d.id}`)]);
  }
  private async mine(sub: string, id: string): Promise<Row> {
    const r = await this.prisma.patientExpense.findFirst({ where: { id, ownerSub: sub } });
    if (!r) throw notFound('EXPENSE_NOT_FOUND', 'Expense not found');
    return r;
  }
  private audit(sub: string, action: string, id: string | null, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor: sub, action: `patient_expenses.${action}`, resource: 'PatientExpense', resourceId: id, metadata: metadata as never } });
  }
  /** Own entries for people the caller is still authorized for (self and current dependants). An entry about someone the caller no longer guards is in no list, total or export. */
  private async all(sub: string): Promise<Row[]> {
    const [rows, visible] = await Promise.all([
      this.prisma.patientExpense.findMany({ where: { ownerSub: sub }, orderBy: [{ occurredOn: 'asc' }, { createdAt: 'asc' }], take: MAX_ROWS }),
      this.visiblePersons(sub),
    ]);
    return rows.filter((r) => visible.has(r.person));
  }

  private validate(b: CreateInput, advanced: boolean) {
    const kind = (b.kind ?? 'EXPENSE') as Kind;
    if (!(KINDS as readonly string[]).includes(kind)) throw badRequest('INVALID_KIND', `kind must be one of ${KINDS.join(', ')}`);
    if (kind !== 'EXPENSE' && !advanced) throw forbidden('FEATURE_DISABLED', 'Reimbursements, refunds and insurance entries are not enabled in this environment', { key: 'PATIENT_EXPENSES_ADVANCED_ENABLED' });
    const category = b.category ?? 'OTHER';
    if (!(CATEGORIES as readonly string[]).includes(category)) throw badRequest('INVALID_CATEGORY', `category must be one of ${CATEGORIES.join(', ')}`);
    if (!isAmount(b.amountMinor)) throw badRequest('INVALID_AMOUNT', 'amountMinor must be a whole number of minor units, greater than zero');
    if (!currencyAllowed(b.currency ?? 'EGP')) throw badRequest('CURRENCY_NOT_SUPPORTED', `This currency has no disclosed conversion policy yet. Supported: ${Object.keys(CURRENCY_POLICY).join(', ')}`);
    if (!isIsoDate(b.occurredOn)) throw badRequest('INVALID_DATE', 'occurredOn must be a real date as yyyy-mm-dd');
    if (b.providerName !== undefined && (typeof b.providerName !== 'string' || b.providerName.length > 120)) throw badRequest('INVALID_PROVIDER', 'providerName is at most 120 characters');
    if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 500)) throw badRequest('INVALID_NOTE', 'note is at most 500 characters');
    return { kind, category, currency: (b.currency ?? 'EGP') };
  }

  async create(sub: string, b: CreateInput) {
    const advanced = expensesAdvancedOn();
    const { kind, category, currency } = this.validate(b, advanced);
    const person = await this.person(sub, b.dependantId);
    let paymentState: 'PAID' | 'OUTSTANDING' = 'PAID';
    if (b.paymentState === 'OUTSTANDING') {
      if (!advanced) throw forbidden('FEATURE_DISABLED', 'Outstanding amounts are not enabled in this environment', { key: 'PATIENT_EXPENSES_ADVANCED_ENABLED' });
      if (kind !== 'EXPENSE') throw badRequest('INVALID_PAYMENT_STATE', 'Only an expense can be outstanding');
      if (!isIsoDate(b.dueOn)) throw badRequest('INVALID_DATE', 'dueOn is required for an outstanding amount');
      paymentState = 'OUTSTANDING';
    }
    if (b.relatedExpenseId) await this.checkReimbursement(sub, kind, b.relatedExpenseId, b.amountMinor!, currency, person);
    const all = await this.all(sub);
    const providerKey = normalizeProvider(b.providerName);
    const dups = paymentState === 'OUTSTANDING' ? [] : findDuplicates({ person, kind, amountMinor: b.amountMinor!, currency, occurredOn: b.occurredOn!, providerKey, receiptSha256: null }, all.map(asEntry));
    const id = newId('kx_pe');
    const row = await this.prisma.patientExpense.create({ data: {
      id, ownerSub: sub, person, kind, category, providerName: b.providerName?.trim() || null, providerKey, note: b.note?.trim() || null, amountMinor: b.amountMinor!, currency,
      occurredOn: paymentState === 'OUTSTANDING' ? b.dueOn! : b.occurredOn!, paymentState, dueOn: paymentState === 'OUTSTANDING' ? b.dueOn! : null,
      relatedExpenseId: b.relatedExpenseId ?? null, counterparty: b.counterparty ? String(b.counterparty).slice(0, 40) : null,
      state: dups.length ? 'POSSIBLE_DUPLICATE' : 'ACTIVE', duplicateOfId: dups[0]?.id ?? null, duplicateReason: dups[0]?.reason ?? null,
    } });
    await this.audit(sub, 'create', id, { kind, duplicate: dups.length > 0 });
    return { entry: view(row), possibleDuplicates: dups, counted: row.state === 'ACTIVE' };
  }

  private async checkReimbursement(sub: string, kind: Kind, relatedId: string, amountMinor: number, currency: string, person: string) {
    if (kind !== 'REIMBURSEMENT' && kind !== 'REFUND') throw badRequest('INVALID_RELATION', 'Only a reimbursement or refund can point at an expense');
    const exp = await this.prisma.patientExpense.findFirst({ where: { id: relatedId, ownerSub: sub, kind: 'EXPENSE' } });
    if (!exp) throw notFound('EXPENSE_NOT_FOUND', 'Expense not found');
    if (exp.currency !== currency) throw unprocessable('CURRENCY_MISMATCH', 'A reimbursement must be in the currency of the expense it relates to');
    if (exp.person !== person) throw unprocessable('PERSON_MISMATCH', 'A reimbursement must be for the same person as the expense');
    const others = await this.prisma.patientExpense.findMany({ where: { ownerSub: sub, relatedExpenseId: relatedId, kind: { in: ['REIMBURSEMENT', 'REFUND'] }, state: { not: 'VOIDED' } } });
    if (others.reduce((s, o) => s + o.amountMinor, 0) + amountMinor > exp.amountMinor) throw unprocessable('REIMBURSEMENT_EXCEEDS_EXPENSE', 'Reimbursements and refunds cannot exceed the expense they relate to');
  }

  async list(sub: string, q: { year?: string; month?: string; dependantId?: string; kind?: string; state?: string }) {
    const rows = await this.all(sub);
    const p = q.dependantId ? await this.person(sub, q.dependantId) : null;
    const y = q.year ? Number(q.year) : undefined, mo = q.month ? Number(q.month) : undefined;
    if ((q.year && !Number.isInteger(y)) || (q.month && (!Number.isInteger(mo) || mo! < 1 || mo! > 12))) throw badRequest('INVALID_PERIOD', 'year and month must be whole numbers');
    const out = rows.filter((r) => (!p || r.person === p) && (!q.kind || r.kind === q.kind) && (!q.state || r.state === q.state) && (y === undefined || inPeriod(r, { year: y, month: mo })));
    return { items: out.map(view), separateFrom: ['provider invoices', 'settled payments', 'institutional books'], source: 'PATIENT_ENTERED' };
  }
  async get(sub: string, id: string) { return view(await this.mine(sub, id)); }

  async update(sub: string, id: string, b: Partial<CreateInput>) {
    const r = await this.mine(sub, id);
    const next: CreateInput = { kind: r.kind, category: b.category ?? r.category, providerName: b.providerName ?? r.providerName ?? undefined, note: b.note ?? r.note ?? undefined, amountMinor: b.amountMinor ?? r.amountMinor, currency: r.currency, occurredOn: b.occurredOn ?? r.occurredOn };
    this.validate(next, expensesAdvancedOn());
    if (r.installmentGroupId && b.amountMinor !== undefined && b.amountMinor !== r.amountMinor) throw conflict('INSTALMENT_AMOUNT_LOCKED', 'Change the plan by removing and recreating it');
    const providerKey = normalizeProvider(next.providerName);
    const changedKey = next.amountMinor !== r.amountMinor || next.occurredOn !== r.occurredOn || providerKey !== r.providerKey;
    let state = r.state, dupId = r.duplicateOfId, dupReason = r.duplicateReason;
    if (changedKey && r.state !== 'VOIDED' && !r.dupReviewed && r.paymentState === 'PAID') {
      const others = (await this.all(sub)).filter((x) => x.id !== id);
      const dups = findDuplicates({ person: r.person, kind: r.kind as Kind, amountMinor: next.amountMinor!, currency: r.currency, occurredOn: next.occurredOn!, providerKey, receiptSha256: r.receiptSha256 }, others.map(asEntry));
      state = dups.length ? 'POSSIBLE_DUPLICATE' : 'ACTIVE'; dupId = dups[0]?.id ?? null; dupReason = dups[0]?.reason ?? null;
    }
    const row = await this.prisma.patientExpense.update({ where: { id }, data: {
      category: next.category!, providerName: next.providerName?.trim() || null, providerKey, note: next.note?.trim() || null, amountMinor: next.amountMinor!, occurredOn: r.paymentState === 'OUTSTANDING' ? r.occurredOn : next.occurredOn!,
      state, duplicateOfId: dupId, duplicateReason: dupReason,
    } });
    await this.audit(sub, 'update', id);
    return { entry: view(row), counted: row.state === 'ACTIVE' };
  }

  async remove(sub: string, id: string) {
    const r = await this.mine(sub, id);
    const kids = await this.prisma.patientExpense.count({ where: { ownerSub: sub, relatedExpenseId: id, state: { not: 'VOIDED' } } });
    if (kids) throw conflict('HAS_REIMBURSEMENTS', 'Remove the reimbursements and refunds linked to this expense first');
    if (r.receiptKey) await this.storage.delete(r.receiptKey).catch(() => undefined);
    await this.prisma.patientExpense.delete({ where: { id } });
    await this.audit(sub, 'delete', id);
    return { ok: true };
  }

  async putReceipt(sub: string, id: string, b: { mimeType?: string; contentBase64?: string }) {
    const r = await this.mine(sub, id);
    if (!b.mimeType || !(RECEIPT_TYPES as readonly string[]).includes(b.mimeType)) throw badRequest('INVALID_RECEIPT_TYPE', `Receipt must be ${RECEIPT_TYPES.join(', ')}`);
    if (typeof b.contentBase64 !== 'string' || !b.contentBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.contentBase64)) throw badRequest('INVALID_RECEIPT', 'contentBase64 must be base64');
    if (b.contentBase64.length > Math.ceil((MAX_RECEIPT_BYTES * 4) / 3) + 4) throw badRequest('RECEIPT_TOO_LARGE', `Receipt is at most ${MAX_RECEIPT_BYTES} bytes`);
    const bytes = Buffer.from(b.contentBase64, 'base64');
    if (!bytes.length || bytes.length > MAX_RECEIPT_BYTES) throw badRequest('RECEIPT_TOO_LARGE', `Receipt is at most ${MAX_RECEIPT_BYTES} bytes`);
    if (!receiptTypeOk(b.mimeType, bytes)) throw badRequest('RECEIPT_CONTENT_MISMATCH', 'The file content does not match its declared type');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const key = `patient-expenses/${createHash('sha256').update(sub).digest('hex').slice(0, 24)}/${id}`;
    await this.storage.put(key, bytes);
    const dups = (r.dupReviewed || r.state === 'VOIDED') ? [] : findDuplicates({ person: r.person, kind: r.kind as Kind, amountMinor: r.amountMinor, currency: r.currency, occurredOn: r.occurredOn, providerKey: r.providerKey, receiptSha256: sha }, (await this.all(sub)).filter((x) => x.id !== id).map(asEntry)).filter((d) => d.reason === 'SAME_RECEIPT');
    const row = await this.prisma.patientExpense.update({ where: { id }, data: {
      receiptKey: key, receiptMime: b.mimeType, receiptBytes: bytes.length, receiptSha256: sha,
      ...(dups.length ? { state: 'POSSIBLE_DUPLICATE', duplicateOfId: dups[0]!.id, duplicateReason: 'SAME_RECEIPT' } : {}),
    } });
    await this.audit(sub, 'receipt', id, { bytes: bytes.length, duplicate: dups.length > 0 });
    return { entry: view(row), possibleDuplicates: dups, counted: row.state === 'ACTIVE' };
  }

  async getReceipt(sub: string, id: string) {
    const r = await this.mine(sub, id);
    if (!r.receiptKey || !r.receiptMime) throw notFound('RECEIPT_NOT_FOUND', 'No receipt on this entry');
    return { bytes: await this.storage.get(r.receiptKey), mime: r.receiptMime };
  }

  /** Review of a possible duplicate: KEEP_BOTH (it is a distinct payment: it now counts, and is not flagged again) or REMOVE_THIS (void it and drop its receipt). */
  async resolveDuplicate(sub: string, id: string, action: string) {
    const r = await this.mine(sub, id);
    if (r.state !== 'POSSIBLE_DUPLICATE') throw conflict('NOT_A_POSSIBLE_DUPLICATE', 'This entry is not waiting for duplicate review');
    if (action !== 'KEEP_BOTH' && action !== 'REMOVE_THIS') throw badRequest('INVALID_ACTION', 'action must be KEEP_BOTH or REMOVE_THIS');
    if (action === 'REMOVE_THIS' && r.receiptKey) await this.storage.delete(r.receiptKey).catch(() => undefined);
    const row = await this.prisma.patientExpense.update({ where: { id }, data: action === 'KEEP_BOTH' ? { state: 'ACTIVE', dupReviewed: true } : { state: 'VOIDED', dupReviewed: true, receiptKey: null, receiptMime: null, receiptBytes: null } });
    await this.audit(sub, 'duplicate_review', id, { action });
    return { entry: view(row), counted: row.state === 'ACTIVE' };
  }

  async createInstalments(sub: string, b: CreateInput & { count?: number; firstDueOn?: string }) {
    if (!expensesAdvancedOn()) throw forbidden('FEATURE_DISABLED', 'Instalments are not enabled in this environment', { key: 'PATIENT_EXPENSES_ADVANCED_ENABLED' });
    const n = b.count;
    if (!Number.isInteger(n) || n! < 2 || n! > 24) throw badRequest('INVALID_COUNT', 'count must be a whole number from 2 to 24');
    if (!isIsoDate(b.firstDueOn)) throw badRequest('INVALID_DATE', 'firstDueOn must be a real date as yyyy-mm-dd');
    const { category, currency } = this.validate({ ...b, kind: 'EXPENSE', occurredOn: b.firstDueOn }, true);
    if (b.amountMinor! < n!) throw badRequest('INVALID_AMOUNT', 'Each instalment must be at least one minor unit');
    const person = await this.person(sub, b.dependantId);
    const group = newId('kx_pg'), parts = splitInstalments(b.amountMinor!, n!), providerKey = normalizeProvider(b.providerName);
    const rows = await this.prisma.$transaction(parts.map((amountMinor, i) => this.prisma.patientExpense.create({ data: {
      id: newId('kx_pe'), ownerSub: sub, person, kind: 'EXPENSE', category, providerName: b.providerName?.trim() || null, providerKey, note: b.note?.trim() || null, amountMinor, currency,
      occurredOn: addMonthsIso(b.firstDueOn!, i), dueOn: addMonthsIso(b.firstDueOn!, i), paymentState: 'OUTSTANDING', installmentGroupId: group, installmentSeq: i + 1, installmentCount: n!,
    } })));
    await this.audit(sub, 'installments', group, { count: n });
    return { groupId: group, items: rows.map(view), totalMinor: rows.reduce((s, r) => s + r.amountMinor, 0), paidSoFarMinor: 0 };
  }

  async markPaid(sub: string, id: string, b: { paidOn?: string }) {
    if (!expensesAdvancedOn()) throw forbidden('FEATURE_DISABLED', 'Instalments are not enabled in this environment', { key: 'PATIENT_EXPENSES_ADVANCED_ENABLED' });
    const r = await this.mine(sub, id);
    if (r.kind !== 'EXPENSE' || r.paymentState !== 'OUTSTANDING') throw conflict('NOT_OUTSTANDING', 'Only an outstanding expense can be marked paid');
    const paidOn = b.paidOn ?? todayIso();
    if (!isIsoDate(paidOn)) throw badRequest('INVALID_DATE', 'paidOn must be a real date as yyyy-mm-dd');
    const row = await this.prisma.patientExpense.update({ where: { id }, data: { paymentState: 'PAID', occurredOn: paidOn } });
    await this.audit(sub, 'mark_paid', id);
    return view(row);
  }

  private requireAdvanced() {
    if (!expensesAdvancedOn()) throw forbidden('FEATURE_DISABLED', 'Summaries and export are not enabled in this environment', { key: 'PATIENT_EXPENSES_ADVANCED_ENABLED' });
  }

  async summary(sub: string, q: { year?: string; month?: string; dependantId?: string; lang?: string }) {
    this.requireAdvanced();
    const lang = asLang(q.lang); const year = Number(q.year ?? new Date().getUTCFullYear()); const month = q.month ? Number(q.month) : undefined;
    if (!Number.isInteger(year) || (month !== undefined && (!Number.isInteger(month) || month < 1 || month > 12))) throw badRequest('INVALID_PERIOD', 'year and month must be whole numbers');
    const person = q.dependantId ? await this.person(sub, q.dependantId) : null;
    const entries = (await this.all(sub)).map(asEntry).filter((e) => !person || e.person === person);
    const scoped = entries.filter((e) => inPeriod(e, { year, month }));
    const totals = totalsByCurrency(scoped);
    return {
      period: month ? { year, month } : { year }, totals, accessible: totals.map((t) => summarySentence(lang, t.currency, t)),
      ...(month ? {} : { months: monthlyBreakdown(entries, year).map((m) => ({ month: m.month, totals: m.totals })) }),
      policy: POLICY_TEXT[lang], conversion: 'NONE', separateFrom: ['provider invoices', 'settled payments', 'institutional books'],
    };
  }

  /** Family view: only people the caller is guardian of (and the caller). A hidden subject is not derivable. */
  async family(sub: string, q: { year?: string; lang?: string }) {
    this.requireAdvanced();
    const lang = asLang(q.lang); const year = Number(q.year ?? new Date().getUTCFullYear());
    if (!Number.isInteger(year)) throw badRequest('INVALID_PERIOD', 'year must be a whole number');
    const visible = await this.visiblePersons(sub);
    const entries = (await this.all(sub)).map(asEntry).filter((e) => inPeriod(e, { year }));
    return { year, people: byPerson(entries, visible).map((p) => ({ ...p, accessible: p.totals.map((t) => summarySentence(lang, t.currency, t)) })), policy: POLICY_TEXT[lang], conversion: 'NONE' };
  }

  /** Manual ledger next to settled Kiorly payments. Two lines that are never added together; the settled side is read-only from the financial center. */
  async overview(sub: string, q: { year?: string }) {
    this.requireAdvanced();
    const year = Number(q.year ?? new Date().getUTCFullYear());
    if (!Number.isInteger(year)) throw badRequest('INVALID_PERIOD', 'year must be a whole number');
    const manual = totalsByCurrency((await this.all(sub)).map(asEntry).filter((e) => inPeriod(e, { year })));
    let settled: { available: boolean; byCurrency?: { currency: string; paidMinor: number; refundedMinor: number }[] } = { available: false };
    if (payOrchestrationOn()) {
      const c = (await this.finance.center(sub)) as { receipts: { currency: string; paidMinor: number; refundedMinor: number; paidAt: Date | null }[] };
      const m = new Map<string, { currency: string; paidMinor: number; refundedMinor: number }>();
      for (const x of c.receipts.filter((x) => x.paidAt && new Date(x.paidAt).getUTCFullYear() === year)) {
        const t = m.get(x.currency) ?? { currency: x.currency, paidMinor: 0, refundedMinor: 0 }; m.set(x.currency, t); t.paidMinor += x.paidMinor; t.refundedMinor += x.refundedMinor;
      }
      settled = { available: true, byCurrency: [...m.values()] };
    }
    return { year, manualPrivate: manual, settledKiorlyPayments: settled, combinedTotal: null, note: 'Shown side by side and never summed: a private estimate is not a settled payment.' };
  }

  async exportCsv(sub: string, q: { year?: string; lang?: string }) {
    this.requireAdvanced();
    const lang = asLang(q.lang); const year = q.year ? Number(q.year) : undefined;
    if (q.year && !Number.isInteger(year)) throw badRequest('INVALID_PERIOD', 'year must be a whole number');
    const rows = (await this.all(sub)).filter((r) => r.state !== 'VOIDED' && (year === undefined || inPeriod(r, { year })));
    const deps = await this.prisma.dependant.findMany({ where: { guardianSub: sub }, select: { id: true, nameEn: true, nameAr: true } });
    const name = (p: string) => (p.startsWith('sub:') ? pick(HEADERS, 'self', lang) : (() => { const d = deps.find((x) => `dep:${x.id}` === p); return d ? (lang === 'ar' && d.nameAr ? d.nameAr : d.nameEn) : '—'; })());
    const H = (k: string) => pick(HEADERS, k, lang);
    const head = ['date', 'person', 'kind', 'category', 'provider', 'amount', 'currency', 'status', 'counted', 'source'].map(H);
    const lines = [head.map(csvCell).join(',')];
    for (const r of rows) {
      const status = r.state === 'POSSIBLE_DUPLICATE' ? pick(STATE_LABELS, 'POSSIBLE_DUPLICATE', lang) : pick(STATE_LABELS, r.paymentState, lang);
      lines.push([r.occurredOn, name(r.person), pick(KIND_LABELS, r.kind, lang), pick(CATEGORY_LABELS, r.category, lang), r.providerName ?? '', minorToDecimal(r.amountMinor), r.currency, status, r.state === 'ACTIVE' ? H('yes') : H('no'), H('patientEntered')].map(csvCell).join(','));
    }
    const totals = totalsByCurrency(rows.map(asEntry));
    lines.push('', ...totals.map((t) => csvCell(summarySentence(lang, t.currency, t))), csvCell(POLICY_TEXT[lang]));
    await this.audit(sub, 'export', null, { rows: rows.length });
    return { filename: `kiorly-expenses-${year ?? 'all'}-${lang}.csv`, csv: `﻿${lines.join('\r\n')}\r\n` };
  }
}
