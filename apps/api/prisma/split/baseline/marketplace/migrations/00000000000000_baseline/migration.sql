-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "target" TEXT NOT NULL DEFAULT 'INTERNAL',
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerAccessIntent" (
    "id" TEXT NOT NULL,
    "intentKey" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "zone" TEXT NOT NULL,
    "delegate" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "compensations" JSONB NOT NULL DEFAULT '[]',
    "uncompensated" JSONB NOT NULL DEFAULT '[]',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolveAfter" TIMESTAMP(3) NOT NULL,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),
    "compensatedAt" TIMESTAMP(3),

    CONSTRAINT "OwnerAccessIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RxPharmacyBinding" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "encounterId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pharmacyId" TEXT,
    "sub" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "RxPharmacyBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RxRelayDelivery" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "eventId" TEXT NOT NULL,
    "targetKey" TEXT NOT NULL,
    "registrationId" TEXT,
    "type" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "encounterId" TEXT NOT NULL,
    "prescriptionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "lastHttpStatus" INTEGER,
    "outcome" TEXT,
    "envelopeEnc" TEXT,
    "envelopeSha256" TEXT NOT NULL,
    "consentTokenSha256" TEXT,
    "patientRefSha256" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "deadAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RxRelayDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KvState" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KvState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "InboxEvent" (
    "id" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sourceDb" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "InboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplicaRecord" (
    "model" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "sourceDb" TEXT NOT NULL,
    "version" BIGINT NOT NULL,
    "payload" JSONB NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReplicaRecord_pkey" PRIMARY KEY ("model","recordId")
);

-- CreateTable
CREATE TABLE "PatientInsuranceMembership" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "insurerName" TEXT NOT NULL,
    "administratorName" TEXT,
    "planName" TEXT,
    "networkName" TEXT,
    "memberNumberLast4" TEXT,
    "memberNumberHash" TEXT,
    "policyRef" TEXT,
    "relationship" TEXT NOT NULL DEFAULT 'SELF',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "verificationStatus" TEXT NOT NULL DEFAULT 'PATIENT_DECLARED',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientInsuranceMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivationRedemption" (
    "id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "patientRef" TEXT,
    "dependantId" TEXT,
    "vertical" TEXT NOT NULL,
    "marketCode" TEXT NOT NULL,
    "next" TEXT NOT NULL,
    "attribution" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REDEEMED',
    "redeemedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivationRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsEvent" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "specialtyCode" TEXT,
    "providerId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "code" TEXT,
    "district" TEXT,
    "careType" TEXT,
    "serviceLocation" TEXT,
    "eventKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Review" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "kiorlyAppointmentId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "text" TEXT,
    "status" TEXT NOT NULL DEFAULT 'VISIBLE',
    "moderationFlags" JSONB,
    "clinicReply" TEXT,
    "editableUntil" TIMESTAMP(3) NOT NULL,
    "syncStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "providerType" TEXT NOT NULL DEFAULT 'CLINIC_DOCTOR',
    "source" TEXT NOT NULL DEFAULT 'KIORLY_BOOKING',
    "orgRef" TEXT,
    "dimensions" JSONB,
    "configVersion" INTEGER,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "recommendNps" INTEGER,
    "authorLabel" TEXT,
    "locale" TEXT,
    "commentState" TEXT NOT NULL DEFAULT 'NONE',
    "countsInRating" BOOLEAN NOT NULL DEFAULT true,
    "replyAt" TIMESTAMP(3),
    "reportCount" INTEGER NOT NULL DEFAULT 0,
    "surveyResponseId" TEXT,

    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModerationCase" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "kind" TEXT NOT NULL DEFAULT 'FILTER',
    "matches" JSONB,
    "note" TEXT,

    CONSTRAINT "ModerationCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderRating" (
    "id" TEXT NOT NULL,
    "providerType" TEXT NOT NULL,
    "providerRef" TEXT NOT NULL,
    "orgRef" TEXT,
    "average" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "count" INTEGER NOT NULL DEFAULT 0,
    "distribution" JSONB NOT NULL,
    "dimensions" JSONB NOT NULL,
    "bayesScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderRating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewTypeConfig" (
    "providerType" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "dimensions" JSONB NOT NULL,
    "tags" JSONB NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewTypeConfig_pkey" PRIMARY KEY ("providerType")
);

-- CreateTable
CREATE TABLE "ReviewLexiconTerm" (
    "id" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewLexiconTerm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "ReviewReport" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "reporterKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Complaint" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "bookingId" TEXT,
    "category" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "homeVisit" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Complaint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelConversation" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "phone" TEXT NOT NULL,
    "sub" TEXT,
    "state" TEXT NOT NULL DEFAULT 'IDLE',
    "context" JSONB,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "lastInboundAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SharedRecord" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "clinicId" TEXT,
    "kiorlyPatientId" TEXT,
    "dependantId" TEXT,
    "sourceRef" TEXT,
    "sourceEventId" TEXT,
    "title" TEXT,
    "payloadEnc" TEXT,
    "signedAt" TIMESTAMP(3),
    "storageKey" TEXT,
    "fileName" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "rxTokensRevokedAt" TIMESTAMP(3),
    "rxState" TEXT,
    "rxStateAt" TIMESTAMP(3),
    "verifyStatus" TEXT,
    "verifyRef" TEXT,
    "reportVersion" INTEGER,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SharedRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordShareConsent" (
    "sub" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordShareConsent_pkey" PRIMARY KEY ("sub","scope")
);

-- CreateTable
CREATE TABLE "FollowUpReminder" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "recordId" TEXT,
    "clinicId" TEXT,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'PATIENT',
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUpReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerIntakeNonce" (
    "id" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerIntakeNonce_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerLead" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "orgName" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "contactRole" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "preferredTime" TEXT,
    "note" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "consentAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "assignee" TEXT,
    "notes" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerFunnelMark" (
    "kind" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerFunnelMark_pkey" PRIMARY KEY ("kind","orgRef","stage")
);

-- CreateTable
CREATE TABLE "OpsStaffContact" (
    "sub" TEXT NOT NULL,
    "name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "roles" TEXT[],
    "locale" TEXT NOT NULL DEFAULT 'en',
    "leadAlerts" BOOLEAN NOT NULL DEFAULT true,
    "channels" TEXT[] DEFAULT ARRAY['EMAIL', 'WHATSAPP', 'PUSH']::TEXT[],
    "leadsSeenAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "roleAssignments" JSONB,

    CONSTRAINT "OpsStaffContact_pkey" PRIMARY KEY ("sub")
);

-- CreateTable
CREATE TABLE "LeadAlertConfig" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "channels" TEXT[] DEFAULT ARRAY['EMAIL', 'WHATSAPP', 'PUSH']::TEXT[],
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadAlertConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadAlertDelivery" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "staffSub" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadAlertDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthAcquisitionSource" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sourceKind" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL DEFAULT '',
    "label" TEXT,
    "ownerOrgRef" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "linkStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "linkRevokedAt" TIMESTAMP(3),
    "registryCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product" TEXT NOT NULL DEFAULT 'CLINIC',

    CONSTRAINT "GrowthAcquisitionSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthTouchpoint" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "visitorKey" TEXT,
    "sub" TEXT,
    "sourceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "providerOrgRef" TEXT,
    "linkCode" TEXT,
    "utmSource" VARCHAR(64),
    "utmMedium" VARCHAR(64),
    "utmCampaign" VARCHAR(64),
    "utmContent" VARCHAR(64),
    "utmTerm" VARCHAR(64),
    "clickIdKind" TEXT,
    "clickIdHash" TEXT,
    "referrerHost" VARCHAR(255),
    "landingKind" TEXT NOT NULL,
    "localeAt" TEXT NOT NULL DEFAULT 'ar',
    "dwellMs" INTEGER,
    "ltTokenId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipHash" TEXT NOT NULL DEFAULT '',
    "uaClass" TEXT NOT NULL DEFAULT 'unknown',

    CONSTRAINT "GrowthTouchpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthAttributionDecision" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "bookingId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "policyVersionId" TEXT NOT NULL,
    "inputsHash" TEXT NOT NULL,
    "evidenceTouchIds" TEXT[],
    "firstTouchId" TEXT,
    "lastTouchId" TEXT,
    "lastNonDirectTouchId" TEXT,
    "winningTouchId" TEXT,
    "bookingSnapshot" JSONB,
    "supersedesId" TEXT,
    "actor" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthAttributionDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthEvent" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "name" TEXT NOT NULL,
    "visitorKey" TEXT,
    "bookingId" TEXT,
    "careType" TEXT,
    "props" JSONB NOT NULL DEFAULT '{}',
    "dedupeKey" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthMetricDaily" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "metric" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL DEFAULT '',
    "landingKind" TEXT NOT NULL DEFAULT '',
    "careType" TEXT NOT NULL DEFAULT '',
    "origin" TEXT NOT NULL DEFAULT '',
    "city" TEXT NOT NULL DEFAULT '',
    "district" TEXT NOT NULL DEFAULT '',
    "specialty" TEXT NOT NULL DEFAULT '',
    "providerRef" TEXT NOT NULL DEFAULT '',
    "doctorRef" TEXT NOT NULL DEFAULT '',
    "branchRef" TEXT NOT NULL DEFAULT '',
    "campaign" TEXT NOT NULL DEFAULT '',
    "channel" TEXT NOT NULL DEFAULT '',
    "platform" TEXT NOT NULL DEFAULT '',
    "product" TEXT NOT NULL DEFAULT '',
    "campaignId" TEXT NOT NULL DEFAULT '',
    "value" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthMetricDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthRevenueFact" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "kind" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "bookingId" TEXT,
    "status" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "origin" TEXT NOT NULL DEFAULT '',
    "basis" TEXT NOT NULL DEFAULT 'CLINIC_FACT',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthRevenueFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthSpendEntry" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "campaign" TEXT NOT NULL DEFAULT '',
    "channel" TEXT NOT NULL DEFAULT '',
    "sourceKind" TEXT NOT NULL DEFAULT '',
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "campaignId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "adapterRef" TEXT,

    CONSTRAINT "GrowthSpendEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthConfigVersion" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "scopeId" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "payload" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "ticket" TEXT,
    "reason" TEXT,
    "checksum" TEXT NOT NULL,
    "supersedesId" TEXT,
    "announcement" TEXT,

    CONSTRAINT "GrowthConfigVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthSlug" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthSlug_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthSlugHistory" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "replacedBy" TEXT,
    "supersededAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthSlugHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthLandingPage" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "pageType" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "paramsKey" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "indexable" BOOLEAN NOT NULL DEFAULT false,
    "guardResult" JSONB,
    "lastRenderedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthLandingPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthLandingEdit" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "pageKey" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "reason" TEXT,
    "quality" JSONB,
    "createdBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthLandingEdit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthFraudSignal" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "ruleId" TEXT NOT NULL,
    "subjectHash" TEXT NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "evidenceRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,

    CONSTRAINT "GrowthFraudSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthConfigReader" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "reader" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "scopeId" TEXT NOT NULL DEFAULT '',
    "versionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "firstLoadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "loadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthConfigReader_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthVisitorConsent" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "analytics" BOOLEAN NOT NULL,
    "marketing" BOOLEAN NOT NULL DEFAULT false,
    "textVersion" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'web',
    "evidence" TEXT,
    "ipHash" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthVisitorConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaign" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "key" TEXT NOT NULL,
    "utmCampaign" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "autoExpiresAt" TIMESTAMP(3),
    "budgetTotalMinor" INTEGER NOT NULL,
    "budgetDailyMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "channels" TEXT[],
    "eligibility" JSONB NOT NULL DEFAULT '{}',
    "utmConfig" JSONB NOT NULL DEFAULT '{}',
    "landingPageId" TEXT,
    "policyVersionId" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "approvedPayloadHash" TEXT,
    "pausedUntil" TIMESTAMP(3),
    "pauseReason" TEXT,
    "thresholdsFiredBp" INTEGER[],
    "statusReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "GrowthCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaignCreative" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "assetRef" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "checksum" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthCampaignCreative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaignApproval" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decision" TEXT,
    "reason" TEXT,
    "snapshot" JSONB NOT NULL,
    "snapshotHash" TEXT NOT NULL,

    CONSTRAINT "GrowthCampaignApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaignStatusHistory" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthCampaignStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaignBudgetDaily" (
    "campaignId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "plannedMinor" INTEGER NOT NULL DEFAULT 0,
    "approvedSpendMinor" INTEGER NOT NULL DEFAULT 0,
    "pendingSpendMinor" INTEGER NOT NULL DEFAULT 0,
    "utilisationBp" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthCampaignBudgetDaily_pkey" PRIMARY KEY ("campaignId","day")
);

-- CreateTable
CREATE TABLE "ReferralCode" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sub" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralRelationship" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "referrerSub" TEXT NOT NULL,
    "refereeSub" TEXT NOT NULL,
    "codeId" TEXT NOT NULL,
    "touchId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'INVITED',
    "rejectReason" TEXT,
    "firstBookingId" TEXT,
    "qualifiedBookingId" TEXT,
    "ruleVersionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "qualifiedAt" TIMESTAMP(3),
    "holdUntil" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "reviewState" TEXT NOT NULL DEFAULT 'NONE',
    "campaignId" TEXT,
    "claimedVia" TEXT NOT NULL DEFAULT 'LINK',

    CONSTRAINT "ReferralRelationship_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralQualificationCheck" (
    "id" TEXT NOT NULL,
    "relationshipId" TEXT NOT NULL,
    "checkKey" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralQualificationCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralIdentitySignal" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "valueHash" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralIdentitySignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardLot" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "amountMinor" INTEGER NOT NULL,
    "couponCodeHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "ruleVersionId" TEXT NOT NULL,
    "relationshipId" TEXT,
    "campaignId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ownerSub" TEXT,
    "householdId" TEXT,
    "funding" TEXT NOT NULL DEFAULT 'PLATFORM_MARKETING',
    "scope" JSONB NOT NULL DEFAULT '{}',
    "qualifyingBookingId" TEXT,
    "couponCodeSealed" TEXT,
    "couponRevealedAt" TIMESTAMP(3),
    "issuedBy" TEXT NOT NULL DEFAULT 'system',
    "reasonCode" TEXT,

    CONSTRAINT "RewardLot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardLedgerEntry" (
    "id" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "idempotencyKey" TEXT NOT NULL,
    "ruleVersionId" TEXT NOT NULL,
    "bookingId" TEXT,
    "payLinkId" TEXT,
    "relationshipId" TEXT,
    "reasonCode" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "refundId" TEXT,

    CONSTRAINT "RewardLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardIssuanceBudget" (
    "ruleVersionId" TEXT NOT NULL,
    "issuedMinor" INTEGER NOT NULL DEFAULT 0,
    "ceilingMinor" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RewardIssuanceBudget_pkey" PRIMARY KEY ("ruleVersionId")
);

-- CreateTable
CREATE TABLE "PatientLifecycle" (
    "sub" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "stage" TEXT NOT NULL,
    "stageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "registeredAt" TIMESTAMP(3) NOT NULL,
    "lastBookingAt" TIMESTAMP(3),
    "lastAttendedAt" TIMESTAMP(3),
    "bookingsCount" INTEGER NOT NULL DEFAULT 0,
    "platform" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT 'ar',
    "city" TEXT,
    "district" TEXT,
    "referralStatus" TEXT NOT NULL DEFAULT 'NONE',
    "hasDependants" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PatientLifecycle_pkey" PRIMARY KEY ("sub","market")
);

-- CreateTable
CREATE TABLE "LifecycleEnrollment" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "journeyKey" TEXT NOT NULL,
    "journeyVersion" INTEGER NOT NULL DEFAULT 1,
    "state" TEXT NOT NULL DEFAULT 'ACTIVE',
    "step" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,

    CONSTRAINT "LifecycleEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LifecycleMessageDecision" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "journeyKey" TEXT NOT NULL,
    "step" INTEGER NOT NULL,
    "messageClass" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "messageLogId" TEXT,

    CONSTRAINT "LifecycleMessageDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LifecycleSegmentSnapshot" (
    "day" DATE NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "segmentKey" TEXT NOT NULL,
    "countBucket" TEXT NOT NULL,

    CONSTRAINT "LifecycleSegmentSnapshot_pkey" PRIMARY KEY ("day","market","segmentKey")
);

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

-- CreateTable
CREATE TABLE "GrowthIntegrationRun" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "kind" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'mock',
    "windowFrom" DATE,
    "windowTo" DATE,
    "status" TEXT NOT NULL,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "GrowthIntegrationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthExternalMetricDaily" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "kind" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "dimensionKey" TEXT NOT NULL DEFAULT '',
    "metric" TEXT NOT NULL,
    "value" DECIMAL(20,4) NOT NULL,
    "currency" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthExternalMetricDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthIntegrationHealth" (
    "kind" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "lastOkAt" TIMESTAMP(3),
    "lastErrorAt" TIMESTAMP(3),
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "circuit" TEXT NOT NULL DEFAULT 'CLOSED',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthIntegrationHealth_pkey" PRIMARY KEY ("kind","market")
);

-- CreateTable
CREATE TABLE "GrowthJobRun" (
    "id" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "rows" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "GrowthJobRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardHousehold" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "ownerSub" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RewardHousehold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardHouseholdMember" (
    "householdId" TEXT NOT NULL,
    "memberSub" TEXT NOT NULL,
    "relation" TEXT NOT NULL DEFAULT 'DEPENDANT',
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "RewardHouseholdMember_pkey" PRIMARY KEY ("householdId","memberSub")
);

-- CreateTable
CREATE TABLE "RefundDestinationChoice" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "refundId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "choice" TEXT NOT NULL,
    "chosenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,

    CONSTRAINT "RefundDestinationChoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoodwillGrant" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sub" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "bookingId" TEXT,
    "ticketRef" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "lotId" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoodwillGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardCheckoutLine" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sub" TEXT NOT NULL,
    "bookingId" TEXT,
    "payLinkId" TEXT,
    "priceMinor" INTEGER NOT NULL,
    "lines" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RewardCheckoutLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardReconcileRun" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "results" JSONB NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "caseRef" TEXT,

    CONSTRAINT "RewardReconcileRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralShare" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "codeId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardApprovalRequest" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sub" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "bookingId" TEXT,
    "ticketRef" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decisionNote" TEXT,
    "lotId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "RewardApprovalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardRecoverableLoss" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sub" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "bookingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RewardRecoverableLoss_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthExperiment" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "hypothesis" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "variants" JSONB NOT NULL,
    "allocationBp" INTEGER NOT NULL DEFAULT 10000,
    "eligibility" JSONB NOT NULL DEFAULT '{}',
    "primaryMetric" TEXT NOT NULL,
    "guardrails" JSONB NOT NULL DEFAULT '[]',
    "mode" TEXT NOT NULL DEFAULT 'FIXED',
    "alphaBp" INTEGER NOT NULL DEFAULT 500,
    "minSample" INTEGER NOT NULL DEFAULT 1000,
    "plannedDays" INTEGER NOT NULL DEFAULT 14,
    "salt" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3),
    "stoppedAt" TIMESTAMP(3),
    "stopReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "flagKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthExperiment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthExperimentExposure" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "variant" TEXT NOT NULL,
    "unitKind" TEXT NOT NULL,
    "unitHash" TEXT NOT NULL,
    "subRef" TEXT,
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthExperimentExposure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthExperimentDaily" (
    "experimentId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "variant" TEXT NOT NULL,
    "exposures" INTEGER NOT NULL DEFAULT 0,
    "conversions" INTEGER NOT NULL DEFAULT 0,
    "guardrailCounts" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthExperimentDaily_pkey" PRIMARY KEY ("experimentId","day","variant")
);

