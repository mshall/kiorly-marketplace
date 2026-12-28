-- CreateTable
CREATE TABLE "AssistantSession" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "channelConversationId" TEXT NOT NULL,
    "sub" TEXT,
    "phoneHash" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'START',
    "language" TEXT NOT NULL DEFAULT 'ar',
    "consentVersion" TEXT NOT NULL DEFAULT '',
    "tokenBudgetUsed" INTEGER NOT NULL DEFAULT 0,
    "costMinorUsed" INTEGER NOT NULL DEFAULT 0,
    "turns" INTEGER NOT NULL DEFAULT 0,
    "lastToolAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "context" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AssistantSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantTurn" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "direction" TEXT NOT NULL,
    "redactedText" TEXT NOT NULL DEFAULT '',
    "intent" TEXT,
    "toolName" TEXT,
    "modelMode" TEXT NOT NULL DEFAULT 'mock',
    "tokensIn" INTEGER NOT NULL DEFAULT 0,
    "tokensOut" INTEGER NOT NULL DEFAULT 0,
    "costMinor" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "outcome" TEXT NOT NULL DEFAULT 'OK',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "purgeAfter" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantTurn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantToolCall" (
    "id" TEXT NOT NULL,
    "turnId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "argsRedacted" JSONB NOT NULL DEFAULT '{}',
    "resultKind" TEXT NOT NULL,
    "resultRef" TEXT,
    "confirmNonceHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantToolCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantCostDimDaily" (
    "day" DATE NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "dim" TEXT NOT NULL,
    "dimKey" TEXT NOT NULL,
    "tokens" INTEGER NOT NULL DEFAULT 0,
    "costMinor" INTEGER NOT NULL DEFAULT 0,
    "breakerTripped" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantCostDimDaily_pkey" PRIMARY KEY ("day","market","dim","dimKey")
);

-- CreateTable
CREATE TABLE "AssistantEscalation" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "ackBy" TEXT,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "transcript" JSONB NOT NULL DEFAULT '[]',
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,

    CONSTRAINT "AssistantEscalation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantConfirmation" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetRef" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "nonceHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "resultRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantConfirmation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantLink" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AssistantSession_channelConversationId_key" ON "AssistantSession"("channelConversationId");

-- CreateIndex
CREATE INDEX "AssistantSession_sub_idx" ON "AssistantSession"("sub");

-- CreateIndex
CREATE INDEX "AssistantSession_phoneHash_idx" ON "AssistantSession"("phoneHash");

-- CreateIndex
CREATE INDEX "AssistantSession_expiresAt_idx" ON "AssistantSession"("expiresAt");

-- CreateIndex
CREATE INDEX "AssistantTurn_purgeAfter_idx" ON "AssistantTurn"("purgeAfter");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantTurn_sessionId_seq_direction_key" ON "AssistantTurn"("sessionId", "seq", "direction");

-- CreateIndex
CREATE INDEX "AssistantToolCall_turnId_idx" ON "AssistantToolCall"("turnId");

-- CreateIndex
CREATE INDEX "AssistantToolCall_createdAt_idx" ON "AssistantToolCall"("createdAt");

-- CreateIndex
CREATE INDEX "AssistantCostDimDaily_market_dim_day_idx" ON "AssistantCostDimDaily"("market", "dim", "day");

-- CreateIndex
CREATE INDEX "AssistantEscalation_status_slaDueAt_idx" ON "AssistantEscalation"("status", "slaDueAt");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantConfirmation_nonceHash_key" ON "AssistantConfirmation"("nonceHash");

-- CreateIndex
CREATE INDEX "AssistantConfirmation_sessionId_idx" ON "AssistantConfirmation"("sessionId");

-- CreateIndex
CREATE INDEX "AssistantConfirmation_expiresAt_idx" ON "AssistantConfirmation"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantLink_tokenHash_key" ON "AssistantLink"("tokenHash");

-- CreateIndex
CREATE INDEX "AssistantLink_expiresAt_idx" ON "AssistantLink"("expiresAt");

-- AddForeignKey
ALTER TABLE "AssistantTurn" ADD CONSTRAINT "AssistantTurn_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantToolCall" ADD CONSTRAINT "AssistantToolCall_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES "AssistantTurn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantEscalation" ADD CONSTRAINT "AssistantEscalation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConfirmation" ADD CONSTRAINT "AssistantConfirmation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Raw-SQL objects Prisma does not model (equal to the baseline supplement)
ALTER TABLE "AssistantConfirmation" ADD CONSTRAINT "AssistantConfirmation_kind_check" CHECK ((kind = ANY (ARRAY['BOOK'::text, 'RESCHEDULE'::text, 'CANCEL'::text])));

ALTER TABLE "AssistantEscalation" ADD CONSTRAINT "AssistantEscalation_status_check" CHECK ((status = ANY (ARRAY['OPEN'::text, 'ACKED'::text, 'CLOSED'::text])));

ALTER TABLE "AssistantLink" ADD CONSTRAINT "AssistantLink_intent_check" CHECK ((intent = ANY (ARRAY['BOOK'::text, 'VERIFY'::text, 'PAY'::text, 'CONSENT'::text])));

ALTER TABLE "AssistantTurn" ADD CONSTRAINT "AssistantTurn_direction_check" CHECK ((direction = ANY (ARRAY['IN'::text, 'OUT'::text])));
