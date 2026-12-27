-- CreateTable
CREATE TABLE "AssistantUsageDaily" (
    "day" DATE NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "tokens" INTEGER NOT NULL DEFAULT 0,
    "costMinor" INTEGER NOT NULL DEFAULT 0,
    "conversations" INTEGER NOT NULL DEFAULT 0,
    "breakerTripped" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantUsageDaily_pkey" PRIMARY KEY ("day","market")
);


-- Raw-SQL objects Prisma does not model (equal to the baseline supplement)
ALTER TABLE "AssistantUsageDaily" ADD CONSTRAINT "AssistantUsageDaily_nonneg_check" CHECK (((tokens >= 0) AND ("costMinor" >= 0) AND (conversations >= 0)));
