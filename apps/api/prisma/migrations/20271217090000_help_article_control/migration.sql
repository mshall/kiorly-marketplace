-- Help Center (Workstream F): additive append-only archive/restore log for administrative help articles. No existing table or column changes.
-- Down: ./down.sql (not run by migrate deploy; exercised in test/help-center.int.spec.ts).
CREATE TABLE IF NOT EXISTS "HelpArticleControl" (
    "id" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HelpArticleControl_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HelpArticleControl_status_chk" CHECK ("status" IN ('ARCHIVED','RESTORED'))
);
CREATE INDEX IF NOT EXISTS "HelpArticleControl_articleId_createdAt_idx" ON "HelpArticleControl"("articleId", "createdAt");
