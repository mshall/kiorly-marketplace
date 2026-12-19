-- V7-B Personal Health Organizer + My Doctors. Additive only; no existing table is touched.
CREATE TABLE "PatientOrganizerItem" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "docDate" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'PATIENT_ENTERED',
    "uploaderSub" TEXT NOT NULL,
    "verifyStatus" TEXT NOT NULL DEFAULT 'UNVERIFIED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "contactId" TEXT,
    "visitRef" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "noteEnc" TEXT,
    "textEnc" TEXT,
    "storageKey" TEXT,
    "fileName" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "priorVersions" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "quarantineReason" TEXT,
    "reviewReason" TEXT,
    "clientRequestId" TEXT,
    "archivedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PatientOrganizerItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PatientOrganizerItem_sub_clientRequestId_key" ON "PatientOrganizerItem"("sub", "clientRequestId");
CREATE INDEX "PatientOrganizerItem_sub_status_idx" ON "PatientOrganizerItem"("sub", "status");
CREATE INDEX "PatientOrganizerItem_sub_subjectRef_idx" ON "PatientOrganizerItem"("sub", "subjectRef");
CREATE INDEX "PatientOrganizerItem_sub_contactId_idx" ON "PatientOrganizerItem"("sub", "contactId");

CREATE TABLE "PatientOrganizerUpload" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "totalBytes" INTEGER NOT NULL,
    "chunkCount" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "received" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "itemId" TEXT,
    "clientRequestId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PatientOrganizerUpload_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PatientOrganizerUpload_sub_clientRequestId_key" ON "PatientOrganizerUpload"("sub", "clientRequestId");

CREATE TABLE "PatientContact" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PRACTITIONER',
    "specialty" TEXT,
    "phoneEnc" TEXT,
    "addressEnc" TEXT,
    "noteEnc" TEXT,
    "connection" TEXT NOT NULL DEFAULT 'SAVED_PRIVATELY',
    "providerRef" TEXT,
    "mergedIntoId" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PatientContact_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PatientContact_sub_idx" ON "PatientContact"("sub");

CREATE TABLE "PatientContactEvent" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT,
    "ref" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PatientContactEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PatientContactEvent_contactId_idx" ON "PatientContactEvent"("contactId");

CREATE TABLE "PatientPersonalAppointment" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "contactId" TEXT,
    "title" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "timeZone" TEXT NOT NULL DEFAULT 'Africa/Cairo',
    "placeEnc" TEXT,
    "noteEnc" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PatientPersonalAppointment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PatientPersonalAppointment_sub_startsAt_idx" ON "PatientPersonalAppointment"("sub", "startsAt");
