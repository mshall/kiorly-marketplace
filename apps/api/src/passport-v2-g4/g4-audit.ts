import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';

type Db = Pick<PrismaService, 'pv2G4Audit'>;
/** Append-only audit for sections 09 to 12: ids and reason codes only, never patient content. */
export const audit = (db: Db, domain: 'CATALOG' | 'PROVIDER' | 'PERSONA' | 'TRANSITION', subjectKind: string, subjectId: string, action: string, actor: string, detail?: Record<string, unknown>) =>
  db.pv2G4Audit.create({ data: { domain, subjectKind, subjectId, action, actor, detail: (detail ?? undefined) as never } });
