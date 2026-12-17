-- PASSPORT_SCALE_01 ps-05 (sections 09, 10, 13, 14, 18, 25). Additive only: new tables, no change to existing ones.
-- CreateTable
CREATE TABLE "PassportListingVersion" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "fields" JSONB NOT NULL DEFAULT '{}',
    "sourceFields" JSONB NOT NULL DEFAULT '{}',
    "sourceHash" TEXT NOT NULL DEFAULT '',
    "formulaVersion" TEXT NOT NULL DEFAULT 'readiness-v1',
    "score" INTEGER NOT NULL DEFAULT 0,
    "readiness" JSONB NOT NULL DEFAULT '{}',
    "alternateRubric" JSONB,
    "sponsored" BOOLEAN NOT NULL DEFAULT false,
    "submittedBy" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "consentBy" TEXT,
    "consentAt" TIMESTAMP(3),
    "termsVersion" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportListingVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportListingEvent" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportListingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportSafetyHold" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "releasedAt" TIMESTAMP(3),
    "releasedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportSafetyHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportCapacitySlot" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "resourceKind" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "blocked" BOOLEAN NOT NULL DEFAULT false,
    "timeZone" TEXT NOT NULL DEFAULT 'Africa/Cairo',
    "prepMinutes" INTEGER NOT NULL DEFAULT 0,
    "travelBufferMinutes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportCapacitySlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportExternalCalendar" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3),
    "busy" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportExternalCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReservation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "status" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "holdExpiresAt" TIMESTAMP(3),
    "pendingReason" TEXT,
    "origin" TEXT NOT NULL,
    "assistingChannel" TEXT,
    "agreementVersion" TEXT,
    "commissionBasis" TEXT NOT NULL,
    "commissionBps" INTEGER,
    "paymentRef" TEXT,
    "appliedCallbacks" JSONB NOT NULL DEFAULT '[]',
    "refundDue" BOOLEAN NOT NULL DEFAULT false,
    "serviceCode" TEXT,
    "completedAt" TIMESTAMP(3),
    "bookingIntentId" TEXT,
    "waitlistEntryId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReservationSlot" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "slotId" TEXT NOT NULL,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "PassportReservationSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReservationOverride" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "fromBasis" JSONB NOT NULL,
    "toBasis" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportReservationOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReservationEvent" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportReservationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportWaitlistEntry" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "resourceId" TEXT,
    "windowFrom" TIMESTAMP(3) NOT NULL,
    "windowTo" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "offerReservationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportWaitlistEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportServiceRequest" (
    "id" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "issuerOrgId" TEXT,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'ISSUED',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "route" TEXT NOT NULL DEFAULT 'PARTICIPATING',
    "currentRecipientOrgId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "financialRef" TEXT,
    "expiresAt" TIMESTAMP(3),
    "fulfilledAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportServiceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportServiceRequestEvent" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "recipientOrgId" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportServiceRequestEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportProviderInvite" (
    "id" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "contactHash" TEXT NOT NULL,
    "contactMasked" TEXT NOT NULL,
    "displayName" TEXT,
    "state" TEXT NOT NULL DEFAULT 'CREATED',
    "tokenHash" TEXT NOT NULL,
    "codeHash" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT 'DOCUMENT_DELIVERY',
    "grantRevokedAt" TIMESTAMP(3),
    "grantExpiresAt" TIMESTAMP(3),
    "claimedOrgId" TEXT,
    "claimReviewedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportProviderInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportTrustObservation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "refId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportTrustObservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReview" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "text" TEXT,
    "flags" JSONB NOT NULL DEFAULT '[]',
    "providerResponse" TEXT,
    "moderatedBy" TEXT,
    "moderationNote" TEXT,
    "appealNote" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportMarketplaceActivation" (
    "id" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "termsVersion" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "optedOutAt" TIMESTAMP(3),
    "communications" JSONB,
    "profile" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportMarketplaceActivation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportRelationshipEvent" (
    "id" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "providerOrgId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportRelationshipEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PassportListingVersion_orgId_status_idx" ON "PassportListingVersion"("orgId", "status");

-- CreateIndex
CREATE INDEX "PassportListingVersion_status_subjectKind_idx" ON "PassportListingVersion"("status", "subjectKind");

-- CreateIndex
CREATE UNIQUE INDEX "PassportListingVersion_subjectKind_subjectRef_version_key" ON "PassportListingVersion"("subjectKind", "subjectRef", "version");

-- CreateIndex
CREATE INDEX "PassportListingEvent_listingId_createdAt_idx" ON "PassportListingEvent"("listingId", "createdAt");

-- CreateIndex
CREATE INDEX "PassportSafetyHold_subjectKind_subjectRef_idx" ON "PassportSafetyHold"("subjectKind", "subjectRef");

-- CreateIndex
CREATE INDEX "PassportCapacitySlot_orgId_startsAt_idx" ON "PassportCapacitySlot"("orgId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportCapacitySlot_resourceId_startsAt_key" ON "PassportCapacitySlot"("resourceId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportExternalCalendar_resourceId_key" ON "PassportExternalCalendar"("resourceId");

-- CreateIndex
CREATE INDEX "PassportReservation_orgId_status_idx" ON "PassportReservation"("orgId", "status");

-- CreateIndex
CREATE INDEX "PassportReservation_status_holdExpiresAt_idx" ON "PassportReservation"("status", "holdExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportReservation_patientSub_idempotencyKey_key" ON "PassportReservation"("patientSub", "idempotencyKey");

-- CreateIndex
CREATE INDEX "PassportReservationSlot_slotId_idx" ON "PassportReservationSlot"("slotId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportReservationSlot_reservationId_slotId_key" ON "PassportReservationSlot"("reservationId", "slotId");

-- CreateIndex
CREATE INDEX "PassportReservationOverride_reservationId_idx" ON "PassportReservationOverride"("reservationId");

-- CreateIndex
CREATE INDEX "PassportReservationEvent_reservationId_createdAt_idx" ON "PassportReservationEvent"("reservationId", "createdAt");

-- CreateIndex
CREATE INDEX "PassportWaitlistEntry_orgId_status_windowFrom_idx" ON "PassportWaitlistEntry"("orgId", "status", "windowFrom");

-- CreateIndex
CREATE INDEX "PassportWaitlistEntry_patientSub_idx" ON "PassportWaitlistEntry"("patientSub");

-- CreateIndex
CREATE INDEX "PassportServiceRequest_patientSub_state_idx" ON "PassportServiceRequest"("patientSub", "state");

-- CreateIndex
CREATE INDEX "PassportServiceRequest_currentRecipientOrgId_state_idx" ON "PassportServiceRequest"("currentRecipientOrgId", "state");

-- CreateIndex
CREATE INDEX "PassportServiceRequestEvent_requestId_createdAt_idx" ON "PassportServiceRequestEvent"("requestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportProviderInvite_tokenHash_key" ON "PassportProviderInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "PassportProviderInvite_patientSub_createdAt_idx" ON "PassportProviderInvite"("patientSub", "createdAt");

-- CreateIndex
CREATE INDEX "PassportProviderInvite_patientSub_contactHash_idx" ON "PassportProviderInvite"("patientSub", "contactHash");

-- CreateIndex
CREATE INDEX "PassportTrustObservation_orgId_metric_occurredAt_idx" ON "PassportTrustObservation"("orgId", "metric", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportTrustObservation_metric_refId_key" ON "PassportTrustObservation"("metric", "refId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportReview_reservationId_key" ON "PassportReview"("reservationId");

-- CreateIndex
CREATE INDEX "PassportReview_orgId_state_idx" ON "PassportReview"("orgId", "state");

-- CreateIndex
CREATE INDEX "PassportReview_patientSub_idx" ON "PassportReview"("patientSub");

-- CreateIndex
CREATE UNIQUE INDEX "PassportMarketplaceActivation_patientSub_key" ON "PassportMarketplaceActivation"("patientSub");

-- CreateIndex
CREATE INDEX "PassportRelationshipEvent_patientSub_providerOrgId_idx" ON "PassportRelationshipEvent"("patientSub", "providerOrgId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportRelationshipEvent_origin_refId_key" ON "PassportRelationshipEvent"("origin", "refId");

-- AddForeignKey
ALTER TABLE "PassportReservationSlot" ADD CONSTRAINT "PassportReservationSlot_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "PassportReservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportReservationOverride" ADD CONSTRAINT "PassportReservationOverride_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "PassportReservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportReservationEvent" ADD CONSTRAINT "PassportReservationEvent_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "PassportReservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportServiceRequestEvent" ADD CONSTRAINT "PassportServiceRequestEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PassportServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- s10: capacity can never go negative or above the stated capacity, whatever code path writes it.
ALTER TABLE "PassportCapacitySlot" ADD CONSTRAINT "PassportCapacitySlot_reserved_range" CHECK ("reserved" >= 0 AND "reserved" <= "capacity" AND "capacity" >= 1);

-- s10: origin, assisting channel, agreement version and commission basis are immutable. A correction is an audited PassportReservationOverride row.
CREATE OR REPLACE FUNCTION passport_reservation_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."origin" IS DISTINCT FROM OLD."origin"
     OR NEW."assistingChannel" IS DISTINCT FROM OLD."assistingChannel"
     OR NEW."agreementVersion" IS DISTINCT FROM OLD."agreementVersion"
     OR NEW."commissionBasis" IS DISTINCT FROM OLD."commissionBasis"
     OR NEW."commissionBps" IS DISTINCT FROM OLD."commissionBps" THEN
    RAISE EXCEPTION 'PASSPORT_RESERVATION_ORIGIN_IMMUTABLE' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PassportReservation_immutable" BEFORE UPDATE ON "PassportReservation" FOR EACH ROW EXECUTE FUNCTION passport_reservation_immutable();

-- s18: private feedback is never publishable (not retroactively either): kind never changes, and a PRIVATE row stays PRIVATE.
CREATE OR REPLACE FUNCTION passport_review_private_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."kind" IS DISTINCT FROM OLD."kind" THEN RAISE EXCEPTION 'PASSPORT_REVIEW_KIND_IMMUTABLE' USING ERRCODE = 'check_violation'; END IF;
  IF OLD."kind" = 'PRIVATE' AND NEW."state" IS DISTINCT FROM 'PRIVATE' THEN RAISE EXCEPTION 'PASSPORT_PRIVATE_FEEDBACK_NEVER_PUBLISHED' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PassportReview_private_guard" BEFORE UPDATE ON "PassportReview" FOR EACH ROW EXECUTE FUNCTION passport_review_private_guard();
ALTER TABLE "PassportReview" ADD CONSTRAINT "PassportReview_kind_state" CHECK (("kind" = 'PRIVATE' AND "state" = 'PRIVATE') OR ("kind" = 'PUBLIC' AND "state" <> 'PRIVATE'));
ALTER TABLE "PassportReview" ADD CONSTRAINT "PassportReview_rating" CHECK ("rating" BETWEEN 1 AND 5);
