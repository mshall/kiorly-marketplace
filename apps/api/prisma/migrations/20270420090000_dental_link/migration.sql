-- Additive only: a link between a Kiorly patient account and a dental clinic patient record (references only; no dental records are stored in Kiorly).
CREATE TABLE "DentalLink" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "patientRef" TEXT NOT NULL,
    "clinicName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "DentalLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DentalLink_sub_orgRef_patientRef_key" ON "DentalLink"("sub", "orgRef", "patientRef");
CREATE INDEX "DentalLink_sub_revokedAt_idx" ON "DentalLink"("sub", "revokedAt");
