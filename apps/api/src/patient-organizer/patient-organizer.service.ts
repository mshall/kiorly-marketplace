import { createHash } from 'node:crypto';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { Inject, Injectable } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { decryptField, encryptField, sha256Hex } from '@kiorly/platform/common/crypto';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { STORAGE, type StorageAdapter } from '../records/records-public';
import { GuardianReads } from '../common/ports/guardian-reads';
import {
  CATEGORIES, CHUNK_MAX_BYTES, cleanText, contactTransition, inspectFile, isDeletable, matchesQuery, MAX_TEXT, norm, normPhone, PATIENT_DECLARABLE_SOURCES, safeFileName,
  SELF, TEXT_CATEGORIES, trustLabel, UPLOAD_TTL_MS, type Category, type Connection,
} from './patient-organizer-core';

type Json = Record<string, unknown>;
const dec = (s: string | null | undefined): string | null => (s ? decryptField(s) : null);
const isCategory = (v: unknown): v is Category => typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v);
const asDate = (v: unknown, field: string): Date | null => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw badRequest('INVALID_DATE', `${field} is not a valid date`);
  return d;
};
const tagList = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((t) => cleanText(t, 40)).filter((t): t is string => !!t))].slice(0, 12) : []);

@Injectable()
export class PatientOrganizerService {
  constructor(private readonly prisma: PrismaService, @Inject(STORAGE) private readonly storage: StorageAdapter, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads, private readonly guardians: GuardianReads) {}

  // ── helpers ──────────────────────────────────────────────────────────────
  /** Audit carries ids, closed codes and counts only: never titles, file names, notes, search text or contact details. */
  private audit(sub: string, action: string, resource: string, resourceId: string | null, meta: Json = {}) {
    return this.prisma.auditLog.create({ data: { actor: sub, action: `patient_organizer.${action}`, resource, resourceId, metadata: meta as never } });
  }
  private keyFor(sub: string, id: string, part = 'f') { return `org/${createHash('sha1').update(sub).digest('hex').slice(0, 12)}/${id}/${part}`; }

  /** SELF, or a dependant this account guards right now. A removed dependant is no longer a valid subject (authority revoked). */
  async subjects(sub: string): Promise<{ ref: string; label: string }[]> {
    const deps = await this.prisma.dependant.findMany({ where: { guardianSub: sub, deletedAt: null }, select: { id: true, nameEn: true, nameAr: true } });
    return [{ ref: SELF, label: 'SELF' }, ...deps.map((d) => ({ ref: d.id, label: d.nameEn || d.nameAr || d.id }))];
  }
  private async requireSubject(sub: string, ref: unknown): Promise<string> {
    const r = typeof ref === 'string' && ref ? ref : SELF;
    if (r === SELF) return SELF;
    // AH-C2 P12-12b (D16): G1 guardianFacts, `linked` only - this site has NO expiry rule today, so `expired` is ignored to keep its answers.
    // An unavailable owner throws the typed 503: no item is created or changed under an unverified subject. (The label list `subjects` stays on its F5 read.)
    const id = r.trim();
    const d = await this.guardians.guardianFacts(sub, id);
    if (!d.linked) throw forbidden('SUBJECT_NOT_AUTHORISED', 'You do not manage this person');
    return id;
  }

