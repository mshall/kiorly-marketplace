-- Licence evidence entered by Kiorly operations (3 Dec 2026): the Radiology partner contract carries no facility or radiation licence, so ops may record the evidence
-- they checked (number, expiry, where the document is kept). Who entered it is kept: that person cannot also confirm the approval. Additive, nullable.
ALTER TABLE "ImagingFacilityRecord" ADD COLUMN "licenceSource" TEXT;
ALTER TABLE "ImagingFacilityRecord" ADD COLUMN "licenceIssuer" TEXT;
ALTER TABLE "ImagingFacilityRecord" ADD COLUMN "licenceEvidenceRef" TEXT;
ALTER TABLE "ImagingFacilityRecord" ADD COLUMN "licenceEvidenceBy" TEXT;
ALTER TABLE "ImagingFacilityRecord" ADD COLUMN "licenceEvidenceAt" TIMESTAMP(3);