-- CreateTable
CREATE TABLE "GrowthExperimentResult" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dayNumber" INTEGER NOT NULL DEFAULT 0,
    "verdict" TEXT NOT NULL,
    "srmP" DOUBLE PRECISION,
    "payload" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "GrowthExperimentResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthExperimentEvent" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "diff" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "GrowthExperimentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthAttributionModelResult" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "model" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL DEFAULT '',
    "campaignId" TEXT NOT NULL DEFAULT '',
    "conversionsFrac" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "revenueMinor" BIGINT NOT NULL DEFAULT 0,
    "paths" INTEGER NOT NULL DEFAULT 0,
    "windowDays" INTEGER NOT NULL DEFAULT 30,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthAttributionModelResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthPathSnapshot" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "pathHash" TEXT NOT NULL,
    "pathKinds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "length" INTEGER NOT NULL,
    "conversions" INTEGER NOT NULL,
    "k" INTEGER NOT NULL DEFAULT 10,
    "windowDays" INTEGER NOT NULL DEFAULT 30,

    CONSTRAINT "GrowthPathSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCohortMonthly" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "cohortMonth" DATE NOT NULL,
    "cohortBasis" TEXT NOT NULL DEFAULT 'FIRST_COMPLETED',
    "sourceKind" TEXT NOT NULL DEFAULT '',
    "campaignId" TEXT NOT NULL DEFAULT '',
    "platform" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT '',
    "monthIndex" INTEGER NOT NULL,
    "patients" INTEGER NOT NULL DEFAULT 0,
    "retainedPatients" INTEGER NOT NULL DEFAULT 0,
    "completedBookings" INTEGER NOT NULL DEFAULT 0,
    "revenueMinor" BIGINT NOT NULL DEFAULT 0,
    "rewardCostMinor" BIGINT NOT NULL DEFAULT 0,
    "k" INTEGER NOT NULL DEFAULT 10,
    "suppressed" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthCohortMonthly_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthLtvEstimate" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "cohortKey" TEXT NOT NULL,
    "horizonMonths" INTEGER NOT NULL,
    "estimateMinor" BIGINT NOT NULL,
    "lowMinor" BIGINT NOT NULL,
    "highMinor" BIGINT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "n" INTEGER NOT NULL,
    "label" TEXT NOT NULL DEFAULT 'ESTIMATE',

    CONSTRAINT "GrowthLtvEstimate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FraudCase" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "subjectHash" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "band" TEXT NOT NULL DEFAULT 'LOW',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "mode" TEXT NOT NULL DEFAULT 'SHADOW',
    "slaDueAt" TIMESTAMP(3),
    "assignedTo" TEXT,
    "decision" TEXT,
    "decisionNote" TEXT,
    "decidedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "suspensionEndedAt" TIMESTAMP(3),
    "slaBreachedAt" TIMESTAMP(3),

    CONSTRAINT "FraudCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FraudCaseSignal" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "weight" INTEGER NOT NULL,
    "evidenceRef" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FraudCaseSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FraudDecisionLog" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FraudDecisionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FraudCalibration" (
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "ruleId" TEXT NOT NULL,
    "flagged" INTEGER NOT NULL DEFAULT 0,
    "confirmed" INTEGER NOT NULL DEFAULT 0,
    "dismissed" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FraudCalibration_pkey" PRIMARY KEY ("market","day","ruleId")
);