  // ── items ────────────────────────────────────────────────────────────────
  private async present(sub: string, r: any, contactNames?: Map<string, string>) {
    const contactName = r.contactId ? contactNames?.get(r.contactId) ?? null : null;
    return {
      id: r.id, subjectRef: r.subjectRef, category: r.category, title: r.title, docDate: r.docDate?.toISOString() ?? null,
      label: trustLabel(r), version: r.version, contactId: r.contactId, contactName, visitRef: r.visitRef, tags: r.tags,
      hasFile: !!r.storageKey, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, hasNote: !!r.noteEnc, hasText: !!r.textEnc,
      status: r.status, quarantineReason: r.quarantineReason, reviewReason: r.reviewReason, deletable: isDeletable(r),
      createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    };
  }
  private async names(sub: string): Promise<Map<string, string>> {
    return new Map((await this.prisma.patientContact.findMany({ where: { sub }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  }
  private async owned(sub: string, id: string) {
    const r = await this.prisma.patientOrganizerItem.findFirst({ where: { id, sub, status: { not: 'DELETED' } } });
    if (!r) throw notFound('NOT_FOUND', 'Item not found');
    const ok = (await this.subjects(sub)).some((s) => s.ref === r.subjectRef);
    if (!ok) throw forbidden('SUBJECT_NOT_AUTHORISED', 'You no longer manage this person');
    return r;
  }
  private async checkContact(sub: string, id: unknown): Promise<string | null> {
    if (id === undefined || id === null || id === '') return null;
    const c = await this.prisma.patientContact.findFirst({ where: { id: String(id), sub } });
    if (!c) throw badRequest('CONTACT_NOT_FOUND', 'Unknown contact');
    return c.id;
  }

  async create(sub: string, b: Json) {
    const category = b.category;
    if (!isCategory(category)) throw badRequest('INVALID_CATEGORY', 'Unknown category', { allowed: CATEGORIES });
    const title = cleanText(b.title, 160);
    if (!title) throw badRequest('TITLE_REQUIRED', 'A title is required');
    const subjectRef = await this.requireSubject(sub, b.subjectRef);
    const source = (b.source ?? 'PATIENT_ENTERED') as string;
    if (!(PATIENT_DECLARABLE_SOURCES as readonly string[]).includes(source)) throw forbidden('SOURCE_NOT_DECLARABLE', 'Only PATIENT_ENTERED or IMPORTED can be declared; provider-issued records arrive from the provider');
    const clientRequestId = cleanText(b.clientRequestId, 80);
    if (clientRequestId) {
      const again = await this.prisma.patientOrganizerItem.findUnique({ where: { sub_clientRequestId: { sub, clientRequestId } } });
      if (again) return this.present(sub, again, await this.names(sub));
    }
    const contactId = await this.checkContact(sub, b.contactId);
    const base = { sub, subjectRef, category, title, docDate: asDate(b.docDate, 'docDate'), source, uploaderSub: sub, contactId, visitRef: cleanText(b.visitRef, 80) ?? null, tags: tagList(b.tags), noteEnc: cleanText(b.note, MAX_TEXT) ? encryptField(cleanText(b.note, MAX_TEXT)!) : null, clientRequestId: clientRequestId ?? null };
    const id = newId('kx_org');
    if ((TEXT_CATEGORIES as readonly string[]).includes(category) && b.contentBase64 === undefined) {
      const text = cleanText(b.text, MAX_TEXT);
      if (!text) throw badRequest('TEXT_REQUIRED', 'Write the text to save');
      const r = await this.prisma.patientOrganizerItem.create({ data: { id, ...base, textEnc: encryptField(text) } });
      await this.audit(sub, 'item_created', 'PatientOrganizerItem', id, { category, kind: 'TEXT' });
      return this.present(sub, r, await this.names(sub));
    }
    const r = await this.storeFile(sub, id, base, String(b.fileName ?? ''), String(b.mimeType ?? ''), b.contentBase64);
    return this.present(sub, r, await this.names(sub));
  }

  /** Validates bytes, keeps them encrypted, or quarantines: an unsafe file keeps a row (so the patient sees why) but never its bytes. */
  private async storeFile(sub: string, id: string, base: Json, fileName: string, mimeType: string, contentBase64: unknown) {
    if (typeof contentBase64 !== 'string' || !contentBase64) throw badRequest('FILE_REQUIRED', 'A file is required for this category');
    const buf = Buffer.from(contentBase64, 'base64');
    if (buf.length > cfg().vaultMaxBytes) throw badRequest('FILE_TOO_LARGE', `Max ${cfg().vaultMaxBytes} bytes`, { maxBytes: cfg().vaultMaxBytes });
    const verdict = inspectFile(mimeType, buf);
    if (!verdict.ok && (verdict.reason === 'UNSUPPORTED_TYPE' || verdict.reason === 'EMPTY')) throw badRequest(verdict.reason === 'EMPTY' ? 'EMPTY_FILE' : 'UNSUPPORTED_FILE_TYPE', 'Only non-empty PDF, JPEG and PNG files can be saved');
    const common = { id, ...base, fileName: safeFileName(fileName), mimeType, sizeBytes: buf.length, sha256: sha256Hex(buf) } as never;
    if (!verdict.ok) {
      const r = await this.prisma.patientOrganizerItem.create({ data: { ...(common as object), status: 'QUARANTINED', quarantineReason: verdict.reason } as never });
      await this.audit(sub, 'file_quarantined', 'PatientOrganizerItem', id, { reason: verdict.reason });
      return r;
    }
    const key = this.keyFor(sub, id);
    await this.storage.put(key, buf);
    try {
      const r = await this.prisma.patientOrganizerItem.create({ data: { ...(common as object), storageKey: key } as never });
      await this.audit(sub, 'item_created', 'PatientOrganizerItem', id, { category: (base as Json).category, kind: 'FILE', sizeBytes: buf.length });
      return r;
    } catch (e) { await this.storage.delete(key); throw e; }
  }

  async list(sub: string, q: Json) {
    const allowed = (await this.subjects(sub)).map((s) => s.ref);
    const subject = typeof q.subject === 'string' && q.subject ? q.subject : undefined;
    if (subject && !allowed.includes(subject)) throw forbidden('SUBJECT_NOT_AUTHORISED', 'You do not manage this person');
    const archived = q.archived === 'true' || q.archived === true;
    const status = archived ? { in: ['ARCHIVED'] } : { in: ['ACTIVE', 'QUARANTINED', 'UNDER_REVIEW'] };
    const where: Json = { sub, subjectRef: subject ?? { in: allowed }, status };
    if (typeof q.category === 'string' && q.category) { if (!isCategory(q.category)) throw badRequest('INVALID_CATEGORY', 'Unknown category'); where.category = q.category; }
    if (typeof q.contactId === 'string' && q.contactId) where.contactId = q.contactId;
    if (typeof q.visitRef === 'string' && q.visitRef) where.visitRef = q.visitRef;
    const from = asDate(q.from, 'from'); const to = asDate(q.to, 'to');
    if (from || to) where.docDate = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    const names = await this.names(sub);
    const rows = await this.prisma.patientOrganizerItem.findMany({ where: where as never, orderBy: [{ docDate: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], take: 500 });
    const qq = typeof q.q === 'string' ? q.q.slice(0, 100) : '';
    const hits = rows.filter((r) => matchesQuery({ title: r.title, fileName: r.fileName, tags: r.tags, category: r.category, contactName: r.contactId ? names.get(r.contactId) : null }, qq));
    return { items: await Promise.all(hits.map((r) => this.present(sub, r, names))), subjects: await this.subjects(sub), categories: CATEGORIES };
  }

  async detail(sub: string, id: string) {
    const r = await this.owned(sub, id);
    return { ...(await this.present(sub, r, await this.names(sub))), note: dec(r.noteEnc), text: dec(r.textEnc), versions: [...(r.priorVersions as Json[]).map((v) => ({ version: v.version, sizeBytes: v.sizeBytes, at: v.at })), ...(r.storageKey ? [{ version: r.version, sizeBytes: r.sizeBytes, at: r.updatedAt.toISOString() }] : [])] };
  }

  async update(sub: string, id: string, b: Json) {
    const r = await this.owned(sub, id);
    if (r.status === 'QUARANTINED' || r.status === 'UNDER_REVIEW') throw conflict('ITEM_LOCKED', 'This item cannot be edited in its current state');
    const data: Json = {};
    if (b.title !== undefined) { const t = cleanText(b.title, 160); if (!t) throw badRequest('TITLE_REQUIRED', 'A title is required'); data.title = t; }
    if (b.category !== undefined) { if (!isCategory(b.category)) throw badRequest('INVALID_CATEGORY', 'Unknown category'); data.category = b.category; }
    if (b.docDate !== undefined) data.docDate = asDate(b.docDate, 'docDate');
    if (b.tags !== undefined) data.tags = tagList(b.tags);
    if (b.contactId !== undefined) data.contactId = await this.checkContact(sub, b.contactId);
    if (b.visitRef !== undefined) data.visitRef = cleanText(b.visitRef, 80) ?? null;
    if (b.note !== undefined) { const n = cleanText(b.note, MAX_TEXT); data.noteEnc = n ? encryptField(n) : null; }
    if (b.text !== undefined) {
      if (r.source === 'PROVIDER_ISSUED' || r.source === 'CORRECTED') throw forbidden('ORIGINAL_IMMUTABLE', 'A provider original cannot be changed');
      const t = cleanText(b.text, MAX_TEXT); if (!t) throw badRequest('TEXT_REQUIRED', 'Write the text to save'); data.textEnc = encryptField(t); data.version = r.version + 1;
    }
    const u = await this.prisma.patientOrganizerItem.update({ where: { id }, data: data as never });
    await this.audit(sub, 'item_updated', 'PatientOrganizerItem', id, { fields: Object.keys(data) });
    return this.present(sub, u, await this.names(sub));
  }

  /** A new file becomes version N+1; the previous bytes stay retrievable by version. Provider originals are never replaced. */
  async newVersion(sub: string, id: string, b: Json) {
    const r = await this.owned(sub, id);
    if (r.source === 'PROVIDER_ISSUED' || r.source === 'CORRECTED') throw forbidden('ORIGINAL_IMMUTABLE', 'A provider original cannot be changed');
    if (r.status !== 'ACTIVE' || !r.storageKey) throw conflict('ITEM_LOCKED', 'Only an active file item can get a new version');
    const buf = Buffer.from(String(b.contentBase64 ?? ''), 'base64');
    if (buf.length > cfg().vaultMaxBytes) throw badRequest('FILE_TOO_LARGE', 'File too large');
    const mimeType = String(b.mimeType ?? '');
    const v = inspectFile(mimeType, buf);
    if (!v.ok) throw badRequest('FILE_REFUSED', 'The new file was refused', { reason: v.reason });
    const key = this.keyFor(sub, id, `v${r.version + 1}`);
    await this.storage.put(key, buf);
    const prior = [...(r.priorVersions as Json[]), { version: r.version, storageKey: r.storageKey, sizeBytes: r.sizeBytes, sha256: r.sha256, mimeType: r.mimeType, at: r.updatedAt.toISOString() }];
    const u = await this.prisma.patientOrganizerItem.update({ where: { id }, data: { storageKey: key, version: r.version + 1, priorVersions: prior as never, sizeBytes: buf.length, sha256: sha256Hex(buf), mimeType, fileName: safeFileName(String(b.fileName ?? r.fileName ?? 'file')), verifyStatus: 'UNVERIFIED' } });
    await this.audit(sub, 'item_new_version', 'PatientOrganizerItem', id, { version: u.version });
    return this.present(sub, u, await this.names(sub));
  }

  async content(sub: string, id: string, version?: number) {
    const r = await this.owned(sub, id);
    if (r.status !== 'ACTIVE' && r.status !== 'ARCHIVED') throw forbidden('CONTENT_UNAVAILABLE', 'This file is not available');
    let key = r.storageKey; let mime = r.mimeType;
    if (version && version !== r.version) {
      const p = (r.priorVersions as Json[]).find((x) => x.version === version);
      if (!p) throw notFound('NOT_FOUND', 'Version not found');
      key = p.storageKey as string; mime = (p.mimeType as string) ?? mime;
    }
    if (!key) throw notFound('NO_FILE', 'This item has no file');
    await this.audit(sub, 'file_viewed', 'PatientOrganizerItem', id, { version: version ?? r.version });
    return { bytes: await this.storage.get(key), mimeType: mime ?? 'application/octet-stream', fileName: r.fileName ?? 'file' };
  }

  async archive(sub: string, id: string, archived: boolean) {
    const r = await this.owned(sub, id);
    if (archived && r.status !== 'ACTIVE') throw conflict('ITEM_LOCKED', 'Only an active item can be archived');
    if (!archived && r.status !== 'ARCHIVED') throw conflict('NOT_ARCHIVED', 'The item is not archived');
    const u = await this.prisma.patientOrganizerItem.update({ where: { id }, data: { status: archived ? 'ARCHIVED' : 'ACTIVE', archivedAt: archived ? new Date() : null } });
    await this.audit(sub, archived ? 'item_archived' : 'item_restored', 'PatientOrganizerItem', id);
    return this.present(sub, u, await this.names(sub));
  }

  async remove(sub: string, id: string) {
    const r = await this.owned(sub, id);
    if (!isDeletable(r)) throw forbidden('NOT_DELETABLE', 'A provider original cannot be deleted; archive it instead');
    const keys = [r.storageKey, ...(r.priorVersions as Json[]).map((v) => v.storageKey as string)].filter((k): k is string => !!k);
    for (const k of keys) await this.storage.delete(k);
    await this.prisma.patientOrganizerItem.update({ where: { id }, data: { status: 'DELETED', deletedAt: new Date(), storageKey: null, textEnc: null, noteEnc: null, fileName: null, priorVersions: [] as never, title: 'deleted' } });
    await this.audit(sub, 'item_deleted', 'PatientOrganizerItem', id, { files: keys.length });
    return { ok: true };
  }

  /** Wrong-person upload: the item leaves every view and file access stops until the patient resolves it explicitly. */
  async flagWrongPerson(sub: string, id: string, reason: unknown) {
    const r = await this.owned(sub, id);
    if (r.status !== 'ACTIVE' && r.status !== 'ARCHIVED') throw conflict('ITEM_LOCKED', 'This item cannot be flagged now');
    const u = await this.prisma.patientOrganizerItem.update({ where: { id }, data: { status: 'UNDER_REVIEW', reviewReason: cleanText(reason, 200) ?? 'WRONG_PERSON' } });
    await this.audit(sub, 'wrong_person_flagged', 'PatientOrganizerItem', id, { fromSubject: r.subjectRef });
    return this.present(sub, u, await this.names(sub));
  }
  async resolveWrongPerson(sub: string, id: string, b: Json) {
    const r = await this.owned(sub, id);
    if (r.status !== 'UNDER_REVIEW') throw conflict('NOT_UNDER_REVIEW', 'The item is not under review');
    if (b.action === 'REASSIGN') {
      const to = await this.requireSubject(sub, b.subjectRef);
      if (to === r.subjectRef) throw badRequest('SAME_SUBJECT', 'Choose a different person');
      const u = await this.prisma.patientOrganizerItem.update({ where: { id }, data: { subjectRef: to, status: 'ACTIVE', reviewReason: null, visitRef: null } });
      await this.audit(sub, 'wrong_person_reassigned', 'PatientOrganizerItem', id, { from: r.subjectRef, to });
      return this.present(sub, u, await this.names(sub));
    }
    if (b.action === 'KEEP') {
      const u = await this.prisma.patientOrganizerItem.update({ where: { id }, data: { status: 'ACTIVE', reviewReason: null } });
      await this.audit(sub, 'wrong_person_kept', 'PatientOrganizerItem', id);
      return this.present(sub, u, await this.names(sub));
    }
    throw badRequest('INVALID_ACTION', 'action must be REASSIGN or KEEP');
  }

  /** Portable manifest of the account's organizer data (private notes included because it is the owner's own export). File bytes are fetched one by one through content. */
  async exportAll(sub: string) {
    const allowed = (await this.subjects(sub)).map((s) => s.ref);
    const items = await this.prisma.patientOrganizerItem.findMany({ where: { sub, status: { in: ['ACTIVE', 'ARCHIVED'] }, subjectRef: { in: allowed } }, orderBy: { createdAt: 'asc' } });
    const contacts = await this.prisma.patientContact.findMany({ where: { sub }, orderBy: { createdAt: 'asc' } });
    const appts = await this.prisma.patientPersonalAppointment.findMany({ where: { sub }, orderBy: { startsAt: 'asc' } });
    await this.audit(sub, 'exported', 'PatientOrganizer', null, { items: items.length, contacts: contacts.length, appointments: appts.length });
    return {
      exportedAt: new Date().toISOString(), format: 'kiorly-organizer-export/1',
      items: items.map((r) => ({ id: r.id, subjectRef: r.subjectRef, category: r.category, title: r.title, docDate: r.docDate?.toISOString() ?? null, label: trustLabel(r), version: r.version, tags: r.tags, status: r.status, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, sha256: r.sha256, note: dec(r.noteEnc), text: dec(r.textEnc), fileUrl: r.storageKey ? `/api/v1/me/organizer/items/${r.id}/content` : null })),
      contacts: contacts.map((c) => this.presentContact(c)),
      appointments: appts.map((a) => this.presentAppt(a)),
    };
  }

  // ── interrupted-upload recovery ──────────────────────────────────────────
  async initUpload(sub: string, b: Json) {
    const clientRequestId = cleanText(b.clientRequestId, 80);
    if (!clientRequestId) throw badRequest('CLIENT_REQUEST_ID_REQUIRED', 'clientRequestId is required so an interrupted upload can resume');
    const existing = await this.prisma.patientOrganizerUpload.findUnique({ where: { sub_clientRequestId: { sub, clientRequestId } } });
    if (existing) return this.presentUpload(existing);
    if (!isCategory(b.category) || (TEXT_CATEGORIES as readonly string[]).includes(b.category)) throw badRequest('INVALID_CATEGORY', 'A file category is required');
    const title = cleanText(b.title, 160); if (!title) throw badRequest('TITLE_REQUIRED', 'A title is required');
    const totalBytes = Number(b.totalBytes); const chunkCount = Number(b.chunkCount);
    if (!Number.isInteger(totalBytes) || totalBytes < 1 || totalBytes > cfg().vaultMaxBytes) throw badRequest('FILE_TOO_LARGE', `Max ${cfg().vaultMaxBytes} bytes`);
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 64 || chunkCount * CHUNK_MAX_BYTES < totalBytes) throw badRequest('INVALID_CHUNKS', 'Invalid chunk plan');
    if (!/^[a-f0-9]{64}$/.test(String(b.sha256 ?? ''))) throw badRequest('SHA256_REQUIRED', 'sha256 of the whole file is required');
    const u = await this.prisma.patientOrganizerUpload.create({ data: { id: newId('kx_oup'), sub, subjectRef: await this.requireSubject(sub, b.subjectRef), category: b.category, title, fileName: safeFileName(String(b.fileName ?? '')), mimeType: String(b.mimeType ?? ''), totalBytes, chunkCount, sha256: String(b.sha256), clientRequestId, expiresAt: new Date(Date.now() + UPLOAD_TTL_MS) } });
    return this.presentUpload(u);
  }
  private presentUpload(u: any) { return { id: u.id, status: u.status, chunkCount: u.chunkCount, received: [...u.received].sort((a: number, b: number) => a - b), itemId: u.itemId, expiresAt: u.expiresAt.toISOString() }; }
  private async openUpload(sub: string, id: string) {
    const u = await this.prisma.patientOrganizerUpload.findFirst({ where: { id, sub } });
    if (!u) throw notFound('NOT_FOUND', 'Upload not found');
    return u;
  }
  async uploadStatus(sub: string, id: string) { return this.presentUpload(await this.openUpload(sub, id)); }
  async putChunk(sub: string, id: string, index: number, contentBase64: unknown) {
    const u = await this.openUpload(sub, id);
    if (u.status !== 'OPEN' || u.expiresAt < new Date()) throw conflict('UPLOAD_CLOSED', 'This upload is closed or expired');
    if (!Number.isInteger(index) || index < 0 || index >= u.chunkCount) throw badRequest('INVALID_CHUNK', 'Chunk index out of range');
    const buf = Buffer.from(String(contentBase64 ?? ''), 'base64');
    if (!buf.length || buf.length > CHUNK_MAX_BYTES) throw badRequest('INVALID_CHUNK', 'Chunk empty or too large');
    await this.storage.put(this.keyFor(sub, u.id, `c${index}`), buf);
    const received = [...new Set([...u.received, index])];
    return this.presentUpload(await this.prisma.patientOrganizerUpload.update({ where: { id: u.id }, data: { received } }));
  }
  async completeUpload(sub: string, id: string, b: Json) {
    const u = await this.openUpload(sub, id);
    if (u.status === 'COMPLETED' && u.itemId) return this.present(sub, await this.owned(sub, u.itemId), await this.names(sub));
    if (u.status !== 'OPEN') throw conflict('UPLOAD_CLOSED', 'This upload is closed');
    const missing = Array.from({ length: u.chunkCount }, (_, i) => i).filter((i) => !u.received.includes(i));
    if (missing.length) throw conflict('UPLOAD_INCOMPLETE', 'Some chunks are missing; resume them', { missing });
    const parts: Buffer[] = [];
    for (let i = 0; i < u.chunkCount; i++) parts.push(await this.storage.get(this.keyFor(sub, u.id, `c${i}`)));
    const all = Buffer.concat(parts);
    const cleanup = async () => { for (let i = 0; i < u.chunkCount; i++) await this.storage.delete(this.keyFor(sub, u.id, `c${i}`)); };
    if (all.length !== u.totalBytes || sha256Hex(all) !== u.sha256) { await this.prisma.patientOrganizerUpload.update({ where: { id: u.id }, data: { received: [] } }); await cleanup(); throw conflict('UPLOAD_CORRUPT', 'The assembled file does not match; send the chunks again'); }
    const item = await this.storeFile(sub, newId('kx_org'), { sub, subjectRef: u.subjectRef, category: u.category, title: u.title, docDate: asDate(b.docDate, 'docDate'), source: 'PATIENT_ENTERED', uploaderSub: sub, contactId: await this.checkContact(sub, b.contactId), visitRef: null, tags: tagList(b.tags), clientRequestId: `up:${u.id}` }, u.fileName, u.mimeType, all.toString('base64'));
    await this.prisma.patientOrganizerUpload.update({ where: { id: u.id }, data: { status: 'COMPLETED', itemId: item.id } });
    await cleanup();
    return this.present(sub, item, await this.names(sub));
  }
  async abortUpload(sub: string, id: string) {
    const u = await this.openUpload(sub, id);
    if (u.status === 'OPEN') {
      for (const i of u.received) await this.storage.delete(this.keyFor(sub, u.id, `c${i}`));
      await this.prisma.patientOrganizerUpload.update({ where: { id: u.id }, data: { status: 'ABORTED', received: [] } });
    }
    return { ok: true };
  }

  // ── My Doctors ───────────────────────────────────────────────────────────
  presentContact(c: any) {
    return { id: c.id, name: c.name, kind: c.kind, specialty: c.specialty, phone: dec(c.phoneEnc), address: dec(c.addressEnc), note: dec(c.noteEnc), connection: c.connection, providerRef: c.connection === 'SAVED_PRIVATELY' ? null : c.providerRef, mergedIntoId: c.mergedIntoId, archived: !!c.archivedAt, isPrivate: c.connection === 'SAVED_PRIVATELY', createdAt: c.createdAt.toISOString() };
  }
  private async ownedContact(sub: string, id: string) {
    const c = await this.prisma.patientContact.findFirst({ where: { id, sub } });
    if (!c) throw notFound('NOT_FOUND', 'Contact not found');
    return c;
  }
  private async event(sub: string, contactId: string, type: string, fromState?: string | null, toState?: string | null, ref?: string | null) {
    await this.prisma.patientContactEvent.create({ data: { id: newId('kx_pce'), sub, contactId, type, fromState: fromState ?? null, toState: toState ?? null, ref: ref ?? null } });
  }

  async createContact(sub: string, b: Json) {
    const name = cleanText(b.name, 120); if (!name) throw badRequest('NAME_REQUIRED', 'A name is required');
    const kind = b.kind === 'FACILITY' ? 'FACILITY' : 'PRACTITIONER';
    const phone = cleanText(b.phone, 40); const address = cleanText(b.address, 300); const note = cleanText(b.note, MAX_TEXT);
    const c = await this.prisma.patientContact.create({ data: { id: newId('kx_pct'), sub, name, kind, specialty: cleanText(b.specialty, 80) ?? null, phoneEnc: phone ? encryptField(phone) : null, addressEnc: address ? encryptField(address) : null, noteEnc: note ? encryptField(note) : null } });
    await this.event(sub, c.id, 'CREATED', null, c.connection);
    await this.audit(sub, 'contact_saved', 'PatientContact', c.id, { kind });
    return this.presentContact(c);
  }
  async listContacts(sub: string, includeArchived = false) {
    const rows = await this.prisma.patientContact.findMany({ where: { sub, mergedIntoId: null, ...(includeArchived ? {} : { archivedAt: null }) }, orderBy: { name: 'asc' } });
    return { contacts: rows.map((c) => this.presentContact(c)), duplicates: this.duplicateGroups(rows) };
  }
  /** Possible duplicates inside the patient's OWN contacts only (same normalised name or same phone). Never matched against providers. */
  private duplicateGroups(rows: any[]): string[][] {
    const by = new Map<string, string[]>();
    for (const c of rows) {
      const keys = [`n:${norm(c.name)}`]; const p = dec(c.phoneEnc); if (p && normPhone(p).length >= 7) keys.push(`p:${normPhone(p)}`);
      for (const k of keys) by.set(k, [...(by.get(k) ?? []), c.id]);
    }
    const groups = [...by.values()].filter((g) => g.length > 1).map((g) => g.sort());
    return [...new Map(groups.map((g) => [g.join('|'), g])).values()];
  }
  async contactDetail(sub: string, id: string) {
    const c = await this.ownedContact(sub, id);
    const ids = [c.id, ...(await this.prisma.patientContact.findMany({ where: { sub, mergedIntoId: c.id }, select: { id: true } })).map((x) => x.id)];
    const [items, appts, history] = await Promise.all([
      this.prisma.patientOrganizerItem.count({ where: { sub, contactId: { in: ids }, status: { in: ['ACTIVE', 'ARCHIVED'] } } }),
      this.prisma.patientPersonalAppointment.findMany({ where: { sub, contactId: { in: ids } }, orderBy: { startsAt: 'desc' }, take: 50 }),
      this.prisma.patientContactEvent.findMany({ where: { sub, contactId: { in: ids } }, orderBy: { createdAt: 'asc' } }),
    ]);
    return { ...this.presentContact(c), documents: items, appointments: appts.map((a) => this.presentAppt(a)), history: history.map((h) => ({ type: h.type, from: h.fromState, to: h.toState, at: h.createdAt.toISOString() })), mergedFrom: ids.slice(1) };
  }
  async updateContact(sub: string, id: string, b: Json) {
    await this.ownedContact(sub, id);
    const data: Json = {};
    if (b.name !== undefined) { const n = cleanText(b.name, 120); if (!n) throw badRequest('NAME_REQUIRED', 'A name is required'); data.name = n; }
    if (b.specialty !== undefined) data.specialty = cleanText(b.specialty, 80) ?? null;
    for (const [k, f, m] of [['phone', 'phoneEnc', 40], ['address', 'addressEnc', 300], ['note', 'noteEnc', MAX_TEXT]] as const) if (b[k] !== undefined) { const v = cleanText(b[k], m); data[f] = v ? encryptField(v) : null; }
    if (b.archived !== undefined) data.archivedAt = b.archived ? new Date() : null;
    const c = await this.prisma.patientContact.update({ where: { id }, data: data as never });
    await this.audit(sub, 'contact_updated', 'PatientContact', id, { fields: Object.keys(data) });
    return this.presentContact(c);
  }
  async deleteContact(sub: string, id: string) {
    const c = await this.ownedContact(sub, id);
    if (c.connection !== 'SAVED_PRIVATELY') throw conflict('LINK_ACTIVE', 'Reverse the connection first');
    await this.prisma.$transaction([
      this.prisma.patientOrganizerItem.updateMany({ where: { sub, contactId: id }, data: { contactId: null } }),
      this.prisma.patientPersonalAppointment.updateMany({ where: { sub, contactId: id }, data: { contactId: null } }),
      this.prisma.patientContact.deleteMany({ where: { id, sub } }),
      this.prisma.patientContactEvent.deleteMany({ where: { sub, contactId: id } }),
    ]);
    await this.audit(sub, 'contact_deleted', 'PatientContact', id);
    return { ok: true };
  }

  /** Patient-initiated only, to a provider that exists in the Kiorly directory. Never inferred from names or phones. Grants the provider nothing: no history, documents or notes are sent. */
  async requestConnection(sub: string, id: string, providerRef: unknown) {
    const c = await this.ownedContact(sub, id);
    const ref = cleanText(providerRef, 80); if (!ref) throw badRequest('PROVIDER_REQUIRED', 'Choose the provider to connect to');
    const next = contactTransition(c.connection as Connection, 'REQUEST');
    if (!next) throw conflict('INVALID_TRANSITION', 'This contact is already connected or requested');
    const p = await this.providerReads.findFirst({ where: { id: ref, status: 'LIVE' }, select: { id: true } });
    if (!p) throw badRequest('PROVIDER_NOT_FOUND', 'That provider is not available for connection');
    const u = await this.prisma.patientContact.update({ where: { id }, data: { connection: next, providerRef: p.id } });
    await this.event(sub, id, 'CONNECTION_REQUESTED', c.connection, next, p.id);
    await this.audit(sub, 'connection_requested', 'PatientContact', id, { providerRef: p.id });
    return this.presentContact(u);
  }
  /** Provider-side confirmation hook (called by the provider relationship flow, never by a patient route). */
  async markVerifiedByProvider(contactId: string, providerRef: string) {
    const c = await this.prisma.patientContact.findFirst({ where: { id: contactId, providerRef } });
    if (!c) throw notFound('NOT_FOUND', 'Contact not found');
    const next = contactTransition(c.connection as Connection, 'VERIFY');
    if (!next) throw conflict('INVALID_TRANSITION', 'No pending request to verify');
    await this.prisma.patientContact.update({ where: { id: c.id }, data: { connection: next } });
    await this.event(c.sub, c.id, 'CONNECTION_VERIFIED', c.connection, next, providerRef);
    await this.audit(`provider:${providerRef}`, 'connection_verified', 'PatientContact', c.id);
  }
  /** Reverses a request or a verified link (mistaken link). The private history stays with the patient; the provider gets no access. */
  async reverseConnection(sub: string, id: string) {
    const c = await this.ownedContact(sub, id);
    const next = contactTransition(c.connection as Connection, 'REVERSE');
    if (!next) throw conflict('INVALID_TRANSITION', 'This contact is not linked');
    const u = await this.prisma.patientContact.update({ where: { id }, data: { connection: next, providerRef: null } });
    await this.event(sub, id, 'LINK_REVERSED', c.connection, next, c.providerRef);
    await this.audit(sub, 'connection_reversed', 'PatientContact', id, { from: c.connection });
    return this.presentContact(u);
  }
  async merge(sub: string, id: string, intoId: unknown) {
    const a = await this.ownedContact(sub, id); const bId = String(intoId ?? '');
    if (bId === id) throw badRequest('SAME_CONTACT', 'Choose a different contact');
    const b = await this.ownedContact(sub, bId);
    if (a.mergedIntoId || b.mergedIntoId) throw conflict('ALREADY_MERGED', 'One of the contacts is already merged');
    if (a.connection !== 'SAVED_PRIVATELY') throw conflict('LINK_ACTIVE', 'Reverse the connection before merging');
    await this.prisma.$transaction([
      this.prisma.patientContact.update({ where: { id }, data: { mergedIntoId: b.id } }),
      this.prisma.patientOrganizerItem.updateMany({ where: { sub, contactId: id }, data: { contactId: b.id, tags: { push: `merged:${id}` } } }),
      this.prisma.patientPersonalAppointment.updateMany({ where: { sub, contactId: id }, data: { contactId: b.id } }),
    ]);
    await this.event(sub, b.id, 'MERGED', null, null, id);
    await this.audit(sub, 'contact_merged', 'PatientContact', id, { into: b.id });
    return this.presentContact((await this.ownedContact(sub, b.id)));
  }
  /** Undo a merge: the contact returns and gets back exactly the items that were tagged as coming from it. */
  async unmerge(sub: string, id: string) {
    const a = await this.ownedContact(sub, id);
    if (!a.mergedIntoId) throw conflict('NOT_MERGED', 'This contact is not merged');
    const tag = `merged:${id}`;
    const items = await this.prisma.patientOrganizerItem.findMany({ where: { sub, tags: { has: tag } }, select: { id: true, tags: true } });
    await this.prisma.$transaction([
      this.prisma.patientContact.update({ where: { id }, data: { mergedIntoId: null } }),
      ...items.map((i) => this.prisma.patientOrganizerItem.update({ where: { id: i.id }, data: { contactId: id, tags: i.tags.filter((t) => t !== tag) } })),
    ]);
    await this.event(sub, id, 'UNMERGED', null, null, a.mergedIntoId);
    await this.audit(sub, 'contact_unmerged', 'PatientContact', id, { restoredItems: items.length });
    return this.presentContact(await this.ownedContact(sub, id));
  }

  // ── personal appointments ────────────────────────────────────────────────
  presentAppt(a: any) {
    return { id: a.id, subjectRef: a.subjectRef, contactId: a.contactId, title: a.title, startsAt: a.startsAt.toISOString(), endsAt: a.endsAt?.toISOString() ?? null, timeZone: a.timeZone, place: dec(a.placeEnc), note: dec(a.noteEnc), status: a.status, kind: 'PERSONAL_ENTRY' as const, isConfirmedReservation: false as const, createdAt: a.createdAt.toISOString() };
  }
  async createAppt(sub: string, b: Json) {
    const title = cleanText(b.title, 160); if (!title) throw badRequest('TITLE_REQUIRED', 'A title is required');
    const startsAt = asDate(b.startsAt, 'startsAt'); if (!startsAt) throw badRequest('INVALID_DATE', 'startsAt is required');
    const endsAt = asDate(b.endsAt, 'endsAt'); if (endsAt && endsAt <= startsAt) throw badRequest('INVALID_RANGE', 'endsAt must be after startsAt');
    const place = cleanText(b.place, 300); const note = cleanText(b.note, MAX_TEXT);
    const a = await this.prisma.patientPersonalAppointment.create({ data: { id: newId('kx_pap'), sub, subjectRef: await this.requireSubject(sub, b.subjectRef), contactId: await this.checkContact(sub, b.contactId), title, startsAt, endsAt, timeZone: cleanText(b.timeZone, 60) ?? 'Africa/Cairo', placeEnc: place ? encryptField(place) : null, noteEnc: note ? encryptField(note) : null } });
    await this.audit(sub, 'appointment_added', 'PatientPersonalAppointment', a.id);
    return this.presentAppt(a);
  }
  async listAppts(sub: string, q: Json) {
    const allowed = (await this.subjects(sub)).map((s) => s.ref);
    const upcoming = q.upcoming === 'true';
    const rows = await this.prisma.patientPersonalAppointment.findMany({ where: { sub, subjectRef: { in: allowed }, ...(upcoming ? { startsAt: { gte: new Date() }, status: 'PLANNED' } : {}) }, orderBy: { startsAt: upcoming ? 'asc' : 'desc' }, take: 200 });
    return { appointments: rows.map((a) => this.presentAppt(a)) };
  }
  async updateAppt(sub: string, id: string, b: Json) {
    const a = await this.prisma.patientPersonalAppointment.findFirst({ where: { id, sub } });
    if (!a) throw notFound('NOT_FOUND', 'Appointment not found');
    const data: Json = {};
    if (b.title !== undefined) { const t = cleanText(b.title, 160); if (!t) throw badRequest('TITLE_REQUIRED', 'A title is required'); data.title = t; }
    if (b.startsAt !== undefined) { const s = asDate(b.startsAt, 'startsAt'); if (!s) throw badRequest('INVALID_DATE', 'startsAt is required'); data.startsAt = s; }
    if (b.endsAt !== undefined) data.endsAt = asDate(b.endsAt, 'endsAt');
    if (b.contactId !== undefined) data.contactId = await this.checkContact(sub, b.contactId);
    for (const [k, f, m] of [['place', 'placeEnc', 300], ['note', 'noteEnc', MAX_TEXT]] as const) if (b[k] !== undefined) { const v = cleanText(b[k], m); data[f] = v ? encryptField(v) : null; }
    if (b.status !== undefined) { if (!['PLANNED', 'CANCELLED', 'DONE'].includes(String(b.status))) throw badRequest('INVALID_STATUS', 'Unknown status'); data.status = b.status; }
    const s = (data.startsAt as Date | undefined) ?? a.startsAt; const e = (data.endsAt as Date | null | undefined) ?? a.endsAt;
    if (e && e <= s) throw badRequest('INVALID_RANGE', 'endsAt must be after startsAt');
    const u = await this.prisma.patientPersonalAppointment.update({ where: { id }, data: data as never });
    await this.audit(sub, 'appointment_updated', 'PatientPersonalAppointment', id, { fields: Object.keys(data) });
    return this.presentAppt(u);
  }
  async deleteAppt(sub: string, id: string) {
    const r = await this.prisma.patientPersonalAppointment.deleteMany({ where: { id, sub } });
    if (!r.count) throw notFound('NOT_FOUND', 'Appointment not found');
    await this.audit(sub, 'appointment_deleted', 'PatientPersonalAppointment', id);
    return { ok: true };
  }

  /** First-run summary so the app shows a real empty state with an immediate task and the "second visit keeps value" counts. */
  async overview(sub: string) {
    const allowed = (await this.subjects(sub)).map((s) => s.ref);
    const [items, contacts, upcoming] = await Promise.all([
      this.prisma.patientOrganizerItem.count({ where: { sub, status: 'ACTIVE', subjectRef: { in: allowed } } }),
      this.prisma.patientContact.count({ where: { sub, mergedIntoId: null, archivedAt: null } }),
      this.prisma.patientPersonalAppointment.count({ where: { sub, subjectRef: { in: allowed }, status: 'PLANNED', startsAt: { gte: new Date() } } }),
    ]);
    return { items, contacts, upcomingPersonalAppointments: upcoming, isEmpty: items + contacts + upcoming === 0, requires: { provider: false, payment: false, location: false, marketplace: false } };
  }
}
