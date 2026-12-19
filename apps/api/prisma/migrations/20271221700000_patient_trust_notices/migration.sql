-- V7-I patient notices: per-purpose notice preferences and their append-only history. Additive only.
CREATE TABLE "PatientNoticePreference" (
    "sub" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientNoticePreference_pkey" PRIMARY KEY ("sub","purpose")
);

CREATE TABLE "PatientNoticePreferenceEvent" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'APP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PatientNoticePreferenceEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PatientNoticePreferenceEvent_sub_createdAt_idx" ON "PatientNoticePreferenceEvent"("sub", "createdAt");