-- CreateTable
CREATE TABLE "SeoQualityReport" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "pageKey" TEXT NOT NULL,
    "templateKind" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "failedChecks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contentHash" TEXT NOT NULL,

    CONSTRAINT "SeoQualityReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoInternalLink" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "fromKey" TEXT NOT NULL,
    "toKey" TEXT NOT NULL,
    "anchorKind" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "rank" INTEGER NOT NULL DEFAULT 0,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeoInternalLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoVitalSnapshot" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "templateKind" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "p75" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "sampleSize" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SeoVitalSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoIndexationSnapshot" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "templateKind" TEXT NOT NULL,
    "submitted" INTEGER NOT NULL DEFAULT 0,
    "indexed" INTEGER NOT NULL DEFAULT 0,
    "excluded" INTEGER NOT NULL DEFAULT 0,
    "reasonBuckets" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "SeoIndexationSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProductDecision" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "product" TEXT NOT NULL,
    "factKind" TEXT NOT NULL,
    "factId" TEXT NOT NULL,
    "factStatusRef" TEXT,
    "origin" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "policyVersionId" TEXT NOT NULL,
    "inputsHash" TEXT NOT NULL,
    "evidenceTouchIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "parentDecisionId" TEXT,
    "supersedesId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthProductDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsoredPromotionProjection" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "promotionId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL DEFAULT '',
    "nameEn" TEXT NOT NULL DEFAULT '',
    "patientCopyAr" TEXT NOT NULL DEFAULT '',
    "patientCopyEn" TEXT NOT NULL DEFAULT '',
    "scope" JSONB NOT NULL DEFAULT '{}',
    "discount" JSONB NOT NULL DEFAULT '{}',
    "eligibility" JSONB NOT NULL DEFAULT '{}',
    "budgetCapMinor" BIGINT NOT NULL DEFAULT 0,
    "fundingMode" TEXT NOT NULL DEFAULT 'WALLET_ONLY',
    "referencePriceMinor" INTEGER NOT NULL DEFAULT 0,
    "contentHash" TEXT NOT NULL DEFAULT '',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "lastEventAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SponsoredPromotionProjection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingSponsoredDiscount" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "bookingIntentId" TEXT NOT NULL,
    "promotionId" TEXT NOT NULL,
    "promotionVersion" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "reservationRef" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'RESERVED',
    "debitRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingSponsoredDiscount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsoredPromotionReview" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "promotionId" TEXT NOT NULL,
    "promotionVersion" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "guardResult" JSONB NOT NULL DEFAULT '{}',
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decision" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "SponsoredPromotionReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LifecycleJourneyDefinition" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "key" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "name" TEXT NOT NULL DEFAULT '',
    "graph" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "publishedAt" TIMESTAMP(3),
    "retiredAt" TIMESTAMP(3),
    "killedAt" TIMESTAMP(3),
    "killedBy" TEXT,
    "killReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LifecycleJourneyDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LifecycleJourneyRunLog" (
    "id" TEXT NOT NULL,
    "definitionId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "day" DATE NOT NULL,
    "enrolled" INTEGER NOT NULL DEFAULT 0,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "ended" INTEGER NOT NULL DEFAULT 0,
    "byReason" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LifecycleJourneyRunLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthRecommendation" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "kind" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "rationale" TEXT NOT NULL,
    "rationaleAr" TEXT NOT NULL DEFAULT '',
    "evidenceRefs" JSONB NOT NULL DEFAULT '[]',
    "confidence" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "convertedRef" TEXT,
    "modelMode" TEXT NOT NULL DEFAULT 'rules',
    "aiSummary" JSONB,
    "feedback" TEXT,
    "feedbackBy" TEXT,
    "feedbackAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthRecommendation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketOnboardingPlan" (
    "id" TEXT NOT NULL,
    "cc" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "steps" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "readyAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "MarketOnboardingPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketGeography" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "parentKey" TEXT NOT NULL DEFAULT '',
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "slugAr" TEXT NOT NULL,
    "slugEn" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketGeography_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrossProductContinuity" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "fromProduct" TEXT NOT NULL DEFAULT 'CLINIC',
    "toProduct" TEXT NOT NULL,
    "entryPoint" TEXT NOT NULL,
    "fromFactRef" TEXT NOT NULL,
    "toFactRef" TEXT NOT NULL,
    "decisionId" TEXT NOT NULL,
    "parentDecisionId" TEXT,
    "parentOrigin" TEXT,
    "toOrigin" TEXT NOT NULL,
    "lagHours" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrossProductContinuity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrossProductEntryPoint" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "factRef" TEXT NOT NULL,
    "parentBookingId" TEXT,
    "parentHinted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),

    CONSTRAINT "CrossProductEntryPoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthContinuityHint" (
    "id" TEXT NOT NULL,
    "factKind" TEXT NOT NULL,
    "factId" TEXT NOT NULL,
    "entryId" TEXT,
    "recordId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthContinuityHint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateAccount" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "displayName" TEXT NOT NULL,
    "legalNameRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'LEAD',
    "contractRef" TEXT,
    "fundingMode" TEXT NOT NULL DEFAULT 'SPONSOR_CREDIT',
    "billingContactRef" TEXT,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "sponsorCeilingMinor" INTEGER,
    "perMemberCapMinor" INTEGER,
    "perVisitMaxMinor" INTEGER,
    "coverBp" INTEGER,
    "emailDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "termsEditedBy" TEXT,
    "termsEditedAt" TIMESTAMP(3),
    "activatedBy" TEXT,
    "activatedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CorporateAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateCode" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'OPEN',
    "maxRedemptions" INTEGER NOT NULL,
    "redeemedCount" INTEGER NOT NULL DEFAULT 0,
    "perMemberCapMinor" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorporateCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateMember" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "subHash" TEXT NOT NULL,
    "codeId" TEXT,
    "verifiedBy" TEXT NOT NULL,
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "perMemberCapMinor" INTEGER,

    CONSTRAINT "CorporateMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateBenefitEntry" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "bookingId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorporateBenefitEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateHrBatch" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "rowCount" INTEGER NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "windowEndsAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorporateHrBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateHrEntry" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "matchedAt" TIMESTAMP(3),

    CONSTRAINT "CorporateHrEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateLead" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "source" TEXT NOT NULL,
    "referrerOrgRef" TEXT,
    "referralRef" TEXT,
    "companyName" TEXT NOT NULL,
    "sizeBucket" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "contactRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "ownerSub" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "accountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CorporateLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateLeadHistory" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorporateLeadHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateInvoiceNote" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "sponsorSpendMinor" INTEGER NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorporateInvoiceNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyAccount" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "tier" TEXT NOT NULL DEFAULT 'NONE',
    "tierSince" TIMESTAMP(3),
    "pointsBalanceCache" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoyaltyAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyAccrualEntry" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "bookingId" TEXT,
    "lotId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "shortfallPoints" INTEGER NOT NULL DEFAULT 0,
    "reasonCode" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyAccrualEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyReverseMarker" (
    "accountId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "shortfallPoints" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyReverseMarker_pkey" PRIMARY KEY ("accountId","bookingId")
);

-- CreateTable
CREATE TABLE "GrowthTouchQuarantine" (
    "touchId" TEXT NOT NULL,
    "quarantinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,

    CONSTRAINT "GrowthTouchQuarantine_pkey" PRIMARY KEY ("touchId")
);

-- CreateTable
CREATE TABLE "PartnershipProgram" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "key" TEXT NOT NULL,
    "partnerRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "rules" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "fundingMode" TEXT NOT NULL DEFAULT 'PLATFORM_MARKETING',
    "budgetMinor" INTEGER NOT NULL DEFAULT 0,
    "perRedemptionMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "campaignId" TEXT,
    "legalTextRef" TEXT,
    "createdBy" TEXT NOT NULL,
    "activatedBy" TEXT,
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnershipProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnershipCode" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "maxRedemptions" INTEGER NOT NULL,
    "redeemedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnershipCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnershipCodeRedemption" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "codeId" TEXT NOT NULL,
    "subHash" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnershipCodeRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "mode" TEXT NOT NULL,
    "intent" TEXT NOT NULL DEFAULT 'JOIN',
    "providerType" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "tradeName" TEXT,
    "contactNameEnc" TEXT NOT NULL,
    "contactRole" TEXT,
    "phoneEnc" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "emailEnc" TEXT,
    "emailHash" TEXT,
    "country" TEXT NOT NULL DEFAULT 'EG',
    "governorate" TEXT,
    "city" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "branches" INTEGER,
    "staffCount" INTEGER,
    "specialties" TEXT[],
    "services" TEXT,
    "currentSoftware" TEXT,
    "licencesEnc" TEXT,
    "modules" TEXT[],
    "goLive" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "contactChannel" TEXT,
    "contactTime" TEXT,
    "noteEnc" TEXT,
    "extra" JSONB NOT NULL DEFAULT '{}',
    "commercial" JSONB,
    "consentTextVersion" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "sourceEnv" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "ipHash" TEXT,
    "ownerSub" TEXT,
    "ownerName" TEXT,
    "lostReason" TEXT,
    "tags" TEXT[],
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "duplicateOfId" TEXT,
    "lastTouchedAt" TIMESTAMP(3),
    "assignedVia" TEXT,
    "routingFlag" TEXT,
    "remindedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadEvent" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "actorName" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadOnboardingRequest" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "kind" TEXT,
    "legalName" TEXT NOT NULL,
    "providerType" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "modules" TEXT[],
    "market" TEXT NOT NULL,
    "contactRef" TEXT NOT NULL,
    "assigneeSub" TEXT,
    "assigneeName" TEXT,
    "note" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "submittedBy" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "enrolmentId" TEXT,
    "enrolmentIssuedAt" TIMESTAMP(3),
    "enrolmentIssuedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadOnboardingRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadEnrolmentReveal" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "enrolmentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "codeEnc" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "linkChannel" TEXT,
    "linkSentAt" TIMESTAMP(3),
    "otpHash" TEXT,
    "otpExpiresAt" TIMESTAMP(3),
    "otpSentAt" TIMESTAMP(3),
    "otpSends" INTEGER NOT NULL DEFAULT 0,
    "otpFails" INTEGER NOT NULL DEFAULT 0,
    "failsTotal" INTEGER NOT NULL DEFAULT 0,
    "revealedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadEnrolmentReveal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadRoutingState" (
    "key" TEXT NOT NULL,
    "lastSub" TEXT,
    "assignedCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadRoutingState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "LeadSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "WalletCaregiver" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "caregiverSub" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'READ',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletCaregiver_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletShare" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "recordIds" JSONB NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "accessCount" INTEGER NOT NULL DEFAULT 0,
    "lastAccessAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSuccessAccount" (
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "ownerSub" TEXT,
    "ownerAssignedBy" TEXT,
    "ownerAssignedAt" TIMESTAMP(3),
    "renewalDueAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSuccessAccount_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "SeoSettingVersion" (
    "id" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "SeoSettingVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabPatientMerge" (
    "id" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "labOrgRef" TEXT NOT NULL,
    "survivorPatientId" TEXT NOT NULL,
    "mergedPatientId" TEXT NOT NULL,
    "mergeId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabPatientMerge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabResultHold" (
    "id" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "reportVersion" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "namedRefSha256" TEXT NOT NULL,
    "mergeId" TEXT,
    "reasonCode" TEXT NOT NULL DEFAULT 'ACCOUNT_MISMATCH',
    "status" TEXT NOT NULL DEFAULT 'HELD',
    "payloadEnc" TEXT,
    "labNotice" TEXT NOT NULL DEFAULT 'PENDING',
    "labNoticeError" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabResultHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerticalBooking" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "product" TEXT NOT NULL,
    "registrationId" TEXT,
    "orgRef" TEXT NOT NULL,
    "providerName" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "serviceName" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "holdRef" TEXT NOT NULL,
    "holdId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "bookingRef" TEXT,
    "depositRequiredMinor" INTEGER,
    "currency" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VerticalBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalProcedure" (
    "id" TEXT NOT NULL,
    "procedureId" TEXT NOT NULL,
    "specialty" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL DEFAULT '',
    "descriptionAr" TEXT NOT NULL DEFAULT '',
    "complexity" TEXT NOT NULL DEFAULT 'MODERATE',
    "publicationStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "marketsEnabled" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "categoryApprovedByMarket" JSONB NOT NULL DEFAULT '{}',
    "facilityRequirements" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "privilegeRequirements" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "clinicalReviewBy" TEXT,
    "clinicalReviewedAt" TIMESTAMP(3),
    "draftedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalProcedure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalCase" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "orgRef" TEXT,
    "patientSub" TEXT,
    "patientDisplayRef" TEXT,
    "procedureId" TEXT,
    "operatingModel" TEXT NOT NULL DEFAULT 'MEDICAL_ONLY',
    "journeyStatus" TEXT NOT NULL DEFAULT 'INQUIRY_CREATED',
    "domainStates" JSONB NOT NULL DEFAULT '{}',
    "coordinatorRef" TEXT,
    "facilityRef" TEXT,
    "clinicianRef" TEXT,
    "clinicalConsentRecorded" BOOLEAN NOT NULL DEFAULT false,
    "medicalReadiness" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "preferredLanguage" TEXT NOT NULL DEFAULT 'ar',
    "clinicOperationExternalRef" TEXT,
    "secondOpinionOfCaseId" TEXT,
    "interpreterLanguage" TEXT,
    "interpreterStatus" TEXT NOT NULL DEFAULT 'NONE',
    "dischargeCarePlanJson" JSONB NOT NULL DEFAULT '{}',
    "intakeJson" JSONB NOT NULL DEFAULT '{}',
    "clinicalEvidenceJson" JSONB NOT NULL DEFAULT '{}',
    "clinicalConsentJson" JSONB NOT NULL DEFAULT '{}',
    "legacyUnverifiedJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalPackageTemplate" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "operatingModel" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "procedureId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "componentsJson" JSONB NOT NULL DEFAULT '[]',
    "immutable" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT,
    "publishedBy" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalPackageTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalQuotation" (
    "id" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "templateVersion" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "patientPayableMinor" INTEGER NOT NULL DEFAULT 0,
    "depositRequiredMinor" INTEGER NOT NULL DEFAULT 0,
    "linesJson" JSONB NOT NULL DEFAULT '[]',
    "frozen" BOOLEAN NOT NULL DEFAULT false,
    "medicalApprovalBy" TEXT,
    "validUntil" TIMESTAMP(3),
    "issuedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "quoteHash" TEXT,
    "issuedBySub" TEXT,
    "acceptedBySub" TEXT,
    "acceptedAs" TEXT,
    "acceptedHash" TEXT,
    "expiredAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "supersedesQuotationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalQuotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalTravelReservation" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "mode" TEXT NOT NULL DEFAULT 'MANUAL',
    "payloadJson" JSONB NOT NULL DEFAULT '{}',
    "confirmationRef" TEXT,
    "resourceKey" TEXT,
    "holdExpiresAt" TIMESTAMP(3),
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalTravelReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalActorScope" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurgicalActorScope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalCaseRepresentative" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "validUntil" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "verifiedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurgicalCaseRepresentative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalFacilityHold" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "facilityRef" TEXT NOT NULL,
    "resourceKey" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'HOLD',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalFacilityHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalPaymentReceipt" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurgicalPaymentReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalEvidenceVersion" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contentHash" TEXT NOT NULL,
    "dataJson" JSONB NOT NULL,

    CONSTRAINT "SurgicalEvidenceVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalEvidenceEvent" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "identityVerified" BOOLEAN,
    "reason" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurgicalEvidenceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalFacilityResource" (
    "id" TEXT NOT NULL,
    "facilityRef" TEXT NOT NULL,
    "resourceKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "registeredBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalFacilityResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalPaymentState" (
    "paymentId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "refundedMinor" INTEGER NOT NULL DEFAULT 0,
    "amountMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalPaymentState_pkey" PRIMARY KEY ("paymentId")
);

-- CreateTable
CREATE TABLE "SurgicalPaymentEntry" (
    "id" TEXT NOT NULL,
    "entryKey" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "allocationJson" JSONB NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurgicalPaymentEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResolutionCase" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "lane" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "summaryEnc" TEXT NOT NULL,
    "subjectKind" TEXT,
    "subjectRef" TEXT,
    "ownerRole" TEXT NOT NULL,
    "ownerSub" TEXT,
    "ackDueAt" TIMESTAMP(3) NOT NULL,
    "resolveDueAt" TIMESTAMP(3) NOT NULL,
    "acknowledgedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "outcomeEnc" TEXT,
    "proposedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "sourceKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResolutionCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResolutionCaseEvent" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actorKind" TEXT NOT NULL,
    "actorSub" TEXT,
    "noteEnc" TEXT,
    "patientVisible" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResolutionCaseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResolutionEvidence" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "sha256" TEXT,
    "addedBy" TEXT NOT NULL,
    "addedKind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResolutionEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientCareLoop" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "kind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "escalateAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "caseId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedReason" TEXT,

    CONSTRAINT "PatientCareLoop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicationReminder" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "nameEnc" TEXT NOT NULL,
    "times" TEXT[],
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MedicationReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAgency" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "country" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "licenceAuthority" TEXT NOT NULL,
    "licenceNumber" TEXT NOT NULL,
    "licenceScope" TEXT NOT NULL DEFAULT '',
    "licenceValidTo" TIMESTAMP(3),
    "insuranceEvidenceRef" TEXT,
    "agreementRef" TEXT,
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceMarkets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "destinations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "services" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportContact" TEXT NOT NULL DEFAULT '',
    "operatingMode" TEXT NOT NULL DEFAULT 'STANDALONE',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "statusReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "entitlementRevokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelAgency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAgencyMember" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "addedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelAgencyMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAgreement" (
    "id" TEXT NOT NULL,
    "agreementRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "agencyId" TEXT NOT NULL,
    "counterpartyKind" TEXT NOT NULL,
    "counterpartyId" TEXT NOT NULL,
    "coversPractitionerServices" BOOLEAN NOT NULL DEFAULT false,
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "procedureIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priceTermsJson" JSONB NOT NULL DEFAULT '{}',
    "settlementSchedule" TEXT NOT NULL DEFAULT '',
    "cancellationPolicy" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "proposedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "endedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalDirectOffer" (
    "id" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "procedureId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "priceFromMinor" INTEGER,
    "priceToMinor" INTEGER,
    "includes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excludes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priceValidTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalDirectOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalBookingRequest" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "procedureId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "decidedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalBookingRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelPackage" (
    "id" TEXT NOT NULL,
    "packageRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "agencyId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "procedureId" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "optionsJson" JSONB NOT NULL DEFAULT '[]',
    "componentsJson" JSONB NOT NULL DEFAULT '[]',
    "discountMinor" INTEGER NOT NULL DEFAULT 0,
    "priceMinor" INTEGER NOT NULL DEFAULT 0,
    "priceValidTo" TIMESTAMP(3),
    "cancellationTerms" TEXT NOT NULL DEFAULT '',
    "refundTerms" TEXT NOT NULL DEFAULT '',
    "accommodationCategory" TEXT NOT NULL DEFAULT '',
    "transportCategory" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "submittedBy" TEXT,
    "publishedBy" TEXT,
    "publishedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelPackage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelInquiry" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "patientSub" TEXT,
    "leadId" TEXT,
    "packageId" TEXT,
    "procedureId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sourceCountry" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT 'en',
    "groupRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "practitionerId" TEXT,
    "facilityId" TEXT,
    "surgicalCaseId" TEXT,
    "coordinatorSub" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelInquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelQuotation" (
    "id" TEXT NOT NULL,
    "inquiryId" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "currency" TEXT NOT NULL,
    "linesJson" JSONB NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "cancellationTerms" TEXT NOT NULL DEFAULT '',
    "refundTerms" TEXT NOT NULL DEFAULT '',
    "amendmentReason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "quoteHash" TEXT NOT NULL,
    "issuedBy" TEXT NOT NULL,
    "acceptedBy" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelQuotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelLead" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "contactKey" TEXT,
    "source" TEXT NOT NULL DEFAULT 'DIRECT',
    "referralSource" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "language" TEXT NOT NULL DEFAULT 'en',
    "preferredChannel" TEXT NOT NULL DEFAULT 'PHONE',
    "coordinatorSub" TEXT,
    "lostReason" TEXT,
    "qualification" TEXT NOT NULL DEFAULT 'UNQUALIFIED',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelLeadActivity" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "dueAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "actorSub" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelLeadActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelSupplier" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL DEFAULT '',
    "contact" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelSupplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelSupplierContract" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "serviceScope" TEXT NOT NULL,
    "ratesJson" JSONB NOT NULL DEFAULT '[]',
    "availabilityRules" TEXT NOT NULL DEFAULT '',
    "paymentTerms" TEXT NOT NULL DEFAULT '',
    "cancellationTerms" TEXT NOT NULL DEFAULT '',
    "slaTerms" TEXT NOT NULL DEFAULT '',
    "liabilityTerms" TEXT NOT NULL DEFAULT '',
    "documentRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelSupplierContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelTrip" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "inquiryId" TEXT,
    "leadId" TEXT,
    "surgicalCaseId" TEXT,
    "patientSub" TEXT,
    "travellerName" TEXT NOT NULL,
    "companions" INTEGER NOT NULL DEFAULT 0,
    "language" TEXT NOT NULL DEFAULT 'en',
    "coordinatorSub" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PLANNING',
    "handoverNote" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelTrip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelItineraryItem" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "responsibleKind" TEXT NOT NULL,
    "responsibleRef" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "location" TEXT NOT NULL DEFAULT '',
    "dependsOn" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "instructions" TEXT NOT NULL DEFAULT '',
    "confirmationRef" TEXT,
    "atRisk" BOOLEAN NOT NULL DEFAULT false,
    "historyJson" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelItineraryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAccommodation" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "roomCategory" TEXT NOT NULL,
    "checkIn" TIMESTAMP(3) NOT NULL,
    "checkOut" TIMESTAMP(3) NOT NULL,
    "companionRooms" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "bookingRef" TEXT,
    "rateMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "invoiceRef" TEXT,
    "invoiceMinor" INTEGER,
    "invoiceDueAt" TIMESTAMP(3),
    "invoicePaidAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelAccommodation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelVehicle" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "plate" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "documentsValidTo" TIMESTAMP(3),
    "maintenanceDueAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelVehicle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelDriver" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "sub" TEXT,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "licenceValidTo" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelDriver_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelDispatch" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "pickup" TEXT NOT NULL,
    "dropoff" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "passengers" INTEGER NOT NULL DEFAULT 1,
    "vehicleId" TEXT,
    "driverId" TEXT,
    "supplierId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "flightRef" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "expenseMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "incident" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaCase" (
    "caseId" TEXT NOT NULL,
    "externalRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "agencyRef" TEXT,
    "openedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaCase_pkey" PRIMARY KEY ("caseId")
);

-- CreateTable
CREATE TABLE "RaAttribution" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "originatingOrgRef" TEXT,
    "channel" TEXT,
    "campaignRef" TEXT,
    "authoritativeAt" TIMESTAMP(3) NOT NULL,
    "evidenceSource" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "agreementKey" TEXT,
    "policyId" TEXT,
    "windowDays" INTEGER,
    "windowEndsAt" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "recordedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaAttributionCorrection" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "fromVersion" INTEGER NOT NULL,
    "proposedSource" TEXT NOT NULL,
    "proposedOrgRef" TEXT,
    "reason" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaAttributionCorrection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaAttributionPolicy" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "partnerRef" TEXT,
    "serviceCategory" TEXT,
    "caseType" TEXT,
    "source" TEXT,
    "agreementKey" TEXT,
    "windowDays" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "legalApprovalRef" TEXT,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaAttributionPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaAgreement" (
    "id" TEXT NOT NULL,
    "agreementKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "providerPartyRef" TEXT NOT NULL,
    "payerPartyRef" TEXT NOT NULL,
    "partnerKind" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "feeType" TEXT NOT NULL,
    "coveredSources" TEXT[],
    "coveredProcedures" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "basisComponents" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "terms" JSONB NOT NULL,
    "signedDocumentRef" TEXT NOT NULL,
    "signedDocumentHash" TEXT NOT NULL,
    "legalApprovalRef" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaContractSnapshot" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "quotationRevision" INTEGER NOT NULL,
    "agreementKey" TEXT NOT NULL,
    "agreementVersion" INTEGER NOT NULL,
    "attributionVersion" INTEGER NOT NULL,
    "terms" JSONB NOT NULL,
    "hash" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaContractSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaEvidence" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceOrgRef" TEXT,
    "originRef" TEXT NOT NULL,
    "claim" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "supersedesId" TEXT,
    "revoked" BOOLEAN NOT NULL DEFAULT false,
    "actorSub" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaExistingPatientClaim" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "claimantOrgRef" TEXT NOT NULL,
    "relationshipSince" TIMESTAMP(3) NOT NULL,
    "evidenceKind" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaExistingPatientClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaFee" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "agreementKey" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "payerPartyRef" TEXT NOT NULL,
    "providerPartyRef" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "basisMinor" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "collectedMinor" INTEGER NOT NULL DEFAULT 0,
    "invoiceRef" TEXT,
    "dueAt" TIMESTAMP(3),
    "preparedBy" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "explanation" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RaFee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaFeeEvent" (
    "id" TEXT NOT NULL,
    "feeId" TEXT NOT NULL,
    "entryKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL DEFAULT 0,
    "actorSub" TEXT NOT NULL,
    "reason" TEXT,
    "evidenceRef" TEXT,
    "ledgerKey" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaFeeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaStatement" (
    "id" TEXT NOT NULL,
    "partnerRef" TEXT NOT NULL,
    "partnerKind" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "fileHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "openingMinor" INTEGER NOT NULL,
    "closingMinor" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "rejectedLines" INTEGER NOT NULL DEFAULT 0,
    "reconciliation" JSONB,
    "submittedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaStatementLine" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "caseId" TEXT NOT NULL,
    "serviceCompleted" BOOLEAN NOT NULL,
    "completedOn" TIMESTAMP(3),
    "invoiceRef" TEXT,
    "invoiceAmountMinor" INTEGER,
    "feeMinor" INTEGER NOT NULL DEFAULT 0,
    "refundMinor" INTEGER NOT NULL DEFAULT 0,
    "paidMinor" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "RaStatementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaAlert" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "caseId" TEXT,
    "partnerRef" TEXT,
    "fingerprint" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "currency" TEXT,
    "exposureMinor" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'SUSPECTED',
    "investigationId" TEXT,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "RaAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaInvestigation" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "caseId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'DETECTED',
    "assigneeSub" TEXT,
    "proposedOutcome" TEXT,
    "proposedCategory" TEXT,
    "recoveryMinor" INTEGER,
    "recoveryCostMinor" INTEGER,
    "proposedBy" TEXT,
    "approvedBy" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "RaInvestigation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaTimeline" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "evidenceRef" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaTimeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaDispute" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "feeId" TEXT,
    "raisedByOrgRef" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerSub" TEXT,
    "reviewDueAt" TIMESTAMP(3) NOT NULL,
    "raisedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaRemedy" (
    "id" TEXT NOT NULL,
    "agreementKey" TEXT NOT NULL,
    "partnerRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "investigationId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PROPOSED',
    "proposedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaRemedy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaCaseCost" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaCaseCost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaAction" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "issueKey" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "recommendation" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DETECTED',
    "assigneeSub" TEXT,
    "approvedBy" TEXT,
    "measuredOutcome" TEXT,
    "verifiedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RaAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelShift" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelSupplierBlock" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelSupplierBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelDocumentShare" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "inquiryId" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelDocumentShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelPortal" (
    "agencyId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "headlineEn" TEXT NOT NULL DEFAULT '',
    "headlineAr" TEXT NOT NULL DEFAULT '',
    "aboutEn" TEXT NOT NULL DEFAULT '',
    "aboutAr" TEXT NOT NULL DEFAULT '',
    "accent" TEXT NOT NULL DEFAULT '#3730A3',
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelPortal_pkey" PRIMARY KEY ("agencyId")
);

-- CreateTable
CREATE TABLE "TravelApiKey" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAgreementParty" (
    "id" TEXT NOT NULL,
    "agreementId" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "partyKind" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "TravelAgreementParty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaDirectPayment" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "partyRef" TEXT NOT NULL,
    "partyKind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'REPORTED',
    "patientAnswer" TEXT,
    "reportedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaDirectPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelCoordination" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "providerOrgRef" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "preferredAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'AWAITING_PATIENT',
    "scheduledAt" TIMESTAMP(3),
    "consentedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelCoordination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordShareGrant" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "recipientKind" TEXT NOT NULL,
    "recipientRef" TEXT NOT NULL,
    "recordIds" TEXT[],
    "purpose" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "RecordShareGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordAccessEvent" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "grantId" TEXT,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "code" TEXT,
    "recordId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecordAccessEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HandoffEventLog" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "version" INTEGER,
    "at" TIMESTAMP(3) NOT NULL,
    "failed" BOOLEAN NOT NULL DEFAULT false,
    "partnerUnavailable" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL,
    "recordedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HandoffEventLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContinuityException" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ownerRole" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "version" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "dueAt" TIMESTAMP(3) NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolution" TEXT,
    "replays" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ContinuityException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecallItem" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "kind" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "providerApproved" BOOLEAN NOT NULL DEFAULT false,
    "approvalRef" TEXT,
    "stepState" TEXT NOT NULL DEFAULT 'OPEN',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecallItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecallOptOut" (
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecallOptOut_pkey" PRIMARY KEY ("sub","kind")
);

-- CreateTable
CREATE TABLE "AvailabilityPolicyVersion" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" TIMESTAMP(3),
    "note" TEXT NOT NULL,
    "rollbackOf" TEXT,
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AvailabilityPolicyVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LaunchInterest" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "district" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'LAUNCH',
    "contactKind" TEXT NOT NULL,
    "contactEnc" TEXT NOT NULL,
    "contactHash" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "consentedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consentText" TEXT NOT NULL,
    "withdrawToken" TEXT NOT NULL,
    "withdrawnAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),
    "marketingConsentedAt" TIMESTAMP(3),
    "marketingConsentText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "region" TEXT,
    "prefService" TEXT,
    "preferredChannel" TEXT,
    "altContactKind" TEXT,
    "altContactEnc" TEXT,
    "prefsAt" TIMESTAMP(3),

    CONSTRAINT "LaunchInterest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowExecution" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "wakeAt" TIMESTAMP(3),
    "triggerKey" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowAuditEvent" (
    "id" TEXT NOT NULL,
    "execId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "body" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowTemplateRecord" (
    "key" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowTemplateRecord_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "WorkflowOpsTask" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowOpsTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProviderProspect" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "vertical" TEXT NOT NULL DEFAULT 'CLINIC',
    "displayName" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'PROSPECT',
    "source" TEXT NOT NULL DEFAULT 'OUTBOUND',
    "sourceDetail" TEXT,
    "contactPrefChannel" TEXT,
    "contactOutcome" TEXT,
    "ownerSub" TEXT,
    "demoAt" TIMESTAMP(3),
    "proposalRef" TEXT,
    "offerRef" TEXT,
    "migrationAssessmentStatus" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "linkedOrgRef" TEXT,
    "registrationState" TEXT NOT NULL DEFAULT 'UNREGISTERED',
    "lostReason" TEXT,
    "duplicateOfId" TEXT,
    "duplicateInvestigationStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "followUpAt" TIMESTAMP(3),
    "notes" TEXT NOT NULL DEFAULT '',
    "importBatchRef" TEXT,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "convertedAt" TIMESTAMP(3),
    "lostAt" TIMESTAMP(3),
    "reEngagedAt" TIMESTAMP(3),
    "onboardingHandoffAt" TIMESTAMP(3),

    CONSTRAINT "GrowthProviderProspect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProviderProspectHistory" (
    "id" TEXT NOT NULL,
    "prospectId" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthProviderProspectHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthActivityPolicyVersion" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "vertical" TEXT NOT NULL DEFAULT 'ALL',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "thresholds" JSONB NOT NULL,
    "meaningfulActivityKinds" JSONB NOT NULL,
    "productMilestones" JSONB NOT NULL,
    "marker" TEXT NOT NULL DEFAULT 'PROPOSED_DEFAULT',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "activatedAt" TIMESTAMP(3),
    "retiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthActivityPolicyVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProviderFollowUpRule" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "triggerKind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "scope" JSONB NOT NULL DEFAULT '{}',
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "cooldownHours" INTEGER NOT NULL DEFAULT 168,
    "dedupeKeyTemplate" TEXT NOT NULL DEFAULT '{triggerKind}:{targetRef}',
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "actionKind" TEXT NOT NULL DEFAULT 'INTERNAL_TASK',
    "allowFinancialMutation" BOOLEAN NOT NULL DEFAULT false,
    "allowExternalMessaging" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthProviderFollowUpRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProviderFollowUpRun" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "triggerKind" TEXT NOT NULL,
    "targetRef" TEXT NOT NULL,
    "targetKind" TEXT NOT NULL DEFAULT 'ORG',
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "skipReason" TEXT,
    "taskId" TEXT,
    "notificationDraftId" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "leaseHolder" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextRetryAt" TIMESTAMP(3),
    "scheduledFor" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthProviderFollowUpRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProviderFollowUpSchedulerLease" (
    "id" TEXT NOT NULL,
    "leaseHolder" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "lastTickAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastResult" JSONB NOT NULL DEFAULT '{}',
    "cursorOrg" TEXT,
    "cursorProspect" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthProviderFollowUpSchedulerLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportPaymentPlan" (
    "id" TEXT NOT NULL,
    "sellerOrgId" TEXT NOT NULL,
    "sellerName" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "payerSub" TEXT,
    "forName" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "totalMinor" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "serviceLabel" TEXT,
    "bookingId" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportPaymentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportPlanInstallment" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "paymentIntentIds" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "PassportPlanInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportCoverage" (
    "id" TEXT NOT NULL,
    "holderSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "membershipId" TEXT,
    "insurerName" TEXT NOT NULL,
    "planName" TEXT,
    "networkName" TEXT,
    "source" TEXT NOT NULL DEFAULT 'PATIENT_ENTERED',
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "benefits" JSONB NOT NULL DEFAULT '[]',
    "approvals" JSONB NOT NULL DEFAULT '[]',
    "claimRefs" JSONB NOT NULL DEFAULT '[]',
    "cardMediaKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportCoverage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportSupplySnapshot" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "resourceKey" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "uniqueSlots" INTEGER NOT NULL,
    "waitHours" DOUBLE PRECISION,
    "availabilityConfirmed" BOOLEAN,
    "integration" TEXT,
    "service" TEXT NOT NULL DEFAULT '',
    "priceMinMinor" INTEGER,
    "priceMaxMinor" INTEGER,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'SYNTHETIC_TEST',
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportSupplySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportLaunchScope" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "governorate" TEXT,
    "city" TEXT,
    "area" TEXT,
    "specialty" TEXT,
    "providerType" TEXT,
    "service" TEXT,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "label" TEXT,
    "epoch" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportLaunchScope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportLaunchTransition" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "scopeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fromState" TEXT NOT NULL,
    "toState" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "makerSub" TEXT NOT NULL,
    "checkerSub" TEXT,
    "reason" TEXT NOT NULL,
    "dryRun" JSONB,
    "readinessRunId" TEXT,
    "rollbackOf" TEXT,
    "effects" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),

    CONSTRAINT "PassportLaunchTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReadinessEvidence" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "metricId" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "sample" INTEGER NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportReadinessEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReadinessRun" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "result" JSONB NOT NULL,
    "evaluatedBy" TEXT NOT NULL,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportReadinessRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportMarketWaitlist" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "area" TEXT,
    "interests" TEXT[],
    "channel" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "contactCipher" TEXT,
    "contactBlind" TEXT NOT NULL,
    "contactMask" TEXT,
    "purpose" TEXT NOT NULL,
    "noticeVersion" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "tokenHash" TEXT NOT NULL,
    "ipHash" TEXT,
    "moveCount" INTEGER NOT NULL DEFAULT 0,
    "regionMovedAt" TIMESTAMP(3),
    "unsubscribedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "betaInterest" BOOLEAN NOT NULL DEFAULT false,
    "areaNotify" BOOLEAN NOT NULL DEFAULT false,
    "marketingOptIn" BOOLEAN NOT NULL DEFAULT false,
    "prefsUpdatedAt" TIMESTAMP(3),

    CONSTRAINT "PassportMarketWaitlist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportWaitlistSuppression" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "contactBlind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportWaitlistSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportWaitlistCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "cities" TEXT[],
    "areas" TEXT[],
    "interests" TEXT[],
    "channel" TEXT NOT NULL,
    "language" TEXT,
    "cap" INTEGER NOT NULL,
    "scheduledFor" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "purpose" TEXT,
    "scheduledCount" INTEGER,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "preparedAt" TIMESTAMP(3),

    CONSTRAINT "PassportWaitlistCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportWaitlistDelivery" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportWaitlistDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportGrowthEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "channel" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL,
    "staff" BOOLEAN NOT NULL,
    "props" JSONB NOT NULL DEFAULT '{}',
    "fingerprint" TEXT NOT NULL,
    "dedupeKey" TEXT,

    CONSTRAINT "PassportGrowthEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportGrowthOptOut" (
    "subjectRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportGrowthOptOut_pkey" PRIMARY KEY ("subjectRef")
);

-- CreateTable
CREATE TABLE "PassportGrowthCost" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "channel" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportGrowthCost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportGrowthScenario" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportGrowthScenario_pkey" PRIMARY KEY ("id")
);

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

-- CreateTable
CREATE TABLE "PassportV2QueuedAction" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "contextRef" TEXT NOT NULL,
    "assignmentRef" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "baseRevision" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "resultCode" TEXT,
    "admissionRef" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "clientCreatedAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2QueuedAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2SyncTarget" (
    "contextRef" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "orgRef" TEXT,
    "branchRef" TEXT,
    "consentRevoked" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2SyncTarget_pkey" PRIMARY KEY ("contextRef")
);

-- CreateTable
CREATE TABLE "PassportV2OpsCase" (
    "id" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "ownerSub" TEXT,
    "reason" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "orgRef" TEXT,
    "branchRef" TEXT,
    "sourceRef" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "evidenceRefs" JSONB NOT NULL DEFAULT '[]',
    "nextStep" TEXT NOT NULL,
    "resolvedBy" TEXT,
    "resolution" TEXT,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2OpsCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2OpsCaseEvent" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "fromState" TEXT NOT NULL,
    "toState" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2OpsCaseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ExceptionalAccess" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "requester" TEXT NOT NULL,
    "reviewer" TEXT,
    "purpose" TEXT NOT NULL,
    "scopeRef" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ExceptionalAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2AcquisitionEvent" (
    "eventKey" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "facility" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "cohort" TEXT NOT NULL,
    "personKey" TEXT,
    "recordKey" TEXT NOT NULL,
    "touch" TEXT,
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "staff" BOOLEAN NOT NULL DEFAULT false,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2AcquisitionEvent_pkey" PRIMARY KEY ("eventKey")
);

-- CreateTable
CREATE TABLE "PassportV2AcquisitionCost" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "product" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2AcquisitionCost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ToolkitProfile" (
    "orgRef" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "brandColor" TEXT,
    "logoRef" TEXT,
    "hoursSet" BOOLEAN NOT NULL DEFAULT false,
    "servicesCount" INTEGER NOT NULL DEFAULT 0,
    "languages" JSONB NOT NULL DEFAULT '[]',
    "addressSet" BOOLEAN NOT NULL DEFAULT false,
    "contactSet" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2ToolkitProfile_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "PassportV2JoinCode" (
    "code" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "branchRef" TEXT,
    "branchName" TEXT,
    "locale" TEXT NOT NULL,
    "scans" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2JoinCode_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "PassportV2ToolkitCounter" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "branchRef" TEXT,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "day" TIMESTAMP(3) NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ToolkitCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ToolkitSample" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ToolkitSample_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2Referral" (
    "id" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "issuerOrgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orderKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'CREATED',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "route" TEXT NOT NULL DEFAULT 'PARTICIPATING',
    "currentRecipientOrgId" TEXT,
    "priorRecipients" JSONB NOT NULL DEFAULT '[]',
    "selection" JSONB,
    "started" BOOLEAN NOT NULL DEFAULT false,
    "resultRevision" INTEGER NOT NULL DEFAULT 0,
    "deliveredRevision" INTEGER NOT NULL DEFAULT 0,
    "consentActive" BOOLEAN NOT NULL DEFAULT true,
    "withdrawnAt" TIMESTAMP(3),
    "closeReason" TEXT,
    "followUpDecision" TEXT,
    "appliedCallbacks" JSONB NOT NULL DEFAULT '[]',
    "billables" JSONB NOT NULL DEFAULT '[]',
    "parentRequestId" TEXT,
    "stateEnteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2Referral_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ReferralEvent" (
    "id" TEXT NOT NULL,
    "referralId" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "orgId" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ReferralEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ResourceProfile" (
    "resourceId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "skills" JSONB NOT NULL DEFAULT '[]',
    "areas" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2ResourceProfile_pkey" PRIMARY KEY ("resourceId")
);

-- CreateTable
CREATE TABLE "PassportV2HoldGroup" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "vertical" TEXT NOT NULL,
    "picks" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2HoldGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2Journey" (
    "id" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "proofHash" TEXT,
    "sessionHash" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "snapshot" JSONB NOT NULL,
    "rev" INTEGER NOT NULL DEFAULT 1,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "boundSub" TEXT,
    "boundAt" TIMESTAMP(3),
    "reservationId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2Journey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ScopeExt" (
    "scopeId" TEXT NOT NULL,
    "shadowOverlay" BOOLEAN NOT NULL DEFAULT false,
    "branch" TEXT,
    "product" TEXT,
    "changedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2ScopeExt_pkey" PRIMARY KEY ("scopeId")
);

-- CreateTable
CREATE TABLE "PassportV2ShadowRun" (
    "id" TEXT NOT NULL,
    "seed" INTEGER NOT NULL,
    "providers" INTEGER NOT NULL,
    "load" INTEGER NOT NULL,
    "maxBookings" INTEGER NOT NULL,
    "steps" JSONB NOT NULL,
    "proof" JSONB NOT NULL,
    "zeroLive" BOOLEAN NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ShadowRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceConcept" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "names" JSONB NOT NULL DEFAULT '{}',
    "synonyms" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "codes" JSONB NOT NULL DEFAULT '[]',
    "mergedIntoId" TEXT,
    "createdBy" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2ServiceConcept_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceConceptVersion" (
    "id" TEXT NOT NULL,
    "conceptId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changedBy" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2ServiceConceptVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceMapping" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "localName" TEXT NOT NULL,
    "localWording" JSONB NOT NULL DEFAULT '{}',
    "localAttributes" JSONB NOT NULL DEFAULT '{}',
    "conceptId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UNMAPPED',
    "source" TEXT NOT NULL DEFAULT 'PROVIDER_ASSERTED',
    "confidence" INTEGER NOT NULL DEFAULT 0,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "proposedBy" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2ServiceMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceEquivalence" (
    "id" TEXT NOT NULL,
    "conceptA" TEXT NOT NULL,
    "conceptB" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALIDATED',
    "validatedBy" TEXT NOT NULL,
    "withdrawnBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "Pv2ServiceEquivalence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceRestructure" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "plan" JSONB NOT NULL,
    "actor" TEXT NOT NULL,
    "undoneBy" TEXT,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2ServiceRestructure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2PublicationConsent" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2PublicationConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2AffiliationDispute" (
    "id" TEXT NOT NULL,
    "affiliationId" TEXT NOT NULL,
    "raisedBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priorStatus" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2AffiliationDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2DuplicateCase" (
    "id" TEXT NOT NULL,
    "primaryId" TEXT NOT NULL,
    "duplicateId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "signals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2DuplicateCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ActingSession" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "sid" TEXT NOT NULL,
    "tabId" TEXT NOT NULL,
    "persona" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "orgId" TEXT,
    "branchId" TEXT,
    "partition" TEXT NOT NULL,
    "stepUpAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2ActingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ProviderTransition" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "createdBy" TEXT NOT NULL,
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2ProviderTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2TransitionTask" (
    "id" TEXT NOT NULL,
    "transitionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "patientSub" TEXT,
    "owner" TEXT NOT NULL,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "choice" TEXT,
    "deadline" TIMESTAMP(3),
    "detail" JSONB NOT NULL DEFAULT '{}',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2TransitionTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2CustodyPlan" (
    "id" TEXT NOT NULL,
    "transitionId" TEXT NOT NULL,
    "custodianOrgId" TEXT,
    "retentionYears" INTEGER,
    "recordRequestChannel" TEXT,
    "exportPolicy" TEXT,
    "supportContact" TEXT,
    "continuityPlan" TEXT,
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "submittedBy" TEXT,
    "reviewers" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2CustodyPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G4Audit" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G4Audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6GeoUnit" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "parentKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6GeoUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6GeoUnitVersion" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "names" JSONB NOT NULL,
    "postalCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "polygon" JSONB,
    "centroidLat" DOUBLE PRECISION,
    "centroidLng" DOUBLE PRECISION,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "changeReason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6GeoUnitVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6CoverageZone" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "facilityRef" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6CoverageZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6CoverageZoneVersion" (
    "id" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "def" JSONB NOT NULL,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "changeReason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6CoverageZoneVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6BookingPin" (
    "id" TEXT NOT NULL,
    "bookingRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "facilityRef" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "zoneVersion" INTEGER NOT NULL,
    "unitKey" TEXT,
    "cellLat" DOUBLE PRECISION,
    "cellLng" DOUBLE PRECISION,
    "decision" JSONB NOT NULL,
    "pinnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgedAt" TIMESTAMP(3),

    CONSTRAINT "Pv2G6BookingPin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6SearchProjection" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "approvalState" TEXT NOT NULL,
    "projection" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "pending" JSONB,
    "pendingHash" TEXT,
    "pendingBy" TEXT,
    "submittedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "withdrawnReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2G6SearchProjection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6SearchEvent" (
    "seq" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "entityId" TEXT,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6SearchEvent_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "Pv2G6SearchEvalRun" (
    "id" TEXT NOT NULL,
    "fixtureVersion" TEXT NOT NULL,
    "indexVersion" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "report" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6SearchEvalRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV3LinkIntent" (
    "id" TEXT NOT NULL,
    "refHash" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "subjectSub" TEXT,
    "objectRef" TEXT NOT NULL,
    "issuerOrgId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'ISSUED',
    "minBuild" INTEGER NOT NULL DEFAULT 1,
    "redeemedBySub" TEXT,
    "redeemedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokeReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV3LinkIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV3NotifyDedupe" (
    "key" TEXT NOT NULL,
    "intentId" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "sendAfter" TIMESTAMP(3),
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV3NotifyDedupe_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PassportV3PushBinding" (
    "id" TEXT NOT NULL,
    "deviceTokenId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "partition" TEXT NOT NULL,
    "boundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedAt" TIMESTAMP(3),
    "clearReason" TEXT,

    CONSTRAINT "PassportV3PushBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv3G2Subscription" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "district" TEXT NOT NULL DEFAULT '',
    "area" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'JOINED',
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "marketingConsent" BOOLEAN NOT NULL DEFAULT false,
    "noticeVersion" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),
    "invitedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv3G2Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv3G2Suppression" (
    "sub" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv3G2Suppression_pkey" PRIMARY KEY ("sub")
);

-- CreateTable
CREATE TABLE "Pv3G2AreaSetting" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "city" TEXT NOT NULL DEFAULT '',
    "district" TEXT NOT NULL DEFAULT '',
    "service" TEXT NOT NULL,
    "teaser" TEXT NOT NULL DEFAULT 'HIDDEN',
    "discoverTab" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "reason" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv3G2AreaSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv3G2CardState" (
    "sub" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "dismissCount" INTEGER NOT NULL DEFAULT 0,
    "lastDismissedAt" TIMESTAMP(3),
    "lastShownKind" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv3G2CardState_pkey" PRIMARY KEY ("sub","market")
);

-- CreateTable
CREATE TABLE "Pv3G2TestSinkMessage" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv3G2TestSinkMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV3AppGrowthEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "channel" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL,
    "staff" BOOLEAN NOT NULL,
    "props" JSONB NOT NULL DEFAULT '{}',
    "fingerprint" TEXT NOT NULL,
    "dedupeKey" TEXT,

    CONSTRAINT "PassportV3AppGrowthEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV3ConfigVersion" (
    "id" TEXT NOT NULL,
    "env" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "body" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PUBLISH',
    "rollbackOf" INTEGER,
    "makerSub" TEXT NOT NULL,
    "approverSub" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedNote" TEXT,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV3ConfigVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV3Audit" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV3Audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV3Participation" (
    "id" TEXT NOT NULL,
    "accountKey" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'NOT_ASKED',
    "termsVersion" TEXT,
    "agreementVersion" TEXT,
    "optedInAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "invited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV3Participation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV3ReservationSource" (
    "id" TEXT NOT NULL,
    "bookingRef" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "agreementVersion" TEXT,
    "configVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV3ReservationSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EarlyAccessInvite" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "inviterRef" TEXT NOT NULL,
    "channel" TEXT,
    "recipientCipher" TEXT,
    "recipientBlind" TEXT,
    "recipientMask" TEXT,
    "city" TEXT,
    "area" TEXT,
    "serviceInterest" TEXT,
    "tokenHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sink" TEXT NOT NULL DEFAULT 'TEST_SINK',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EarlyAccessInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
CREATE TABLE "GrowthMetricEvent" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "cohortKind" TEXT NOT NULL,
    "surface" TEXT NOT NULL DEFAULT 'WEB',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "isStaff" BOOLEAN NOT NULL DEFAULT false,
    "isSynthetic" BOOLEAN NOT NULL DEFAULT false,
    "outcome" TEXT NOT NULL DEFAULT 'SUCCESS',
    "readBackOk" BOOLEAN NOT NULL DEFAULT false,
    "taskKind" TEXT,
    "connectedProviders" INTEGER,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthMetricEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientExpense" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "providerName" TEXT,
    "providerKey" TEXT,
    "note" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "occurredOn" TEXT NOT NULL,
    "paymentState" TEXT NOT NULL DEFAULT 'PAID',
    "dueOn" TEXT,
    "installmentGroupId" TEXT,
    "installmentSeq" INTEGER,
    "installmentCount" INTEGER,
    "relatedExpenseId" TEXT,
    "counterparty" TEXT,
    "receiptKey" TEXT,
    "receiptMime" TEXT,
    "receiptBytes" INTEGER,
    "receiptSha256" TEXT,
    "state" TEXT NOT NULL DEFAULT 'ACTIVE',
    "duplicateOfId" TEXT,
    "duplicateReason" TEXT,
    "dupReviewed" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'PATIENT_ENTERED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientExpense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientNoticePreference" (
    "sub" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientNoticePreference_pkey" PRIMARY KEY ("sub","purpose")
);

-- CreateTable
CREATE TABLE "PatientNoticePreferenceEvent" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'APP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PatientNoticePreferenceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_dedupeKey_key" ON "OutboxEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx" ON "OutboxEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_aggregateType_aggregateId_idx" ON "OutboxEvent"("aggregateType", "aggregateId");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerAccessIntent_intentKey_key" ON "OwnerAccessIntent"("intentKey");

-- CreateIndex
CREATE INDEX "OwnerAccessIntent_status_nextAttemptAt_idx" ON "OwnerAccessIntent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "OwnerAccessIntent_status_resolveAfter_idx" ON "OwnerAccessIntent"("status", "resolveAfter");

-- CreateIndex
CREATE INDEX "OwnerAccessIntent_flowId_idx" ON "OwnerAccessIntent"("flowId");

-- CreateIndex
CREATE INDEX "RxPharmacyBinding_clinicId_encounterId_idx" ON "RxPharmacyBinding"("clinicId", "encounterId");

-- CreateIndex
CREATE UNIQUE INDEX "RxPharmacyBinding_clinicId_encounterId_registrationId_key" ON "RxPharmacyBinding"("clinicId", "encounterId", "registrationId");

-- CreateIndex
CREATE INDEX "RxRelayDelivery_status_nextAttemptAt_idx" ON "RxRelayDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "RxRelayDelivery_clinicId_encounterId_idx" ON "RxRelayDelivery"("clinicId", "encounterId");

-- CreateIndex
CREATE INDEX "RxRelayDelivery_registrationId_status_idx" ON "RxRelayDelivery"("registrationId", "status");

-- CreateIndex
CREATE INDEX "RxRelayDelivery_seq_idx" ON "RxRelayDelivery"("seq");

-- CreateIndex
CREATE INDEX "RxRelayDelivery_clinicId_consentTokenSha256_idx" ON "RxRelayDelivery"("clinicId", "consentTokenSha256");

-- CreateIndex
CREATE UNIQUE INDEX "RxRelayDelivery_eventId_targetKey_key" ON "RxRelayDelivery"("eventId", "targetKey");

-- CreateIndex
CREATE INDEX "InboxEvent_status_receivedAt_idx" ON "InboxEvent"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "InboxEvent_type_receivedAt_idx" ON "InboxEvent"("type", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboxEvent_consumer_eventId_key" ON "InboxEvent"("consumer", "eventId");

-- CreateIndex
CREATE INDEX "ReplicaRecord_model_updatedAt_idx" ON "ReplicaRecord"("model", "updatedAt");

-- CreateIndex
CREATE INDEX "PatientInsuranceMembership_sub_idx" ON "PatientInsuranceMembership"("sub");

-- CreateIndex
CREATE INDEX "PatientInsuranceMembership_memberNumberHash_idx" ON "PatientInsuranceMembership"("memberNumberHash");

-- CreateIndex
CREATE UNIQUE INDEX "ActivationRedemption_jti_key" ON "ActivationRedemption"("jti");

-- CreateIndex
CREATE INDEX "ActivationRedemption_sub_orgRef_idx" ON "ActivationRedemption"("sub", "orgRef");

-- CreateIndex
CREATE INDEX "ActivationRedemption_orgRef_redeemedAt_idx" ON "ActivationRedemption"("orgRef", "redeemedAt");

-- CreateIndex
CREATE INDEX "ActivationRedemption_status_redeemedAt_idx" ON "ActivationRedemption"("status", "redeemedAt");

-- CreateIndex
CREATE INDEX "ActivationRedemption_patientRef_orgRef_idx" ON "ActivationRedemption"("patientRef", "orgRef");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsEvent_eventKey_key" ON "AnalyticsEvent"("eventKey");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_name_createdAt_idx" ON "AnalyticsEvent"("name", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Review_bookingId_key" ON "Review"("bookingId");

-- CreateIndex
CREATE INDEX "Review_providerId_status_idx" ON "Review"("providerId", "status");

-- CreateIndex
CREATE INDEX "Review_providerType_providerId_status_idx" ON "Review"("providerType", "providerId", "status");

-- CreateIndex
CREATE INDEX "ModerationCase_status_idx" ON "ModerationCase"("status");

-- CreateIndex
CREATE INDEX "ModerationCase_reviewId_idx" ON "ModerationCase"("reviewId");

-- CreateIndex
CREATE INDEX "ProviderRating_providerType_bayesScore_idx" ON "ProviderRating"("providerType", "bayesScore");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderRating_providerType_providerRef_key" ON "ProviderRating"("providerType", "providerRef");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewLexiconTerm_term_lang_key" ON "ReviewLexiconTerm"("term", "lang");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewReport_reviewId_reporterKey_key" ON "ReviewReport"("reviewId", "reporterKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelConversation_channel_phone_key" ON "ChannelConversation"("channel", "phone");

-- CreateIndex
CREATE INDEX "SharedRecord_sub_status_createdAt_idx" ON "SharedRecord"("sub", "status", "createdAt");

-- CreateIndex
CREATE INDEX "SharedRecord_kiorlyPatientId_idx" ON "SharedRecord"("kiorlyPatientId");

-- CreateIndex
CREATE UNIQUE INDEX "SharedRecord_sub_kind_sourceRef_key" ON "SharedRecord"("sub", "kind", "sourceRef");

-- CreateIndex
CREATE INDEX "FollowUpReminder_sub_status_dueAt_idx" ON "FollowUpReminder"("sub", "status", "dueAt");

-- CreateIndex
CREATE INDEX "PartnerIntakeNonce_seenAt_idx" ON "PartnerIntakeNonce"("seenAt");

-- CreateIndex
CREATE INDEX "PartnerLead_status_createdAt_idx" ON "PartnerLead"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLead_kind_orgRef_key" ON "PartnerLead"("kind", "orgRef");

-- CreateIndex
CREATE INDEX "PartnerFunnelMark_stage_firstAt_idx" ON "PartnerFunnelMark"("stage", "firstAt");

-- CreateIndex
CREATE UNIQUE INDEX "LeadAlertDelivery_dedupeKey_key" ON "LeadAlertDelivery"("dedupeKey");

-- CreateIndex
CREATE INDEX "LeadAlertDelivery_status_scheduledFor_idx" ON "LeadAlertDelivery"("status", "scheduledFor");

-- CreateIndex
CREATE INDEX "LeadAlertDelivery_leadId_idx" ON "LeadAlertDelivery"("leadId");

-- CreateIndex
CREATE INDEX "GrowthAcquisitionSource_ownerOrgRef_idx" ON "GrowthAcquisitionSource"("ownerOrgRef");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthAcquisitionSource_market_sourceKind_sourceRef_key" ON "GrowthAcquisitionSource"("market", "sourceKind", "sourceRef");

-- CreateIndex
CREATE INDEX "GrowthTouchpoint_visitorKey_occurredAt_idx" ON "GrowthTouchpoint"("visitorKey", "occurredAt");

-- CreateIndex
CREATE INDEX "GrowthTouchpoint_sub_occurredAt_idx" ON "GrowthTouchpoint"("sub", "occurredAt");

-- CreateIndex
CREATE INDEX "GrowthTouchpoint_providerOrgRef_occurredAt_idx" ON "GrowthTouchpoint"("providerOrgRef", "occurredAt");

-- CreateIndex
CREATE INDEX "GrowthTouchpoint_market_occurredAt_idx" ON "GrowthTouchpoint"("market", "occurredAt");

-- CreateIndex
CREATE INDEX "GrowthTouchpoint_sourceId_idx" ON "GrowthTouchpoint"("sourceId");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_bookingId_policyVersionId_idx" ON "GrowthAttributionDecision"("bookingId", "policyVersionId");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_bookingId_idx" ON "GrowthAttributionDecision"("bookingId");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_market_createdAt_idx" ON "GrowthAttributionDecision"("market", "createdAt");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_supersedesId_idx" ON "GrowthAttributionDecision"("supersedesId");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthEvent_dedupeKey_key" ON "GrowthEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "GrowthEvent_name_occurredAt_idx" ON "GrowthEvent"("name", "occurredAt");

-- CreateIndex
CREATE INDEX "GrowthEvent_market_occurredAt_idx" ON "GrowthEvent"("market", "occurredAt");

-- CreateIndex
CREATE INDEX "GrowthEvent_visitorKey_idx" ON "GrowthEvent"("visitorKey");

-- CreateIndex
CREATE INDEX "GrowthEvent_bookingId_idx" ON "GrowthEvent"("bookingId");

-- CreateIndex
CREATE INDEX "GrowthMetricDaily_day_idx" ON "GrowthMetricDaily"("day");

-- CreateIndex
CREATE INDEX "GrowthMetricDaily_metric_day_idx" ON "GrowthMetricDaily"("metric", "day");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthMetricDaily_dim2_key" ON "GrowthMetricDaily"("market", "day", "metric", "sourceKind", "landingKind", "careType", "origin", "city", "district", "specialty", "providerRef", "doctorRef", "branchRef", "campaign", "channel", "platform", "product", "campaignId");

-- CreateIndex
CREATE INDEX "GrowthRevenueFact_occurredAt_idx" ON "GrowthRevenueFact"("occurredAt");

-- CreateIndex
CREATE INDEX "GrowthRevenueFact_bookingId_idx" ON "GrowthRevenueFact"("bookingId");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthRevenueFact_kind_chargeId_status_key" ON "GrowthRevenueFact"("kind", "chargeId", "status");

-- CreateIndex
CREATE INDEX "GrowthSpendEntry_day_status_idx" ON "GrowthSpendEntry"("day", "status");

-- CreateIndex
CREATE INDEX "GrowthSpendEntry_campaignId_day_idx" ON "GrowthSpendEntry"("campaignId", "day");

-- CreateIndex
CREATE INDEX "GrowthConfigVersion_kind_scope_scopeId_status_idx" ON "GrowthConfigVersion"("kind", "scope", "scopeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthConfigVersion_kind_scope_scopeId_version_key" ON "GrowthConfigVersion"("kind", "scope", "scopeId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthSlug_market_entityType_slug_key" ON "GrowthSlug"("market", "entityType", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthSlug_market_entityType_entityId_key" ON "GrowthSlug"("market", "entityType", "entityId");

-- CreateIndex
CREATE INDEX "GrowthSlugHistory_entityType_entityId_idx" ON "GrowthSlugHistory"("entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthSlugHistory_market_entityType_slug_key" ON "GrowthSlugHistory"("market", "entityType", "slug");

-- CreateIndex
CREATE INDEX "GrowthLandingPage_market_indexable_idx" ON "GrowthLandingPage"("market", "indexable");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthLandingPage_market_pageType_locale_paramsKey_key" ON "GrowthLandingPage"("market", "pageType", "locale", "paramsKey");

-- CreateIndex
CREATE INDEX "GrowthLandingEdit_market_status_idx" ON "GrowthLandingEdit"("market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthLandingEdit_market_pageKey_locale_version_key" ON "GrowthLandingEdit"("market", "pageKey", "locale", "version");

-- CreateIndex
CREATE INDEX "GrowthFraudSignal_ruleId_createdAt_idx" ON "GrowthFraudSignal"("ruleId", "createdAt");

-- CreateIndex
CREATE INDEX "GrowthFraudSignal_subjectHash_idx" ON "GrowthFraudSignal"("subjectHash");

-- CreateIndex
CREATE INDEX "GrowthFraudSignal_reviewStatus_createdAt_idx" ON "GrowthFraudSignal"("reviewStatus", "createdAt");

-- CreateIndex
CREATE INDEX "GrowthConfigReader_kind_scope_scopeId_idx" ON "GrowthConfigReader"("kind", "scope", "scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthConfigReader_instance_reader_key" ON "GrowthConfigReader"("instanceId", "reader", "kind", "scope", "scopeId");

-- CreateIndex
CREATE INDEX "GrowthVisitorConsent_createdAt_idx" ON "GrowthVisitorConsent"("createdAt");

-- CreateIndex
CREATE INDEX "GrowthCampaign_market_status_idx" ON "GrowthCampaign"("market", "status");

-- CreateIndex
CREATE INDEX "GrowthCampaign_status_startsAt_idx" ON "GrowthCampaign"("status", "startsAt");

-- CreateIndex
CREATE INDEX "GrowthCampaign_status_endsAt_idx" ON "GrowthCampaign"("status", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthCampaign_market_key_key" ON "GrowthCampaign"("market", "key");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthCampaign_market_utmCampaign_key" ON "GrowthCampaign"("market", "utmCampaign");

-- CreateIndex
CREATE INDEX "GrowthCampaignCreative_campaignId_idx" ON "GrowthCampaignCreative"("campaignId");

-- CreateIndex
CREATE INDEX "GrowthCampaignApproval_campaignId_requestedAt_idx" ON "GrowthCampaignApproval"("campaignId", "requestedAt");

-- CreateIndex
CREATE INDEX "GrowthCampaignApproval_decision_requestedAt_idx" ON "GrowthCampaignApproval"("decision", "requestedAt");

-- CreateIndex
CREATE INDEX "GrowthCampaignStatusHistory_campaignId_at_idx" ON "GrowthCampaignStatusHistory"("campaignId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCode_code_key" ON "ReferralCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCode_market_sub_key" ON "ReferralCode"("market", "sub");

-- CreateIndex
CREATE INDEX "ReferralRelationship_referrerSub_createdAt_idx" ON "ReferralRelationship"("referrerSub", "createdAt");

-- CreateIndex
CREATE INDEX "ReferralRelationship_status_createdAt_idx" ON "ReferralRelationship"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralRelationship_market_refereeSub_key" ON "ReferralRelationship"("market", "refereeSub");

-- CreateIndex
CREATE INDEX "ReferralQualificationCheck_relationshipId_at_idx" ON "ReferralQualificationCheck"("relationshipId", "at");

-- CreateIndex
CREATE INDEX "ReferralIdentitySignal_sub_idx" ON "ReferralIdentitySignal"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralIdentitySignal_kind_valueHash_sub_key" ON "ReferralIdentitySignal"("kind", "valueHash", "sub");

-- CreateIndex
CREATE INDEX "RewardLot_sub_status_idx" ON "RewardLot"("sub", "status");

-- CreateIndex
CREATE INDEX "RewardLot_expiresAt_status_idx" ON "RewardLot"("expiresAt", "status");

-- CreateIndex
CREATE INDEX "RewardLot_relationshipId_idx" ON "RewardLot"("relationshipId");

-- CreateIndex
CREATE INDEX "RewardLot_campaignId_idx" ON "RewardLot"("campaignId");

-- CreateIndex
CREATE INDEX "RewardLot_ownerSub_idx" ON "RewardLot"("ownerSub");

-- CreateIndex
CREATE INDEX "RewardLot_householdId_idx" ON "RewardLot"("householdId");

-- CreateIndex
CREATE UNIQUE INDEX "RewardLedgerEntry_idempotencyKey_key" ON "RewardLedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "RewardLedgerEntry_lotId_createdAt_idx" ON "RewardLedgerEntry"("lotId", "createdAt");

-- CreateIndex
CREATE INDEX "RewardLedgerEntry_bookingId_idx" ON "RewardLedgerEntry"("bookingId");

-- CreateIndex
CREATE INDEX "RewardLedgerEntry_refundId_idx" ON "RewardLedgerEntry"("refundId");

-- CreateIndex
CREATE INDEX "PatientLifecycle_market_stage_idx" ON "PatientLifecycle"("market", "stage");

-- CreateIndex
CREATE INDEX "LifecycleEnrollment_state_nextRunAt_idx" ON "LifecycleEnrollment"("state", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "LifecycleEnrollment_sub_journeyKey_journeyVersion_key" ON "LifecycleEnrollment"("sub", "journeyKey", "journeyVersion");

-- CreateIndex
CREATE INDEX "LifecycleMessageDecision_sub_at_idx" ON "LifecycleMessageDecision"("sub", "at");

-- CreateIndex
CREATE INDEX "LifecycleMessageDecision_journeyKey_step_at_idx" ON "LifecycleMessageDecision"("journeyKey", "step", "at");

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

-- CreateIndex
CREATE INDEX "GrowthIntegrationRun_kind_startedAt_idx" ON "GrowthIntegrationRun"("kind", "startedAt");

-- CreateIndex
CREATE INDEX "GrowthExternalMetricDaily_kind_day_idx" ON "GrowthExternalMetricDaily"("kind", "day");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthExternalMetricDaily_key" ON "GrowthExternalMetricDaily"("market", "kind", "day", "dimensionKey", "metric");

-- CreateIndex
CREATE INDEX "GrowthJobRun_job_startedAt_idx" ON "GrowthJobRun"("job", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RewardHousehold_market_ownerSub_key" ON "RewardHousehold"("market", "ownerSub");

-- CreateIndex
CREATE INDEX "RewardHouseholdMember_memberSub_idx" ON "RewardHouseholdMember"("memberSub");

-- CreateIndex
CREATE UNIQUE INDEX "RefundDestinationChoice_refundId_key" ON "RefundDestinationChoice"("refundId");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_sub_idx" ON "RefundDestinationChoice"("sub");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_bookingId_idx" ON "RefundDestinationChoice"("bookingId");

-- CreateIndex
CREATE INDEX "GoodwillGrant_sub_createdAt_idx" ON "GoodwillGrant"("sub", "createdAt");

-- CreateIndex
CREATE INDEX "GoodwillGrant_grantedBy_createdAt_idx" ON "GoodwillGrant"("grantedBy", "createdAt");

-- CreateIndex
CREATE INDEX "RewardCheckoutLine_bookingId_idx" ON "RewardCheckoutLine"("bookingId");

-- CreateIndex
CREATE INDEX "RewardCheckoutLine_sub_idx" ON "RewardCheckoutLine"("sub");

-- CreateIndex
CREATE INDEX "RewardReconcileRun_ranAt_idx" ON "RewardReconcileRun"("ranAt");

-- CreateIndex
CREATE INDEX "ReferralShare_codeId_createdAt_idx" ON "ReferralShare"("codeId", "createdAt");

-- CreateIndex
CREATE INDEX "RewardApprovalRequest_status_createdAt_idx" ON "RewardApprovalRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "RewardApprovalRequest_sub_idx" ON "RewardApprovalRequest"("sub");

-- CreateIndex
CREATE INDEX "RewardRecoverableLoss_sub_createdAt_idx" ON "RewardRecoverableLoss"("sub", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RewardRecoverableLoss_lotId_bookingId_key" ON "RewardRecoverableLoss"("lotId", "bookingId");

-- CreateIndex
CREATE INDEX "GrowthExperiment_market_surface_status_idx" ON "GrowthExperiment"("market", "surface", "status");

-- CreateIndex
CREATE INDEX "GrowthExperiment_status_idx" ON "GrowthExperiment"("status");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthExperiment_market_key_key" ON "GrowthExperiment"("market", "key");

-- CreateIndex
CREATE INDEX "GrowthExperimentExposure_experimentId_day_variant_idx" ON "GrowthExperimentExposure"("experimentId", "day", "variant");

-- CreateIndex
CREATE INDEX "GrowthExperimentExposure_subRef_idx" ON "GrowthExperimentExposure"("subRef");

-- CreateIndex
CREATE INDEX "GrowthExperimentExposure_firstAt_idx" ON "GrowthExperimentExposure"("firstAt");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthExperimentExposure_experimentId_unitHash_key" ON "GrowthExperimentExposure"("experimentId", "unitHash");

-- CreateIndex
CREATE INDEX "GrowthExperimentResult_experimentId_computedAt_idx" ON "GrowthExperimentResult"("experimentId", "computedAt");

-- CreateIndex
CREATE INDEX "GrowthExperimentEvent_experimentId_at_idx" ON "GrowthExperimentEvent"("experimentId", "at");

-- CreateIndex
CREATE INDEX "GrowthAttributionModelResult_day_model_idx" ON "GrowthAttributionModelResult"("day", "model");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthAttributionModelResult_key" ON "GrowthAttributionModelResult"("market", "day", "model", "sourceKind", "sourceRef", "campaignId", "windowDays");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthPathSnapshot_key" ON "GrowthPathSnapshot"("market", "day", "pathHash", "windowDays");

-- CreateIndex
CREATE INDEX "GrowthCohortMonthly_market_cohortMonth_idx" ON "GrowthCohortMonthly"("market", "cohortMonth");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthCohortMonthly_lang_key" ON "GrowthCohortMonthly"("market", "cohortMonth", "cohortBasis", "sourceKind", "campaignId", "platform", "language", "monthIndex");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthLtvEstimate_key" ON "GrowthLtvEstimate"("market", "cohortKey", "horizonMonths", "modelVersion");

-- CreateIndex
CREATE INDEX "FraudCase_status_createdAt_idx" ON "FraudCase"("status", "createdAt");

-- CreateIndex
CREATE INDEX "FraudCase_subjectHash_idx" ON "FraudCase"("subjectHash");

-- CreateIndex
CREATE INDEX "FraudCaseSignal_caseId_at_idx" ON "FraudCaseSignal"("caseId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "FraudCaseSignal_case_rule_evidence_key" ON "FraudCaseSignal"("caseId", "ruleId", "evidenceRef");

-- CreateIndex
CREATE INDEX "FraudDecisionLog_caseId_at_idx" ON "FraudDecisionLog"("caseId", "at");

-- CreateIndex
CREATE INDEX "SeoQualityReport_templateKind_score_idx" ON "SeoQualityReport"("templateKind", "score");

-- CreateIndex
CREATE UNIQUE INDEX "SeoQualityReport_page_hash_key" ON "SeoQualityReport"("market", "pageKey", "locale", "contentHash");

-- CreateIndex
CREATE INDEX "SeoInternalLink_fromKey_rank_idx" ON "SeoInternalLink"("fromKey", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "SeoInternalLink_edge_key" ON "SeoInternalLink"("market", "fromKey", "toKey", "anchorKind");

-- CreateIndex
CREATE UNIQUE INDEX "SeoVitalSnapshot_key" ON "SeoVitalSnapshot"("market", "templateKind", "metric", "source", "day");

-- CreateIndex
CREATE UNIQUE INDEX "SeoIndexationSnapshot_key" ON "SeoIndexationSnapshot"("market", "day", "templateKind");

-- CreateIndex
CREATE INDEX "GrowthProductDecision_product_origin_createdAt_idx" ON "GrowthProductDecision"("product", "origin", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthProductDecision_fact_policy_key" ON "GrowthProductDecision"("factKind", "factId", "policyVersionId");

-- CreateIndex
CREATE INDEX "SponsoredPromotionProjection_orgRef_status_idx" ON "SponsoredPromotionProjection"("orgRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SponsoredPromotionProjection_promotionId_version_key" ON "SponsoredPromotionProjection"("promotionId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "BookingSponsoredDiscount_bookingIntentId_key" ON "BookingSponsoredDiscount"("bookingIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "BookingSponsoredDiscount_reservationRef_key" ON "BookingSponsoredDiscount"("reservationRef");

-- CreateIndex
CREATE INDEX "BookingSponsoredDiscount_promotionId_state_idx" ON "BookingSponsoredDiscount"("promotionId", "state");

-- CreateIndex
CREATE INDEX "SponsoredPromotionReview_promotion_idx" ON "SponsoredPromotionReview"("promotionId", "promotionVersion");

-- CreateIndex
CREATE INDEX "SponsoredPromotionReview_decision_idx" ON "SponsoredPromotionReview"("decision", "createdAt");

-- CreateIndex
CREATE INDEX "LifecycleJourneyDefinition_market_status_idx" ON "LifecycleJourneyDefinition"("market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "LifecycleJourneyDefinition_market_key_version_key" ON "LifecycleJourneyDefinition"("market", "key", "version");

-- CreateIndex
CREATE UNIQUE INDEX "LifecycleJourneyRunLog_definitionId_day_key" ON "LifecycleJourneyRunLog"("definitionId", "day");

-- CreateIndex
CREATE INDEX "GrowthRecommendation_market_status_createdAt_idx" ON "GrowthRecommendation"("market", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketOnboardingPlan_cc_key" ON "MarketOnboardingPlan"("cc");

-- CreateIndex
CREATE INDEX "MarketGeography_market_level_parentKey_idx" ON "MarketGeography"("market", "level", "parentKey");

-- CreateIndex
CREATE UNIQUE INDEX "MarketGeography_market_level_key_key" ON "MarketGeography"("market", "level", "key");

-- CreateIndex
CREATE UNIQUE INDEX "MarketGeography_slugAr_key" ON "MarketGeography"("market", "level", "slugAr");

-- CreateIndex
CREATE UNIQUE INDEX "MarketGeography_slugEn_key" ON "MarketGeography"("market", "level", "slugEn");

-- CreateIndex
CREATE INDEX "CrossProductContinuity_market_to_createdAt_idx" ON "CrossProductContinuity"("market", "toProduct", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrossProductContinuity_to_key" ON "CrossProductContinuity"("toProduct", "toFactRef");

-- CreateIndex
CREATE INDEX "CrossProductEntryPoint_sub_expires_idx" ON "CrossProductEntryPoint"("sub", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrossProductEntryPoint_sub_kind_fact_key" ON "CrossProductEntryPoint"("sub", "kind", "factRef");

-- CreateIndex
CREATE INDEX "GrowthContinuityHint_createdAt_idx" ON "GrowthContinuityHint"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthContinuityHint_fact_key" ON "GrowthContinuityHint"("factKind", "factId");

-- CreateIndex
CREATE INDEX "CorporateAccount_market_status_idx" ON "CorporateAccount"("market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CorporateCode_codeHash_key" ON "CorporateCode"("codeHash");

-- CreateIndex
CREATE INDEX "CorporateCode_accountId_status_idx" ON "CorporateCode"("accountId", "status");

-- CreateIndex
CREATE INDEX "CorporateMember_accountId_subHash_idx" ON "CorporateMember"("accountId", "subHash");

-- CreateIndex
CREATE INDEX "CorporateMember_accountId_endedAt_idx" ON "CorporateMember"("accountId", "endedAt");

-- CreateIndex
CREATE INDEX "CorporateMember_subHash_idx" ON "CorporateMember"("subHash");

-- CreateIndex
CREATE UNIQUE INDEX "CorporateBenefitEntry_idempotencyKey_key" ON "CorporateBenefitEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CorporateBenefitEntry_accountId_createdAt_idx" ON "CorporateBenefitEntry"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "CorporateBenefitEntry_memberId_idx" ON "CorporateBenefitEntry"("memberId");

-- CreateIndex
CREATE INDEX "CorporateBenefitEntry_bookingId_idx" ON "CorporateBenefitEntry"("bookingId");

-- CreateIndex
CREATE INDEX "CorporateHrBatch_accountId_status_idx" ON "CorporateHrBatch"("accountId", "status");

-- CreateIndex
CREATE INDEX "CorporateHrEntry_keyHash_idx" ON "CorporateHrEntry"("keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "CorporateHrEntry_batchId_keyHash_key" ON "CorporateHrEntry"("batchId", "keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "CorporateLead_referralRef_key" ON "CorporateLead"("referralRef");

-- CreateIndex
CREATE INDEX "CorporateLead_status_createdAt_idx" ON "CorporateLead"("status", "createdAt");

-- CreateIndex
CREATE INDEX "CorporateLead_source_status_idx" ON "CorporateLead"("source", "status");

-- CreateIndex
CREATE INDEX "CorporateLeadHistory_leadId_at_idx" ON "CorporateLeadHistory"("leadId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "CorporateInvoiceNote_accountId_month_key" ON "CorporateInvoiceNote"("accountId", "month");

-- CreateIndex
CREATE INDEX "LoyaltyAccount_market_tier_idx" ON "LoyaltyAccount"("market", "tier");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyAccount_market_sub_key" ON "LoyaltyAccount"("market", "sub");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyAccrualEntry_idempotencyKey_key" ON "LoyaltyAccrualEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "LoyaltyAccrualEntry_accountId_createdAt_idx" ON "LoyaltyAccrualEntry"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "LoyaltyAccrualEntry_bookingId_idx" ON "LoyaltyAccrualEntry"("bookingId");

-- CreateIndex
CREATE INDEX "LoyaltyAccrualEntry_type_createdAt_idx" ON "LoyaltyAccrualEntry"("type", "createdAt");

-- CreateIndex
CREATE INDEX "GrowthTouchQuarantine_quarantinedAt_idx" ON "GrowthTouchQuarantine"("quarantinedAt");

-- CreateIndex
CREATE INDEX "PartnershipProgram_status_endsAt_idx" ON "PartnershipProgram"("status", "endsAt");

-- CreateIndex
CREATE INDEX "PartnershipProgram_campaignId_idx" ON "PartnershipProgram"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipProgram_market_key_key" ON "PartnershipProgram"("market", "key");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCode_codeHash_key" ON "PartnershipCode"("codeHash");

-- CreateIndex
CREATE INDEX "PartnershipCode_programId_status_idx" ON "PartnershipCode"("programId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCodeRedemption_lotId_key" ON "PartnershipCodeRedemption"("lotId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCodeRedemption_idempotencyKey_key" ON "PartnershipCodeRedemption"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PartnershipCodeRedemption_programId_createdAt_idx" ON "PartnershipCodeRedemption"("programId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCodeRedemption_programId_subHash_key" ON "PartnershipCodeRedemption"("programId", "subHash");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_ref_key" ON "Lead"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_idempotencyKey_key" ON "Lead"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Lead_status_createdAt_idx" ON "Lead"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_providerType_idx" ON "Lead"("providerType");

-- CreateIndex
CREATE INDEX "Lead_market_idx" ON "Lead"("market");

-- CreateIndex
CREATE INDEX "Lead_mode_idx" ON "Lead"("mode");

-- CreateIndex
CREATE INDEX "Lead_intent_idx" ON "Lead"("intent");

-- CreateIndex
CREATE INDEX "Lead_ownerSub_idx" ON "Lead"("ownerSub");

-- CreateIndex
CREATE INDEX "Lead_phoneHash_idx" ON "Lead"("phoneHash");

-- CreateIndex
CREATE INDEX "Lead_emailHash_idx" ON "Lead"("emailHash");

-- CreateIndex
CREATE INDEX "Lead_isTest_idx" ON "Lead"("isTest");

-- CreateIndex
CREATE INDEX "Lead_createdAt_idx" ON "Lead"("createdAt");

-- CreateIndex
CREATE INDEX "LeadEvent_leadId_createdAt_idx" ON "LeadEvent"("leadId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LeadOnboardingRequest_leadId_key" ON "LeadOnboardingRequest"("leadId");

-- CreateIndex
CREATE INDEX "LeadOnboardingRequest_status_createdAt_idx" ON "LeadOnboardingRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "LeadOnboardingRequest_assigneeSub_idx" ON "LeadOnboardingRequest"("assigneeSub");

-- CreateIndex
CREATE UNIQUE INDEX "LeadEnrolmentReveal_tokenHash_key" ON "LeadEnrolmentReveal"("tokenHash");

-- CreateIndex
CREATE INDEX "LeadEnrolmentReveal_requestId_status_idx" ON "LeadEnrolmentReveal"("requestId", "status");

-- CreateIndex
CREATE INDEX "LeadEnrolmentReveal_expiresAt_idx" ON "LeadEnrolmentReveal"("expiresAt");

-- CreateIndex
CREATE INDEX "WalletCaregiver_ownerSub_status_idx" ON "WalletCaregiver"("ownerSub", "status");

-- CreateIndex
CREATE INDEX "WalletCaregiver_caregiverSub_status_idx" ON "WalletCaregiver"("caregiverSub", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WalletShare_tokenHash_key" ON "WalletShare"("tokenHash");

-- CreateIndex
CREATE INDEX "WalletShare_ownerSub_revokedAt_idx" ON "WalletShare"("ownerSub", "revokedAt");

-- CreateIndex
CREATE INDEX "CustomerSuccessAccount_ownerSub_idx" ON "CustomerSuccessAccount"("ownerSub");

-- CreateIndex
CREATE INDEX "CustomerSuccessAccount_market_idx" ON "CustomerSuccessAccount"("market");

-- CreateIndex
CREATE INDEX "SeoSettingVersion_surface_section_status_idx" ON "SeoSettingVersion"("surface", "section", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SeoSettingVersion_surface_section_version_key" ON "SeoSettingVersion"("surface", "section", "version");

-- CreateIndex
CREATE INDEX "LabPatientMerge_registrationId_survivorPatientId_idx" ON "LabPatientMerge"("registrationId", "survivorPatientId");

-- CreateIndex
CREATE UNIQUE INDEX "LabPatientMerge_registrationId_mergedPatientId_key" ON "LabPatientMerge"("registrationId", "mergedPatientId");

-- CreateIndex
CREATE INDEX "LabResultHold_status_idx" ON "LabResultHold"("status");

-- CreateIndex
CREATE UNIQUE INDEX "LabResultHold_registrationId_reportId_reportVersion_key" ON "LabResultHold"("registrationId", "reportId", "reportVersion");

-- CreateIndex
CREATE UNIQUE INDEX "VerticalBooking_holdRef_key" ON "VerticalBooking"("holdRef");

-- CreateIndex
CREATE INDEX "VerticalBooking_sub_status_idx" ON "VerticalBooking"("sub", "status");

-- CreateIndex
CREATE INDEX "VerticalBooking_product_orgRef_idx" ON "VerticalBooking"("product", "orgRef");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalProcedure_procedureId_key" ON "SurgicalProcedure"("procedureId");

-- CreateIndex
CREATE INDEX "SurgicalProcedure_specialty_publicationStatus_idx" ON "SurgicalProcedure"("specialty", "publicationStatus");

-- CreateIndex
CREATE INDEX "SurgicalCase_market_journeyStatus_idx" ON "SurgicalCase"("market", "journeyStatus");

-- CreateIndex
CREATE INDEX "SurgicalCase_coordinatorRef_idx" ON "SurgicalCase"("coordinatorRef");

-- CreateIndex
CREATE INDEX "SurgicalCase_patientSub_idx" ON "SurgicalCase"("patientSub");

-- CreateIndex
CREATE INDEX "SurgicalCase_orgRef_idx" ON "SurgicalCase"("orgRef");

-- CreateIndex
CREATE INDEX "SurgicalCase_facilityRef_idx" ON "SurgicalCase"("facilityRef");

-- CreateIndex
CREATE INDEX "SurgicalCase_secondOpinionOfCaseId_idx" ON "SurgicalCase"("secondOpinionOfCaseId");

-- CreateIndex
CREATE INDEX "SurgicalPackageTemplate_market_status_idx" ON "SurgicalPackageTemplate"("market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalPackageTemplate_templateId_version_key" ON "SurgicalPackageTemplate"("templateId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalQuotation_quotationId_key" ON "SurgicalQuotation"("quotationId");

-- CreateIndex
CREATE INDEX "SurgicalQuotation_caseId_status_idx" ON "SurgicalQuotation"("caseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalQuotation_caseId_revision_key" ON "SurgicalQuotation"("caseId", "revision");

-- CreateIndex
CREATE INDEX "SurgicalTravelReservation_caseId_kind_idx" ON "SurgicalTravelReservation"("caseId", "kind");

-- CreateIndex
CREATE INDEX "SurgicalTravelReservation_partnerId_status_idx" ON "SurgicalTravelReservation"("partnerId", "status");

-- CreateIndex
CREATE INDEX "SurgicalTravelReservation_resourceKey_status_idx" ON "SurgicalTravelReservation"("resourceKey", "status");

-- CreateIndex
CREATE INDEX "SurgicalActorScope_kind_ref_idx" ON "SurgicalActorScope"("kind", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalActorScope_sub_kind_ref_key" ON "SurgicalActorScope"("sub", "kind", "ref");

-- CreateIndex
CREATE INDEX "SurgicalCaseRepresentative_sub_idx" ON "SurgicalCaseRepresentative"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalCaseRepresentative_caseId_sub_key" ON "SurgicalCaseRepresentative"("caseId", "sub");

-- CreateIndex
CREATE INDEX "SurgicalFacilityHold_facilityRef_resourceKey_status_idx" ON "SurgicalFacilityHold"("facilityRef", "resourceKey", "status");

-- CreateIndex
CREATE INDEX "SurgicalFacilityHold_caseId_status_idx" ON "SurgicalFacilityHold"("caseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalPaymentReceipt_paymentId_key" ON "SurgicalPaymentReceipt"("paymentId");

-- CreateIndex
CREATE INDEX "SurgicalPaymentReceipt_caseId_idx" ON "SurgicalPaymentReceipt"("caseId");

-- CreateIndex
CREATE INDEX "SurgicalEvidenceVersion_recordedBy_idx" ON "SurgicalEvidenceVersion"("recordedBy");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalEvidenceVersion_caseId_version_key" ON "SurgicalEvidenceVersion"("caseId", "version");

-- CreateIndex
CREATE INDEX "SurgicalEvidenceEvent_caseId_version_idx" ON "SurgicalEvidenceEvent"("caseId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalFacilityResource_facilityRef_resourceKey_key" ON "SurgicalFacilityResource"("facilityRef", "resourceKey");

-- CreateIndex
CREATE INDEX "SurgicalPaymentState_caseId_idx" ON "SurgicalPaymentState"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalPaymentEntry_entryKey_key" ON "SurgicalPaymentEntry"("entryKey");

-- CreateIndex
CREATE INDEX "SurgicalPaymentEntry_caseId_idx" ON "SurgicalPaymentEntry"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "ResolutionCase_sourceKey_key" ON "ResolutionCase"("sourceKey");

-- CreateIndex
CREATE INDEX "ResolutionCase_sub_createdAt_idx" ON "ResolutionCase"("sub", "createdAt");

-- CreateIndex
CREATE INDEX "ResolutionCase_lane_status_resolveDueAt_idx" ON "ResolutionCase"("lane", "status", "resolveDueAt");

-- CreateIndex
CREATE INDEX "ResolutionCaseEvent_caseId_createdAt_idx" ON "ResolutionCaseEvent"("caseId", "createdAt");

-- CreateIndex
CREATE INDEX "ResolutionEvidence_caseId_idx" ON "ResolutionEvidence"("caseId");

-- CreateIndex
CREATE INDEX "PatientCareLoop_status_escalateAt_idx" ON "PatientCareLoop"("status", "escalateAt");

-- CreateIndex
CREATE UNIQUE INDEX "PatientCareLoop_sub_kind_sourceId_key" ON "PatientCareLoop"("sub", "kind", "sourceId");

-- CreateIndex
CREATE INDEX "MedicationReminder_sub_active_idx" ON "MedicationReminder"("sub", "active");

-- CreateIndex
CREATE INDEX "TravelAgency_status_market_idx" ON "TravelAgency"("status", "market");

-- CreateIndex
CREATE UNIQUE INDEX "TravelAgency_market_licenceAuthority_licenceNumber_key" ON "TravelAgency"("market", "licenceAuthority", "licenceNumber");

-- CreateIndex
CREATE INDEX "TravelAgencyMember_sub_idx" ON "TravelAgencyMember"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "TravelAgencyMember_agencyId_sub_key" ON "TravelAgencyMember"("agencyId", "sub");

-- CreateIndex
CREATE INDEX "TravelAgreement_agencyId_status_idx" ON "TravelAgreement"("agencyId", "status");

-- CreateIndex
CREATE INDEX "TravelAgreement_counterpartyKind_counterpartyId_status_idx" ON "TravelAgreement"("counterpartyKind", "counterpartyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TravelAgreement_agreementRef_version_key" ON "TravelAgreement"("agreementRef", "version");

-- CreateIndex
CREATE INDEX "SurgicalDirectOffer_procedureId_market_status_idx" ON "SurgicalDirectOffer"("procedureId", "market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalDirectOffer_facilityId_practitionerId_procedureId_key" ON "SurgicalDirectOffer"("facilityId", "practitionerId", "procedureId");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalBookingRequest_caseId_key" ON "SurgicalBookingRequest"("caseId");

-- CreateIndex
CREATE INDEX "SurgicalBookingRequest_facilityId_status_idx" ON "SurgicalBookingRequest"("facilityId", "status");

-- CreateIndex
CREATE INDEX "TravelPackage_procedureId_market_status_idx" ON "TravelPackage"("procedureId", "market", "status");

-- CreateIndex
CREATE INDEX "TravelPackage_agencyId_status_idx" ON "TravelPackage"("agencyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TravelPackage_packageRef_version_key" ON "TravelPackage"("packageRef", "version");

-- CreateIndex
CREATE INDEX "TravelInquiry_agencyId_status_idx" ON "TravelInquiry"("agencyId", "status");

-- CreateIndex
CREATE INDEX "TravelInquiry_patientSub_idx" ON "TravelInquiry"("patientSub");

-- CreateIndex
CREATE INDEX "TravelInquiry_surgicalCaseId_idx" ON "TravelInquiry"("surgicalCaseId");

-- CreateIndex
CREATE INDEX "TravelQuotation_agencyId_status_idx" ON "TravelQuotation"("agencyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TravelQuotation_inquiryId_revision_key" ON "TravelQuotation"("inquiryId", "revision");

-- CreateIndex
CREATE INDEX "TravelLead_agencyId_status_idx" ON "TravelLead"("agencyId", "status");

-- CreateIndex
CREATE INDEX "TravelLead_agencyId_contactKey_idx" ON "TravelLead"("agencyId", "contactKey");

-- CreateIndex
CREATE INDEX "TravelLeadActivity_agencyId_leadId_idx" ON "TravelLeadActivity"("agencyId", "leadId");

-- CreateIndex
CREATE INDEX "TravelLeadActivity_agencyId_kind_doneAt_idx" ON "TravelLeadActivity"("agencyId", "kind", "doneAt");

-- CreateIndex
CREATE INDEX "TravelSupplier_agencyId_kind_idx" ON "TravelSupplier"("agencyId", "kind");

-- CreateIndex
CREATE INDEX "TravelSupplierContract_agencyId_status_idx" ON "TravelSupplierContract"("agencyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TravelSupplierContract_supplierId_version_key" ON "TravelSupplierContract"("supplierId", "version");

-- CreateIndex
CREATE INDEX "TravelTrip_agencyId_status_idx" ON "TravelTrip"("agencyId", "status");

-- CreateIndex
CREATE INDEX "TravelTrip_patientSub_idx" ON "TravelTrip"("patientSub");

-- CreateIndex
CREATE UNIQUE INDEX "TravelTrip_agencyId_reference_key" ON "TravelTrip"("agencyId", "reference");

-- CreateIndex
CREATE INDEX "TravelItineraryItem_tripId_startsAt_idx" ON "TravelItineraryItem"("tripId", "startsAt");

-- CreateIndex
CREATE INDEX "TravelAccommodation_agencyId_tripId_idx" ON "TravelAccommodation"("agencyId", "tripId");

-- CreateIndex
CREATE UNIQUE INDEX "TravelVehicle_agencyId_plate_key" ON "TravelVehicle"("agencyId", "plate");

-- CreateIndex
CREATE INDEX "TravelDriver_agencyId_idx" ON "TravelDriver"("agencyId");

-- CreateIndex
CREATE INDEX "TravelDriver_sub_idx" ON "TravelDriver"("sub");

-- CreateIndex
CREATE INDEX "TravelDispatch_agencyId_startsAt_idx" ON "TravelDispatch"("agencyId", "startsAt");

-- CreateIndex
CREATE INDEX "TravelDispatch_driverId_startsAt_idx" ON "TravelDispatch"("driverId", "startsAt");

-- CreateIndex
CREATE INDEX "TravelDispatch_vehicleId_startsAt_idx" ON "TravelDispatch"("vehicleId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "RaCase_externalRef_key" ON "RaCase"("externalRef");

-- CreateIndex
CREATE INDEX "RaCase_agencyRef_idx" ON "RaCase"("agencyRef");

-- CreateIndex
CREATE INDEX "RaAttribution_source_idx" ON "RaAttribution"("source");

-- CreateIndex
CREATE INDEX "RaAttribution_originatingOrgRef_idx" ON "RaAttribution"("originatingOrgRef");

-- CreateIndex
CREATE UNIQUE INDEX "RaAttribution_caseId_version_key" ON "RaAttribution"("caseId", "version");

-- CreateIndex
CREATE INDEX "RaAttributionCorrection_caseId_state_idx" ON "RaAttributionCorrection"("caseId", "state");

-- CreateIndex
CREATE INDEX "RaAttributionPolicy_market_status_idx" ON "RaAttributionPolicy"("market", "status");

-- CreateIndex
CREATE INDEX "RaAgreement_payerPartyRef_status_idx" ON "RaAgreement"("payerPartyRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RaAgreement_agreementKey_version_key" ON "RaAgreement"("agreementKey", "version");

-- CreateIndex
CREATE UNIQUE INDEX "RaContractSnapshot_caseId_quotationId_agreementKey_key" ON "RaContractSnapshot"("caseId", "quotationId", "agreementKey");

-- CreateIndex
CREATE UNIQUE INDEX "RaEvidence_supersedesId_key" ON "RaEvidence"("supersedesId");

-- CreateIndex
CREATE INDEX "RaEvidence_caseId_category_idx" ON "RaEvidence"("caseId", "category");

-- CreateIndex
CREATE INDEX "RaExistingPatientClaim_caseId_state_idx" ON "RaExistingPatientClaim"("caseId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "RaFee_invoiceRef_key" ON "RaFee"("invoiceRef");

-- CreateIndex
CREATE INDEX "RaFee_payerPartyRef_state_idx" ON "RaFee"("payerPartyRef", "state");

-- CreateIndex
CREATE UNIQUE INDEX "RaFee_caseId_agreementKey_key" ON "RaFee"("caseId", "agreementKey");

-- CreateIndex
CREATE UNIQUE INDEX "RaFeeEvent_entryKey_key" ON "RaFeeEvent"("entryKey");

-- CreateIndex
CREATE INDEX "RaFeeEvent_feeId_idx" ON "RaFeeEvent"("feeId");

-- CreateIndex
CREATE UNIQUE INDEX "RaStatement_partnerRef_fileHash_key" ON "RaStatement"("partnerRef", "fileHash");

-- CreateIndex
CREATE UNIQUE INDEX "RaStatement_partnerRef_periodStart_version_key" ON "RaStatement"("partnerRef", "periodStart", "version");

-- CreateIndex
CREATE INDEX "RaStatementLine_caseId_idx" ON "RaStatementLine"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "RaStatementLine_statementId_lineNo_key" ON "RaStatementLine"("statementId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "RaAlert_fingerprint_key" ON "RaAlert"("fingerprint");

-- CreateIndex
CREATE INDEX "RaAlert_status_severity_idx" ON "RaAlert"("status", "severity");

-- CreateIndex
CREATE INDEX "RaAlert_caseId_idx" ON "RaAlert"("caseId");

-- CreateIndex
CREATE INDEX "RaAlert_partnerRef_idx" ON "RaAlert"("partnerRef");

-- CreateIndex
CREATE INDEX "RaInvestigation_state_idx" ON "RaInvestigation"("state");

-- CreateIndex
CREATE INDEX "RaInvestigation_alertId_idx" ON "RaInvestigation"("alertId");

-- CreateIndex
CREATE INDEX "RaTimeline_subjectKind_subjectId_idx" ON "RaTimeline"("subjectKind", "subjectId");

-- CreateIndex
CREATE INDEX "RaDispute_caseId_state_idx" ON "RaDispute"("caseId", "state");

-- CreateIndex
CREATE INDEX "RaDispute_raisedByOrgRef_idx" ON "RaDispute"("raisedByOrgRef");

-- CreateIndex
CREATE INDEX "RaRemedy_partnerRef_idx" ON "RaRemedy"("partnerRef");

-- CreateIndex
CREATE UNIQUE INDEX "RaCaseCost_orgRef_caseId_kind_sourceRef_key" ON "RaCaseCost"("orgRef", "caseId", "kind", "sourceRef");

-- CreateIndex
CREATE UNIQUE INDEX "RaAction_issueKey_key" ON "RaAction"("issueKey");

-- CreateIndex
CREATE INDEX "RaAction_orgRef_status_idx" ON "RaAction"("orgRef", "status");

-- CreateIndex
CREATE INDEX "TravelShift_agencyId_startsAt_idx" ON "TravelShift"("agencyId", "startsAt");

-- CreateIndex
CREATE INDEX "TravelSupplierBlock_agencyId_supplierId_startsAt_idx" ON "TravelSupplierBlock"("agencyId", "supplierId", "startsAt");

-- CreateIndex
CREATE INDEX "TravelDocumentShare_agencyId_inquiryId_idx" ON "TravelDocumentShare"("agencyId", "inquiryId");

-- CreateIndex
CREATE INDEX "TravelDocumentShare_patientSub_idx" ON "TravelDocumentShare"("patientSub");

-- CreateIndex
CREATE UNIQUE INDEX "TravelPortal_slug_key" ON "TravelPortal"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "TravelApiKey_keyHash_key" ON "TravelApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "TravelApiKey_agencyId_idx" ON "TravelApiKey"("agencyId");

-- CreateIndex
CREATE INDEX "TravelAgreementParty_partyKind_partyId_idx" ON "TravelAgreementParty"("partyKind", "partyId");

-- CreateIndex
CREATE UNIQUE INDEX "TravelAgreementParty_agreementId_partyKind_partyId_key" ON "TravelAgreementParty"("agreementId", "partyKind", "partyId");

-- CreateIndex
CREATE INDEX "RaDirectPayment_caseId_idx" ON "RaDirectPayment"("caseId");

-- CreateIndex
CREATE INDEX "RaDirectPayment_state_idx" ON "RaDirectPayment"("state");

-- CreateIndex
CREATE UNIQUE INDEX "RaDirectPayment_partyRef_reference_key" ON "RaDirectPayment"("partyRef", "reference");

-- CreateIndex
CREATE INDEX "TravelCoordination_tripId_idx" ON "TravelCoordination"("tripId");

-- CreateIndex
CREATE INDEX "TravelCoordination_providerOrgRef_status_idx" ON "TravelCoordination"("providerOrgRef", "status");

-- CreateIndex
CREATE INDEX "TravelCoordination_patientSub_idx" ON "TravelCoordination"("patientSub");

-- CreateIndex
CREATE INDEX "RecordShareGrant_ownerSub_revokedAt_idx" ON "RecordShareGrant"("ownerSub", "revokedAt");

-- CreateIndex
CREATE INDEX "RecordShareGrant_recipientKind_recipientRef_revokedAt_idx" ON "RecordShareGrant"("recipientKind", "recipientRef", "revokedAt");

-- CreateIndex
CREATE INDEX "RecordAccessEvent_ownerSub_person_at_idx" ON "RecordAccessEvent"("ownerSub", "person", "at");

-- CreateIndex
CREATE INDEX "RecordAccessEvent_actorSub_at_idx" ON "RecordAccessEvent"("actorSub", "at");

-- CreateIndex
CREATE INDEX "HandoffEventLog_ref_at_idx" ON "HandoffEventLog"("ref", "at");

-- CreateIndex
CREATE UNIQUE INDEX "HandoffEventLog_ref_eventId_key" ON "HandoffEventLog"("ref", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "ContinuityException_key_key" ON "ContinuityException"("key");

-- CreateIndex
CREATE INDEX "ContinuityException_status_ownerRole_dueAt_idx" ON "ContinuityException"("status", "ownerRole", "dueAt");

-- CreateIndex
CREATE INDEX "ContinuityException_ref_idx" ON "ContinuityException"("ref");

-- CreateIndex
CREATE INDEX "RecallItem_stepState_dueAt_idx" ON "RecallItem"("stepState", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "RecallItem_sub_kind_sourceRef_key" ON "RecallItem"("sub", "kind", "sourceRef");

-- CreateIndex
CREATE INDEX "AvailabilityPolicyVersion_scopeId_status_effectiveFrom_idx" ON "AvailabilityPolicyVersion"("scopeId", "status", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "AvailabilityPolicyVersion_scopeId_version_key" ON "AvailabilityPolicyVersion"("scopeId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "LaunchInterest_withdrawToken_key" ON "LaunchInterest"("withdrawToken");

-- CreateIndex
CREATE INDEX "LaunchInterest_market_service_withdrawnAt_idx" ON "LaunchInterest"("market", "service", "withdrawnAt");

-- CreateIndex
CREATE UNIQUE INDEX "LaunchInterest_market_service_kind_contactHash_key" ON "LaunchInterest"("market", "service", "kind", "contactHash");

-- CreateIndex
CREATE INDEX "WorkflowExecution_tenantId_status_idx" ON "WorkflowExecution"("tenantId", "status");

-- CreateIndex
CREATE INDEX "WorkflowExecution_status_wakeAt_idx" ON "WorkflowExecution"("status", "wakeAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowExecution_tenantId_workflowId_triggerKey_key" ON "WorkflowExecution"("tenantId", "workflowId", "triggerKey");

-- CreateIndex
CREATE INDEX "WorkflowAuditEvent_execId_at_idx" ON "WorkflowAuditEvent"("execId", "at");

-- CreateIndex
CREATE INDEX "WorkflowAuditEvent_tenantId_at_idx" ON "WorkflowAuditEvent"("tenantId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowOpsTask_idempotencyKey_key" ON "WorkflowOpsTask"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WorkflowOpsTask_tenantId_createdAt_idx" ON "WorkflowOpsTask"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_stage_market_updatedAt_idx" ON "GrowthProviderProspect"("stage", "market", "updatedAt");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_ownerSub_stage_idx" ON "GrowthProviderProspect"("ownerSub", "stage");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_linkedOrgRef_idx" ON "GrowthProviderProspect"("linkedOrgRef");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_source_stage_idx" ON "GrowthProviderProspect"("source", "stage");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_importBatchRef_idx" ON "GrowthProviderProspect"("importBatchRef");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_displayName_idx" ON "GrowthProviderProspect"("displayName");

-- CreateIndex
CREATE INDEX "GrowthProviderProspectHistory_prospectId_at_idx" ON "GrowthProviderProspectHistory"("prospectId", "at");

-- CreateIndex
CREATE INDEX "GrowthActivityPolicyVersion_market_status_idx" ON "GrowthActivityPolicyVersion"("market", "status");

-- CreateIndex
CREATE INDEX "GrowthActivityPolicyVersion_status_activatedAt_idx" ON "GrowthActivityPolicyVersion"("status", "activatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthActivityPolicyVersion_market_vertical_version_key" ON "GrowthActivityPolicyVersion"("market", "vertical", "version");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthProviderFollowUpRule_key_key" ON "GrowthProviderFollowUpRule"("key");

-- CreateIndex
CREATE INDEX "GrowthProviderFollowUpRule_enabled_paused_triggerKind_idx" ON "GrowthProviderFollowUpRule"("enabled", "paused", "triggerKind");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthProviderFollowUpRun_idempotencyKey_key" ON "GrowthProviderFollowUpRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "GrowthProviderFollowUpRun_ruleId_status_idx" ON "GrowthProviderFollowUpRun"("ruleId", "status");

-- CreateIndex
CREATE INDEX "GrowthProviderFollowUpRun_targetRef_triggerKind_status_idx" ON "GrowthProviderFollowUpRun"("targetRef", "triggerKind", "status");

-- CreateIndex
CREATE INDEX "GrowthProviderFollowUpRun_status_createdAt_idx" ON "GrowthProviderFollowUpRun"("status", "createdAt");

-- CreateIndex
CREATE INDEX "GrowthProviderFollowUpRun_status_nextRetryAt_idx" ON "GrowthProviderFollowUpRun"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "GrowthProviderFollowUpRun_status_leaseUntil_idx" ON "GrowthProviderFollowUpRun"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "PassportPaymentPlan_patientSub_idx" ON "PassportPaymentPlan"("patientSub");

-- CreateIndex
CREATE INDEX "PassportPaymentPlan_payerSub_idx" ON "PassportPaymentPlan"("payerSub");

-- CreateIndex
CREATE INDEX "PassportPaymentPlan_sellerOrgId_idx" ON "PassportPaymentPlan"("sellerOrgId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportPaymentPlan_sellerOrgId_idempotencyKey_key" ON "PassportPaymentPlan"("sellerOrgId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "PassportPlanInstallment_planId_seq_key" ON "PassportPlanInstallment"("planId", "seq");

-- CreateIndex
CREATE INDEX "PassportCoverage_holderSub_idx" ON "PassportCoverage"("holderSub");

-- CreateIndex
CREATE INDEX "PassportCoverage_dependantId_idx" ON "PassportCoverage"("dependantId");

-- CreateIndex
CREATE INDEX "PassportSupplySnapshot_resourceKey_idx" ON "PassportSupplySnapshot"("resourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "PassportSupplySnapshot_providerId_windowStart_service_key" ON "PassportSupplySnapshot"("providerId", "windowStart", "service");

-- CreateIndex
CREATE UNIQUE INDEX "PassportLaunchScope_scopeKey_key" ON "PassportLaunchScope"("scopeKey");

-- CreateIndex
CREATE INDEX "PassportLaunchScope_country_idx" ON "PassportLaunchScope"("country");

-- CreateIndex
CREATE INDEX "PassportLaunchTransition_scopeId_status_effectiveAt_idx" ON "PassportLaunchTransition"("scopeId", "status", "effectiveAt");

-- CreateIndex
CREATE INDEX "PassportReadinessEvidence_scopeKey_metricId_observedAt_idx" ON "PassportReadinessEvidence"("scopeKey", "metricId", "observedAt");

-- CreateIndex
CREATE INDEX "PassportReadinessRun_scopeKey_evaluatedAt_idx" ON "PassportReadinessRun"("scopeKey", "evaluatedAt");

-- CreateIndex
CREATE INDEX "PassportMarketWaitlist_market_city_status_idx" ON "PassportMarketWaitlist"("market", "city", "status");

-- CreateIndex
CREATE INDEX "PassportMarketWaitlist_ipHash_createdAt_idx" ON "PassportMarketWaitlist"("ipHash", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportMarketWaitlist_market_contactBlind_key" ON "PassportMarketWaitlist"("market", "contactBlind");

-- CreateIndex
CREATE UNIQUE INDEX "PassportWaitlistSuppression_market_contactBlind_key" ON "PassportWaitlistSuppression"("market", "contactBlind");

-- CreateIndex
CREATE UNIQUE INDEX "PassportWaitlistDelivery_campaignId_entryId_key" ON "PassportWaitlistDelivery"("campaignId", "entryId");

-- CreateIndex
CREATE INDEX "PassportGrowthEvent_type_occurredAt_idx" ON "PassportGrowthEvent"("type", "occurredAt");

-- CreateIndex
CREATE INDEX "PassportGrowthEvent_subjectRef_idx" ON "PassportGrowthEvent"("subjectRef");

-- CreateIndex
CREATE UNIQUE INDEX "PassportGrowthEvent_type_dedupeKey_key" ON "PassportGrowthEvent"("type", "dedupeKey");

-- CreateIndex
CREATE INDEX "PassportGrowthCost_occurredAt_idx" ON "PassportGrowthCost"("occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportGrowthScenario_name_key" ON "PassportGrowthScenario"("name");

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

-- CreateIndex
CREATE INDEX "PassportV2QueuedAction_ownerSub_state_idx" ON "PassportV2QueuedAction"("ownerSub", "state");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2QueuedAction_ownerSub_idempotencyKey_key" ON "PassportV2QueuedAction"("ownerSub", "idempotencyKey");

-- CreateIndex
CREATE INDEX "PassportV2OpsCase_queue_state_priority_idx" ON "PassportV2OpsCase"("queue", "state", "priority");

-- CreateIndex
CREATE INDEX "PassportV2OpsCase_market_branchRef_idx" ON "PassportV2OpsCase"("market", "branchRef");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2OpsCase_queue_sourceRef_key" ON "PassportV2OpsCase"("queue", "sourceRef");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2OpsCaseEvent_caseId_seq_key" ON "PassportV2OpsCaseEvent"("caseId", "seq");

-- CreateIndex
CREATE INDEX "PassportV2ExceptionalAccess_caseId_status_idx" ON "PassportV2ExceptionalAccess"("caseId", "status");

-- CreateIndex
CREATE INDEX "PassportV2AcquisitionEvent_occurredAt_stage_idx" ON "PassportV2AcquisitionEvent"("occurredAt", "stage");

-- CreateIndex
CREATE INDEX "PassportV2AcquisitionEvent_facility_stage_idx" ON "PassportV2AcquisitionEvent"("facility", "stage");

-- CreateIndex
CREATE INDEX "PassportV2AcquisitionCost_occurredAt_idx" ON "PassportV2AcquisitionCost"("occurredAt");

-- CreateIndex
CREATE INDEX "PassportV2JoinCode_orgRef_idx" ON "PassportV2JoinCode"("orgRef");

-- CreateIndex
CREATE INDEX "PassportV2ToolkitCounter_orgRef_kind_day_idx" ON "PassportV2ToolkitCounter"("orgRef", "kind", "day");

-- CreateIndex
CREATE INDEX "PassportV2ToolkitSample_orgRef_kind_idx" ON "PassportV2ToolkitSample"("orgRef", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2Referral_orderKey_key" ON "PassportV2Referral"("orderKey");

-- CreateIndex
CREATE INDEX "PassportV2Referral_patientSub_state_idx" ON "PassportV2Referral"("patientSub", "state");

-- CreateIndex
CREATE INDEX "PassportV2Referral_issuerOrgId_state_idx" ON "PassportV2Referral"("issuerOrgId", "state");

-- CreateIndex
CREATE INDEX "PassportV2Referral_currentRecipientOrgId_state_idx" ON "PassportV2Referral"("currentRecipientOrgId", "state");

-- CreateIndex
CREATE INDEX "PassportV2ReferralEvent_referralId_createdAt_idx" ON "PassportV2ReferralEvent"("referralId", "createdAt");

-- CreateIndex
CREATE INDEX "PassportV2ResourceProfile_orgId_idx" ON "PassportV2ResourceProfile"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2HoldGroup_reservationId_key" ON "PassportV2HoldGroup"("reservationId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2Journey_secretHash_key" ON "PassportV2Journey"("secretHash");

-- CreateIndex
CREATE INDEX "PassportV2Journey_state_expiresAt_idx" ON "PassportV2Journey"("state", "expiresAt");

-- CreateIndex
CREATE INDEX "Pv2ServiceConcept_status_idx" ON "Pv2ServiceConcept"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2ServiceConceptVersion_conceptId_version_key" ON "Pv2ServiceConceptVersion"("conceptId", "version");

-- CreateIndex
CREATE INDEX "Pv2ServiceMapping_conceptId_status_idx" ON "Pv2ServiceMapping"("conceptId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2ServiceMapping_orgId_localId_key" ON "Pv2ServiceMapping"("orgId", "localId");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2ServiceEquivalence_conceptA_conceptB_key" ON "Pv2ServiceEquivalence"("conceptA", "conceptB");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2PublicationConsent_practitionerId_facilityId_market_key" ON "Pv2PublicationConsent"("practitionerId", "facilityId", "market");

-- CreateIndex
CREATE INDEX "Pv2AffiliationDispute_affiliationId_status_idx" ON "Pv2AffiliationDispute"("affiliationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2DuplicateCase_primaryId_duplicateId_key" ON "Pv2DuplicateCase"("primaryId", "duplicateId");

-- CreateIndex
CREATE INDEX "Pv2ActingSession_sub_persona_revokedAt_idx" ON "Pv2ActingSession"("sub", "persona", "revokedAt");

-- CreateIndex
CREATE INDEX "Pv2ActingSession_sid_idx" ON "Pv2ActingSession"("sid");

-- CreateIndex
CREATE INDEX "Pv2ProviderTransition_orgId_state_idx" ON "Pv2ProviderTransition"("orgId", "state");

-- CreateIndex
CREATE INDEX "Pv2ProviderTransition_subjectRef_state_idx" ON "Pv2ProviderTransition"("subjectRef", "state");

-- CreateIndex
CREATE INDEX "Pv2TransitionTask_patientSub_state_idx" ON "Pv2TransitionTask"("patientSub", "state");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2TransitionTask_transitionId_kind_ref_key" ON "Pv2TransitionTask"("transitionId", "kind", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2CustodyPlan_transitionId_key" ON "Pv2CustodyPlan"("transitionId");

-- CreateIndex
CREATE INDEX "Pv2G4Audit_domain_subjectKind_subjectId_createdAt_idx" ON "Pv2G4Audit"("domain", "subjectKind", "subjectId", "createdAt");

-- CreateIndex
CREATE INDEX "Pv2G6GeoUnit_market_level_idx" ON "Pv2G6GeoUnit"("market", "level");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6GeoUnit_market_key_key" ON "Pv2G6GeoUnit"("market", "key");

-- CreateIndex
CREATE INDEX "Pv2G6GeoUnitVersion_unitId_validFrom_idx" ON "Pv2G6GeoUnitVersion"("unitId", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6GeoUnitVersion_unitId_version_key" ON "Pv2G6GeoUnitVersion"("unitId", "version");

-- CreateIndex
CREATE INDEX "Pv2G6CoverageZone_market_service_facilityRef_idx" ON "Pv2G6CoverageZone"("market", "service", "facilityRef");

-- CreateIndex
CREATE INDEX "Pv2G6CoverageZoneVersion_zoneId_validFrom_idx" ON "Pv2G6CoverageZoneVersion"("zoneId", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6CoverageZoneVersion_zoneId_version_key" ON "Pv2G6CoverageZoneVersion"("zoneId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6BookingPin_bookingRef_key" ON "Pv2G6BookingPin"("bookingRef");

-- CreateIndex
CREATE INDEX "Pv2G6BookingPin_zoneId_zoneVersion_idx" ON "Pv2G6BookingPin"("zoneId", "zoneVersion");

-- CreateIndex
CREATE INDEX "Pv2G6BookingPin_expiresAt_idx" ON "Pv2G6BookingPin"("expiresAt");

-- CreateIndex
CREATE INDEX "Pv2G6SearchProjection_market_approvalState_idx" ON "Pv2G6SearchProjection"("market", "approvalState");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6SearchProjection_kind_entityId_key" ON "Pv2G6SearchProjection"("kind", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV3LinkIntent_refHash_key" ON "PassportV3LinkIntent"("refHash");

-- CreateIndex
CREATE INDEX "PassportV3LinkIntent_subjectSub_state_idx" ON "PassportV3LinkIntent"("subjectSub", "state");

-- CreateIndex
CREATE INDEX "PassportV3LinkIntent_issuerOrgId_kind_objectRef_idx" ON "PassportV3LinkIntent"("issuerOrgId", "kind", "objectRef");

-- CreateIndex
CREATE INDEX "PassportV3LinkIntent_expiresAt_idx" ON "PassportV3LinkIntent"("expiresAt");

-- CreateIndex
CREATE INDEX "PassportV3NotifyDedupe_createdAt_idx" ON "PassportV3NotifyDedupe"("createdAt");

-- CreateIndex
CREATE INDEX "PassportV3PushBinding_sub_partition_clearedAt_idx" ON "PassportV3PushBinding"("sub", "partition", "clearedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV3PushBinding_deviceTokenId_partition_key" ON "PassportV3PushBinding"("deviceTokenId", "partition");

-- CreateIndex
CREATE INDEX "Pv3G2Subscription_scopeKey_status_idx" ON "Pv3G2Subscription"("scopeKey", "status");

-- CreateIndex
CREATE INDEX "Pv3G2Subscription_sub_idx" ON "Pv3G2Subscription"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "Pv3G2Subscription_sub_scopeKey_key" ON "Pv3G2Subscription"("sub", "scopeKey");

-- CreateIndex
CREATE UNIQUE INDEX "Pv3G2AreaSetting_market_city_district_service_key" ON "Pv3G2AreaSetting"("market", "city", "district", "service");

-- CreateIndex
CREATE INDEX "Pv3G2TestSinkMessage_scopeKey_idx" ON "Pv3G2TestSinkMessage"("scopeKey");

-- CreateIndex
CREATE INDEX "PassportV3AppGrowthEvent_type_occurredAt_idx" ON "PassportV3AppGrowthEvent"("type", "occurredAt");

-- CreateIndex
CREATE INDEX "PassportV3AppGrowthEvent_subjectRef_idx" ON "PassportV3AppGrowthEvent"("subjectRef");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV3AppGrowthEvent_type_dedupeKey_key" ON "PassportV3AppGrowthEvent"("type", "dedupeKey");

-- CreateIndex
CREATE INDEX "PassportV3ConfigVersion_env_status_effectiveAt_idx" ON "PassportV3ConfigVersion"("env", "status", "effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV3ConfigVersion_env_version_key" ON "PassportV3ConfigVersion"("env", "version");

-- CreateIndex
CREATE INDEX "PassportV3Audit_domain_subjectKind_subjectId_createdAt_idx" ON "PassportV3Audit"("domain", "subjectKind", "subjectId", "createdAt");

-- CreateIndex
CREATE INDEX "PassportV3Participation_region_service_state_idx" ON "PassportV3Participation"("region", "service", "state");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV3Participation_accountKey_region_service_key" ON "PassportV3Participation"("accountKey", "region", "service");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV3ReservationSource_bookingRef_key" ON "PassportV3ReservationSource"("bookingRef");

-- CreateIndex
CREATE INDEX "EarlyAccessInvite_inviterRef_createdAt_idx" ON "EarlyAccessInvite"("inviterRef", "createdAt");

-- CreateIndex
CREATE INDEX "EarlyAccessInvite_recipientBlind_status_idx" ON "EarlyAccessInvite"("recipientBlind", "status");

-- CreateIndex
CREATE INDEX "PatientOrganizerItem_sub_status_idx" ON "PatientOrganizerItem"("sub", "status");

-- CreateIndex
CREATE INDEX "PatientOrganizerItem_sub_subjectRef_idx" ON "PatientOrganizerItem"("sub", "subjectRef");

-- CreateIndex
CREATE INDEX "PatientOrganizerItem_sub_contactId_idx" ON "PatientOrganizerItem"("sub", "contactId");

-- CreateIndex
CREATE UNIQUE INDEX "PatientOrganizerItem_sub_clientRequestId_key" ON "PatientOrganizerItem"("sub", "clientRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "PatientOrganizerUpload_sub_clientRequestId_key" ON "PatientOrganizerUpload"("sub", "clientRequestId");

-- CreateIndex
CREATE INDEX "PatientContact_sub_idx" ON "PatientContact"("sub");

-- CreateIndex
CREATE INDEX "PatientContactEvent_contactId_idx" ON "PatientContactEvent"("contactId");

-- CreateIndex
CREATE INDEX "PatientPersonalAppointment_sub_startsAt_idx" ON "PatientPersonalAppointment"("sub", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthMetricEvent_eventId_key" ON "GrowthMetricEvent"("eventId");

-- CreateIndex
CREATE INDEX "GrowthMetricEvent_name_occurredAt_idx" ON "GrowthMetricEvent"("name", "occurredAt");

-- CreateIndex
CREATE INDEX "GrowthMetricEvent_subjectKey_occurredAt_idx" ON "GrowthMetricEvent"("subjectKey", "occurredAt");

-- CreateIndex
CREATE INDEX "PatientExpense_ownerSub_state_occurredOn_idx" ON "PatientExpense"("ownerSub", "state", "occurredOn");

-- CreateIndex
CREATE INDEX "PatientExpense_ownerSub_receiptSha256_idx" ON "PatientExpense"("ownerSub", "receiptSha256");

-- CreateIndex
CREATE INDEX "PatientExpense_ownerSub_installmentGroupId_idx" ON "PatientExpense"("ownerSub", "installmentGroupId");

-- CreateIndex
CREATE INDEX "PatientNoticePreferenceEvent_sub_createdAt_idx" ON "PatientNoticePreferenceEvent"("sub", "createdAt");

-- AddForeignKey
ALTER TABLE "GrowthTouchpoint" ADD CONSTRAINT "GrowthTouchpoint_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "GrowthAcquisitionSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthAttributionDecision" ADD CONSTRAINT "GrowthAttributionDecision_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "GrowthConfigVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignCreative" ADD CONSTRAINT "GrowthCampaignCreative_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignApproval" ADD CONSTRAINT "GrowthCampaignApproval_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignStatusHistory" ADD CONSTRAINT "GrowthCampaignStatusHistory_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignBudgetDaily" ADD CONSTRAINT "GrowthCampaignBudgetDaily_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralRelationship" ADD CONSTRAINT "ReferralRelationship_codeId_fkey" FOREIGN KEY ("codeId") REFERENCES "ReferralCode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralQualificationCheck" ADD CONSTRAINT "ReferralQualificationCheck_relationshipId_fkey" FOREIGN KEY ("relationshipId") REFERENCES "ReferralRelationship"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RewardLedgerEntry" ADD CONSTRAINT "RewardLedgerEntry_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "RewardLot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantTurn" ADD CONSTRAINT "AssistantTurn_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantToolCall" ADD CONSTRAINT "AssistantToolCall_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES "AssistantTurn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantEscalation" ADD CONSTRAINT "AssistantEscalation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConfirmation" ADD CONSTRAINT "AssistantConfirmation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RewardHouseholdMember" ADD CONSTRAINT "RewardHouseholdMember_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "RewardHousehold"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthExperimentExposure" ADD CONSTRAINT "GrowthExperimentExposure_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "GrowthExperiment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthExperimentDaily" ADD CONSTRAINT "GrowthExperimentDaily_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "GrowthExperiment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthExperimentResult" ADD CONSTRAINT "GrowthExperimentResult_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "GrowthExperiment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthExperimentEvent" ADD CONSTRAINT "GrowthExperimentEvent_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "GrowthExperiment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FraudCaseSignal" ADD CONSTRAINT "FraudCaseSignal_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "FraudCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FraudDecisionLog" ADD CONSTRAINT "FraudDecisionLog_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "FraudCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LifecycleJourneyRunLog" ADD CONSTRAINT "LifecycleJourneyRunLog_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "LifecycleJourneyDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorporateCode" ADD CONSTRAINT "CorporateCode_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CorporateAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorporateMember" ADD CONSTRAINT "CorporateMember_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CorporateAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorporateHrBatch" ADD CONSTRAINT "CorporateHrBatch_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CorporateAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorporateHrEntry" ADD CONSTRAINT "CorporateHrEntry_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "CorporateHrBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorporateLeadHistory" ADD CONSTRAINT "CorporateLeadHistory_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "CorporateLead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorporateInvoiceNote" ADD CONSTRAINT "CorporateInvoiceNote_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CorporateAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyAccrualEntry" ADD CONSTRAINT "LoyaltyAccrualEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnershipProgram" ADD CONSTRAINT "PartnershipProgram_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnershipCode" ADD CONSTRAINT "PartnershipCode_programId_fkey" FOREIGN KEY ("programId") REFERENCES "PartnershipProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnershipCodeRedemption" ADD CONSTRAINT "PartnershipCodeRedemption_programId_fkey" FOREIGN KEY ("programId") REFERENCES "PartnershipProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadEvent" ADD CONSTRAINT "LeadEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadOnboardingRequest" ADD CONSTRAINT "LeadOnboardingRequest_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadEnrolmentReveal" ADD CONSTRAINT "LeadEnrolmentReveal_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "LeadOnboardingRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthProviderProspectHistory" ADD CONSTRAINT "GrowthProviderProspectHistory_prospectId_fkey" FOREIGN KEY ("prospectId") REFERENCES "GrowthProviderProspect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthProviderFollowUpRun" ADD CONSTRAINT "GrowthProviderFollowUpRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "GrowthProviderFollowUpRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportPlanInstallment" ADD CONSTRAINT "PassportPlanInstallment_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PassportPaymentPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportLaunchTransition" ADD CONSTRAINT "PassportLaunchTransition_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "PassportLaunchScope"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportWaitlistDelivery" ADD CONSTRAINT "PassportWaitlistDelivery_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "PassportWaitlistCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportReservationSlot" ADD CONSTRAINT "PassportReservationSlot_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "PassportReservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportReservationOverride" ADD CONSTRAINT "PassportReservationOverride_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "PassportReservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportReservationEvent" ADD CONSTRAINT "PassportReservationEvent_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "PassportReservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportServiceRequestEvent" ADD CONSTRAINT "PassportServiceRequestEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PassportServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportV2OpsCaseEvent" ADD CONSTRAINT "PassportV2OpsCaseEvent_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "PassportV2OpsCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportV2ExceptionalAccess" ADD CONSTRAINT "PassportV2ExceptionalAccess_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "PassportV2OpsCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportV2ReferralEvent" ADD CONSTRAINT "PassportV2ReferralEvent_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "PassportV2Referral"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pv2G6GeoUnitVersion" ADD CONSTRAINT "Pv2G6GeoUnitVersion_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Pv2G6GeoUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pv2G6CoverageZoneVersion" ADD CONSTRAINT "Pv2G6CoverageZoneVersion_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "Pv2G6CoverageZone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
