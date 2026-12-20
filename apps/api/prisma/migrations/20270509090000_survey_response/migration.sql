-- Contracts 1.63.0 (additive): answers given on the shared Kiorly survey page; the comment is cleared once the product has it.
CREATE TABLE "SurveyResponse" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "surveyRef" TEXT NOT NULL,
    "nps" INTEGER NOT NULL,
    "commentEnc" TEXT,
    "answeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    CONSTRAINT "SurveyResponse_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SurveyResponse_clientKey_orgRef_surveyRef_key" ON "SurveyResponse"("clientKey", "orgRef", "surveyRef");
CREATE INDEX "SurveyResponse_deliveredAt_attempts_idx" ON "SurveyResponse"("deliveredAt", "attempts");
