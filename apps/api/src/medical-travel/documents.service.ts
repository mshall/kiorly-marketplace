import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { RecordsService } from '../records/records-public';

/**
 * A patient shares one of their own vault files with one agency, for one request. The file never moves: it is read from the vault each time while the
 * consent is live, so withdrawing it, deleting the record or letting it expire closes access at once. Every read is written to the audit log.
 */
@Injectable()
export class TravelDocumentsService {
  constructor(private readonly prisma: PrismaService, private readonly records: RecordsService) {}

  private audit(actor: string, action: string, id: string, metadata: Record<string, string> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action: `medical_travel.${action}`, resource: 'TravelDocumentShare', resourceId: id, metadata } });
  }

  private async myInquiry(sub: string, inquiryId: string) {
    const i = await this.prisma.travelInquiry.findFirst({ where: { id: inquiryId, patientSub: sub } });
    if (!i) throw notFound('INQUIRY_NOT_FOUND', 'Request not found');
    return i;
  }

  async share(u: AuthUser, inquiryId: string, input: { recordId: string; consent: boolean; days?: number }) {
    const inquiry = await this.myInquiry(u.sub, inquiryId);
    if (!input.consent) throw badRequest('CONSENT_REQUIRED', 'Confirm that you agree to share this document');
    if (inquiry.status === 'CANCELLED') throw conflict('INQUIRY_CLOSED', 'This request was withdrawn');
    const record = await this.prisma.sharedRecord.findFirst({ where: { id: input.recordId, sub: u.sub, status: 'ACTIVE', storageKey: { not: null } } });
    if (!record) throw notFound('RECORD_NOT_FOUND', 'Choose one of your own uploaded documents');
    const expiresAt = new Date(Date.now() + (input.days ?? 90) * 86_400_000);
    const live = await this.prisma.travelDocumentShare.findFirst({ where: { inquiryId, recordId: record.id, revokedAt: null, expiresAt: { gt: new Date() } } });
    if (live) return live;
    const row = await this.prisma.travelDocumentShare.create({ data: { agencyId: inquiry.agencyId, inquiryId, patientSub: u.sub, recordId: record.id, title: record.title ?? record.fileName ?? '', expiresAt } });
    await this.audit(u.sub, 'document_shared', row.id, { agencyId: inquiry.agencyId, inquiryId });
    return row;
  }

  async mine(u: AuthUser, inquiryId: string) {
    await this.myInquiry(u.sub, inquiryId);
    return this.prisma.travelDocumentShare.findMany({ where: { inquiryId, patientSub: u.sub }, orderBy: { createdAt: 'desc' } });
  }

  async revoke(u: AuthUser, id: string) {
    const res = await this.prisma.travelDocumentShare.updateMany({ where: { id, patientSub: u.sub, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!res.count) throw notFound('SHARE_NOT_FOUND', 'No active share with that id');
    await this.audit(u.sub, 'document_share_revoked', id);
    return { id, revoked: true };
  }

  private live(agencyId: string) {
    return { agencyId, revokedAt: null, expiresAt: { gt: new Date() } };
  }

  async forAgency(agencyId: string, inquiryId: string) {
    const rows = await this.prisma.travelDocumentShare.findMany({ where: { ...this.live(agencyId), inquiryId }, orderBy: { createdAt: 'desc' } });
    return rows.map((r) => ({ id: r.id, title: r.title, sharedAt: r.createdAt, expiresAt: r.expiresAt }));
  }

  async download(u: AuthUser, agencyId: string, id: string) {
    const share = await this.prisma.travelDocumentShare.findFirst({ where: { ...this.live(agencyId), id } });
    if (!share) throw notFound('SHARE_NOT_FOUND', 'The document is not shared with you');
    const file = await this.records.content(share.patientSub, share.recordId);
    await this.audit(u.sub, 'document_read', id, { agencyId });
    return file;
  }
}
