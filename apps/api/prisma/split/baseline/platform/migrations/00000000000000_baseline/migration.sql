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
CREATE TABLE "WebhookReceipt" (
    "eventId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'kiorly',
    "type" TEXT NOT NULL,
    "aggregateId" TEXT,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "error" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "WebhookReceipt_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "InboundEventInbox" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "payloadEnc" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboundEventInbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditChainCheckpoint" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "upToAt" TIMESTAMP(3) NOT NULL,
    "upToId" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "chainHash" TEXT NOT NULL,
    "prevChainHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditChainCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "resourceId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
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
CREATE TABLE "AuthSession" (
    "id" TEXT NOT NULL,
    "sid" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "clientId" TEXT,
    "device" TEXT,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientProfile" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "nameEn" TEXT,
    "nameAr" TEXT,
    "dateOfBirth" TIMESTAMP(3),
    "gender" TEXT,
    "nationalIdEnc" TEXT,
    "nationalIdHash" TEXT,
    "preferredLocale" TEXT NOT NULL DEFAULT 'ar',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "noShowCount" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dependant" (
    "id" TEXT NOT NULL,
    "guardianSub" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "dateOfBirth" TIMESTAMP(3) NOT NULL,
    "gender" TEXT,
    "relationship" TEXT NOT NULL,
    "evidence" TEXT,
    "expiresAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Dependant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "version" TEXT NOT NULL DEFAULT 'TODO_NEEDS_HUMAN_v0',
    "source" TEXT NOT NULL DEFAULT 'app',
    "channel" TEXT,
    "ipHash" TEXT,
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataRequest" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "result" JSONB,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "DataRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentIntent" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT,
    "payLinkToken" TEXT,
    "sub" TEXT,
    "clinicId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "psp" TEXT NOT NULL,
    "pspRef" TEXT,
    "checkoutUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CREATED',
    "refundedMinor" INTEGER NOT NULL DEFAULT 0,
    "feeMinor" INTEGER NOT NULL DEFAULT 0,
    "releasedAt" TIMESTAMP(3),
    "releaseKind" TEXT,
    "payoutId" TEXT,
    "purpose" TEXT NOT NULL DEFAULT 'DEPOSIT',
    "orderRef" TEXT,
    "capturedAt" TIMESTAMP(3),
    "kiorlyNotified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "reviewState" TEXT,
    "reviewReason" TEXT,
    "heldForReviewAt" TIMESTAMP(3),
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rewardMinor" INTEGER NOT NULL DEFAULT 0,
    "rewardPostedMinor" INTEGER NOT NULL DEFAULT 0,
    "sponsoredMinor" INTEGER NOT NULL DEFAULT 0,
    "sponsoredPostedMinor" INTEGER NOT NULL DEFAULT 0,
    "sponsoredVoidedMinor" INTEGER NOT NULL DEFAULT 0,
    "corporateMinor" INTEGER NOT NULL DEFAULT 0,
    "corporatePostedMinor" INTEGER NOT NULL DEFAULT 0,
    "corporateVoidedMinor" INTEGER NOT NULL DEFAULT 0,
    "authorizedAt" TIMESTAMP(3),
    "voidedAt" TIMESTAMP(3),
    "cardFingerprint" TEXT,
    "cardBrand" TEXT,
    "cardLast4" TEXT,
    "threeDsStatus" TEXT,
    "disputeState" TEXT,
    "pspMode" TEXT,
    "lastPolledAt" TIMESTAMP(3),
    "providerAccountId" TEXT,
    "merchantId" TEXT,
    "operatingModel" TEXT,
    "product" TEXT,
    "productRef" TEXT,
    "configVersion" INTEGER,
    "captureMode" TEXT,
    "method" TEXT,
    "idempotencyKey" TEXT,
    "requestHash" TEXT,
    "nextAction" JSONB,

    CONSTRAINT "PaymentIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayLink" (
    "token" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "externalRef" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paymentIntentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayLink_pkey" PRIMARY KEY ("token")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "idempotencyKey" TEXT NOT NULL,
    "pspRefundRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failureCode" TEXT,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerTx" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bookingId" TEXT,
    "paymentId" TEXT,
    "clinicId" TEXT,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerTx_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "txId" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "debitMinor" INTEGER NOT NULL DEFAULT 0,
    "creditMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payout" (
    "id" TEXT NOT NULL,
    "payoutRef" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "commissionDeductedMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "periodKey" TEXT NOT NULL,
    "paymentRefs" JSONB NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failureCode" TEXT,
    "rail" TEXT,
    "railBatchRef" TEXT,
    "railRef" TEXT,
    "beneficiaryRef" TEXT,
    "providerAccountId" TEXT,

    CONSTRAINT "Payout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PspSettlementLine" (
    "id" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "pspRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "feeMinor" INTEGER NOT NULL DEFAULT 0,
    "date" DATE NOT NULL,
    "matched" BOOLEAN NOT NULL DEFAULT false,
    "fileId" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "payoutRef" TEXT,

    CONSTRAINT "PspSettlementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PspSettlementFile" (
    "id" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "totals" JSONB,
    "mode" TEXT NOT NULL DEFAULT 'live',
    "importedBy" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PspSettlementFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentDispute" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "pspDisputeRef" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "reasonCode" TEXT,
    "evidenceDueAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "holds" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT,
    "evidenceSubmittedAt" TIMESTAMP(3),
    "liability" TEXT,
    "providerAccountId" TEXT,

    CONSTRAINT "PaymentDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PspSetting" (
    "psp" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT '*',
    "settings" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PspSetting_pkey" PRIMARY KEY ("psp","market")
);

-- CreateTable
CREATE TABLE "PayMatchSignal" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "pspRef" TEXT NOT NULL,
    "reference" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "payerMasked" TEXT,
    "eventKind" TEXT NOT NULL DEFAULT 'payment.captured',
    "fileId" TEXT,
    "decision" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "targetKind" TEXT,
    "targetId" TEXT,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reasons" JSONB NOT NULL,
    "candidates" JSONB NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayMatchSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayLinkIssue" (
    "id" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "branchId" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "rail" TEXT NOT NULL DEFAULT 'card',
    "qrKind" TEXT NOT NULL DEFAULT 'LINK',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "paymentIntentId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product" TEXT,
    "merchantId" TEXT,
    "method" TEXT,
    "subjectType" TEXT,
    "idempotencyKey" TEXT,
    "tokenEnc" TEXT,
    "payerSub" TEXT,

    CONSTRAINT "PayLinkIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayFraudAssessment" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "organisationId" TEXT,
    "score" INTEGER NOT NULL,
    "band" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "signals" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayFraudAssessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayOrgProviderPref" (
    "organisationId" TEXT NOT NULL,
    "order" JSONB NOT NULL,
    "blocked" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayOrgProviderPref_pkey" PRIMARY KEY ("organisationId")
);

-- CreateTable
CREATE TABLE "PayWebhookInbox" (
    "id" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "paymentRef" TEXT,
    "state" TEXT NOT NULL,
    "result" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failureClass" TEXT,
    "lastError" TEXT,
    "eventEnc" TEXT NOT NULL,
    "rawEnc" TEXT,
    "replays" INTEGER NOT NULL DEFAULT 0,
    "lastReplayBy" TEXT,
    "lastReplayAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayWebhookInbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAttempt" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "operation" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "adapterVersion" TEXT NOT NULL,
    "merchantId" TEXT,
    "configVersion" INTEGER NOT NULL,
    "routingDecisionId" TEXT,
    "environment" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'STARTED',
    "failureClass" TEXT,
    "failureCode" TEXT,
    "providerRef" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayRoutingDecision" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT,
    "mode" TEXT NOT NULL,
    "configVersion" INTEGER NOT NULL,
    "policyLabel" TEXT NOT NULL,
    "ruleId" TEXT,
    "strategy" TEXT NOT NULL,
    "canary" BOOLEAN NOT NULL DEFAULT false,
    "override" BOOLEAN NOT NULL DEFAULT false,
    "chosen" TEXT,
    "ordered" JSONB NOT NULL,
    "candidates" JSONB NOT NULL,
    "shadow" JSONB,
    "context" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayRoutingDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayKillSwitch" (
    "id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "activatedBy" TEXT NOT NULL,
    "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftRequestedBy" TEXT,
    "liftRequestedAt" TIMESTAMP(3),
    "liftedBy" TEXT,
    "liftedAt" TIMESTAMP(3),

    CONSTRAINT "PayKillSwitch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentMethodToken" (
    "id" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "ownerRef" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "providerTokenRef" TEXT NOT NULL,
    "methodFamily" TEXT NOT NULL DEFAULT 'card',
    "dependantId" TEXT,
    "merchantId" TEXT,
    "brand" TEXT,
    "last4" TEXT,
    "expMonth" INTEGER,
    "expYear" INTEGER,
    "mitAllowed" BOOLEAN NOT NULL DEFAULT false,
    "consentRef" TEXT,
    "consentAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,

    CONSTRAINT "PaymentMethodToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "bookingId" TEXT,
    "channel" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "params" JSONB,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "reason" TEXT,
    "scheduledFor" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renderInfo" JSONB,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceToken" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "appVersion" TEXT,
    "locale" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "DeviceToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "sub" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "quietStart" INTEGER,
    "quietEnd" INTEGER,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("sub","channel")
);

-- CreateTable
CREATE TABLE "FlagDefinition" (
    "key" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "class" TEXT NOT NULL,
    "scopes" TEXT[],
    "dependsOn" TEXT[],
    "launchLocked" BOOLEAN NOT NULL DEFAULT false,
    "moneyPath" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "whenOff" TEXT,
    "gateHint" TEXT,
    "gateIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "edition" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagDefinition_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "LaunchGate" (
    "id" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "descriptionAr" TEXT NOT NULL,
    "whyEn" TEXT NOT NULL,
    "whyAr" TEXT NOT NULL,
    "approver" TEXT NOT NULL,
    "requirementEn" TEXT NOT NULL,
    "requirementAr" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LaunchGate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagValue" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "value" TEXT NOT NULL,
    "reason" TEXT,
    "ticket" TEXT,
    "setBy" TEXT,
    "expiresAt" TIMESTAMP(3),
    "startsAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagGateEvidence" (
    "flagKey" TEXT NOT NULL,
    "gateId" TEXT NOT NULL,
    "approver" TEXT NOT NULL,
    "approvedOn" TIMESTAMP(3) NOT NULL,
    "documentUrl" TEXT NOT NULL,
    "approvalTicketId" TEXT,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagGateEvidence_pkey" PRIMARY KEY ("flagKey","gateId")
);

-- CreateTable
CREATE TABLE "ApprovalRecord" (
    "id" TEXT NOT NULL,
    "ticketNo" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "scopeId" TEXT NOT NULL DEFAULT '',
    "market" TEXT,
    "requestedBy" TEXT NOT NULL,
    "approverSub" TEXT NOT NULL,
    "approverName" TEXT NOT NULL,
    "approvedOn" TIMESTAMP(3) NOT NULL,
    "justificationCategory" TEXT NOT NULL,
    "justificationNote" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "expiresAt" TIMESTAMP(3),
    "externalRef" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalAudit" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "ticketNo" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagChangeRequest" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "value" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "ticket" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "requestedBy" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedBy" TEXT,
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "reviewDueAt" TIMESTAMP(3),
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "FlagChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagAudit" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "oldValue" TEXT,
    "newValue" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "ticket" TEXT,
    "expiresAt" TIMESTAMP(3),
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "event" TEXT NOT NULL DEFAULT 'TOGGLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductRegistration" (
    "product" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "secretEnc" TEXT NOT NULL,
    "webhookUrl" TEXT,
    "webhookSecretEnc" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastFetchedVersion" INTEGER NOT NULL DEFAULT 0,
    "lastFetchedAt" TIMESTAMP(3),
    "lastPushedVersion" INTEGER NOT NULL DEFAULT 0,
    "lastPushedAt" TIMESTAMP(3),
    "lastPushError" TEXT,

    CONSTRAINT "ProductRegistration_pkey" PRIMARY KEY ("product")
);

-- CreateTable
CREATE TABLE "OrganisationAttribute" (
    "orgRef" TEXT NOT NULL,
    "releaseCohort" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrganisationAttribute_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "ControlState" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiUsage" (
    "id" TEXT NOT NULL,
    "sub" TEXT,
    "purpose" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "redactions" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageLog" (
    "id" TEXT NOT NULL,
    "messageId" TEXT,
    "channel" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'OUT',
    "mode" TEXT NOT NULL DEFAULT 'mock',
    "sub" TEXT,
    "recipient" TEXT,
    "recipientMasked" TEXT NOT NULL,
    "templateId" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "body" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "providerRef" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "requestedLocale" TEXT,
    "templateVersion" INTEGER,
    "translationVersion" INTEGER,
    "translationReview" TEXT,

    CONSTRAINT "MessageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PolicySetting" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "value" JSONB NOT NULL,
    "note" TEXT,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolicySetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateTable
CREATE TABLE "CommunicationSuppression" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "channel" TEXT NOT NULL,
    "addressHash" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),

    CONSTRAINT "CommunicationSuppression_pkey" PRIMARY KEY ("id")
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
CREATE TABLE "WhatsappContactWindow" (
    "market" TEXT NOT NULL DEFAULT 'EG',
    "addressHash" TEXT NOT NULL,
    "lastInboundAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsappContactWindow_pkey" PRIMARY KEY ("market","addressHash")
);

-- CreateTable
CREATE TABLE "WhatsappTemplate" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "metaName" TEXT NOT NULL,
    "metaTemplateId" TEXT,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "quality" TEXT,
    "reason" TEXT,
    "submittedAt" TIMESTAMP(3),
    "statusAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsappTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessagingChannelState" (
    "channel" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessagingChannelState_pkey" PRIMARY KEY ("channel","key")
);

-- CreateTable
CREATE TABLE "CommissionClaim" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "clinicId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sourceKind" TEXT NOT NULL DEFAULT 'CLINIC_CHARGE',
    "chargeId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "decisionRef" TEXT,
    "policyVersion" TEXT,
    "origin" TEXT NOT NULL DEFAULT '',
    "amountMinor" INTEGER NOT NULL,
    "decisionAmountMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "feeBasisMinor" INTEGER,
    "sponsoredDiscountMinor" INTEGER,
    "basisPolicyVersion" TEXT,
    "chargeStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "attendedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "disputeDeadline" TIMESTAMP(3),
    "disputeStatus" TEXT,
    "lastEventAt" TIMESTAMP(3),
    "collectionStatus" TEXT NOT NULL DEFAULT 'UNCOLLECTED',
    "runId" TEXT,
    "collectedMinor" INTEGER NOT NULL DEFAULT 0,
    "reversedAfterCollection" BOOLEAN NOT NULL DEFAULT false,
    "rateSource" TEXT,
    "ratePolicyId" TEXT,
    "rateSnapshot" JSONB,
    "tender" TEXT,
    "tenderMethod" TEXT,
    "tenderDetail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionPolicy" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "settings" JSONB NOT NULL,
    "note" TEXT,
    "provenance" TEXT,
    "seedVersion" INTEGER,
    "proposedBy" TEXT NOT NULL,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "CommissionPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionRatePolicy" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "scopeRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'RATE',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "spec" JSONB,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "requestedFrom" TIMESTAMP(3),
    "reason" TEXT,
    "provenance" TEXT,
    "seedVersion" INTEGER,
    "proposedBy" TEXT NOT NULL,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "CommissionRatePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionOrgRateLink" (
    "orgRef" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "defaultPolicyId" TEXT,
    "defaultVersion" INTEGER,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastPushedAt" TIMESTAMP(3),
    "lastPushedVersion" TEXT,

    CONSTRAINT "CommissionOrgRateLink_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "CommissionOrgProvider" (
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "provider" TEXT NOT NULL,
    "chosenBy" TEXT NOT NULL,
    "chosenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionOrgProvider_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "CommissionSavedMethod" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "tokenRef" TEXT NOT NULL,
    "brand" TEXT,
    "last4" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "methodTokenId" TEXT,

    CONSTRAINT "CommissionSavedMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionRun" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "periodKey" TEXT NOT NULL,
    "cutoffAt" TIMESTAMP(3) NOT NULL,
    "collectAt" TIMESTAMP(3) NOT NULL,
    "modeRequested" TEXT,
    "mode" TEXT NOT NULL,
    "fallbackReason" TEXT,
    "provider" TEXT,
    "status" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "claimsCount" INTEGER NOT NULL DEFAULT 0,
    "claimsMinor" INTEGER NOT NULL DEFAULT 0,
    "collectedMinor" INTEGER NOT NULL DEFAULT 0,
    "deductedMinor" INTEGER NOT NULL DEFAULT 0,
    "invoicedMinor" INTEGER NOT NULL DEFAULT 0,
    "paidMinor" INTEGER NOT NULL DEFAULT 0,
    "settingsJson" JSONB NOT NULL,
    "invoiceNo" TEXT,
    "invoiceDueAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionAttempt" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT,
    "providerRef" TEXT,
    "payoutRef" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "failureCode" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "scheduledFor" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "executedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionTimeline" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "detail" JSONB,
    "actor" TEXT NOT NULL DEFAULT 'system',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionTimeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionExportAudit" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "view" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "scopeOrg" TEXT,
    "filter" JSONB,
    "rowCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionExportAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceCommissionRule" (
    "id" TEXT NOT NULL,
    "ruleKey" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "bookingSource" TEXT NOT NULL,
    "visitKind" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'MARKET',
    "scopeRef" TEXT,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "percentBps" INTEGER NOT NULL,
    "capMinor" INTEGER,
    "requiresPackageCap" BOOLEAN NOT NULL DEFAULT false,
    "eligibilityNote" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "requestedFrom" TIMESTAMP(3),
    "provenance" TEXT,
    "seedVersion" INTEGER,
    "proposedBy" TEXT NOT NULL,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "MarketplaceCommissionRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceCommissionAccrual" (
    "id" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "bookingSource" TEXT NOT NULL,
    "facilityRef" TEXT,
    "packageRef" TEXT,
    "bookingRef" TEXT,
    "patientFacilityKnown" BOOLEAN NOT NULL DEFAULT false,
    "basisMinor" INTEGER NOT NULL,
    "commissionMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "ruleId" TEXT,
    "ruleVersion" INTEGER,
    "ruleKey" TEXT,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceCommissionAccrual_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemoMarker" (
    "tableName" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "dataClass" TEXT NOT NULL DEFAULT 'DEMO',
    "batch" TEXT NOT NULL DEFAULT 'seed-demo',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DemoMarker_pkey" PRIMARY KEY ("tableName","rowId")
);

-- CreateTable
CREATE TABLE "ReferenceCatalogue" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "licenceCode" TEXT,
    "attributionText" TEXT NOT NULL,
    "exportAllowed" BOOLEAN NOT NULL DEFAULT false,
    "currentSnapshotSeq" INTEGER NOT NULL DEFAULT 0,
    "asOf" DATE,
    "sourceName" TEXT,
    "sourceVersion" TEXT,
    "itemCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReferenceCatalogue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferenceImport" (
    "id" TEXT NOT NULL,
    "catalogueId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "mode" TEXT NOT NULL DEFAULT 'FULL',
    "restoreOfSeq" INTEGER,
    "fileName" TEXT,
    "fileSha256" TEXT,
    "fileBytes" INTEGER,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "sourceName" TEXT NOT NULL,
    "licenceCode" TEXT NOT NULL,
    "licenceEvidenceRef" TEXT NOT NULL,
    "sourceAsOf" DATE NOT NULL,
    "sourceVersion" TEXT,
    "note" TEXT,
    "mapping" JSONB,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "warningCount" INTEGER NOT NULL DEFAULT 0,
    "warningsAcknowledged" BOOLEAN NOT NULL DEFAULT false,
    "distinctValues" JSONB,
    "diffSummary" JSONB,
    "createdBy" TEXT NOT NULL,
    "createdByEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "appliedSnapshotSeq" INTEGER,

    CONSTRAINT "ReferenceImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferenceImportRow" (
    "importId" TEXT NOT NULL,
    "rowNo" INTEGER NOT NULL,
    "itemKey" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "subtitle" TEXT,
    "form" TEXT,
    "groupKey" TEXT,
    "lifecycle" TEXT,
    "sortKey" TEXT NOT NULL,
    "searchText" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "rowHash" TEXT NOT NULL,

    CONSTRAINT "ReferenceImportRow_pkey" PRIMARY KEY ("importId","rowNo")
);

-- CreateTable
CREATE TABLE "ReferenceImportIssue" (
    "id" SERIAL NOT NULL,
    "importId" TEXT NOT NULL,
    "rowNo" INTEGER,
    "severity" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,

    CONSTRAINT "ReferenceImportIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferenceItem" (
    "id" TEXT NOT NULL,
    "catalogueId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "subtitle" TEXT,
    "form" TEXT,
    "groupKey" TEXT,
    "lifecycle" TEXT,
    "sortKey" TEXT NOT NULL,
    "searchText" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "rowHash" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "snapshotSeq" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "sourceName" TEXT NOT NULL,
    "sourceAsOf" DATE NOT NULL,
    "sourceVersion" TEXT,
    "licenceCode" TEXT NOT NULL,

    CONSTRAINT "ReferenceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportTokenIssue" (
    "id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "purpose" TEXT NOT NULL,
    "providerScope" TEXT NOT NULL,
    "sessionSid" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "redeemedByOrgId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ISSUED',

    CONSTRAINT "PassportTokenIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportShareGrant" (
    "id" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "providerOrgId" TEXT NOT NULL,
    "providerProduct" TEXT NOT NULL,
    "providerName" TEXT,
    "fields" TEXT[],
    "purpose" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PassportShareGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportApproval" (
    "id" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "providerOrgId" TEXT NOT NULL,
    "providerProduct" TEXT NOT NULL,
    "providerName" TEXT,
    "purpose" TEXT NOT NULL,
    "requestedFields" TEXT[],
    "jti" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "grantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),

    CONSTRAINT "PassportApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportShareEvent" (
    "id" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "kind" TEXT NOT NULL,
    "grantId" TEXT,
    "approvalId" TEXT,
    "jti" TEXT,
    "providerOrgId" TEXT,
    "providerProduct" TEXT,
    "providerName" TEXT,
    "purpose" TEXT,
    "fields" TEXT[],
    "reasonCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportShareEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelDeadLetter" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RETRY_SCHEDULED',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "lastError" TEXT NOT NULL,
    "provider" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "deadReason" TEXT,
    "decidedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelDeadLetter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderAudit" (
    "id" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "provenance" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "errorCode" TEXT,
    "httpStatus" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT,
    "correlationId" TEXT,
    "vendorRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderIdempotency" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "vendorRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderIdempotency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderWebhookReceipt" (
    "id" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "tenantId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderWebhookReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderHealth" (
    "id" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "lastCheckAt" TIMESTAMP(3) NOT NULL,
    "lastOkAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderHealth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderModeOverride" (
    "id" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "setBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderModeOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderOtp" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "refHash" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "state" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderOtp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Communication" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "branchId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "purpose" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "templateVersion" INTEGER,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "recipientRef" TEXT NOT NULL,
    "recipientKind" TEXT NOT NULL,
    "subjectRef" TEXT,
    "contactEnc" TEXT,
    "contactHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "variablesEnc" TEXT,
    "consentBasis" TEXT NOT NULL,
    "consentRef" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "failureCode" TEXT,
    "plannedChannels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notBefore" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "correlationId" TEXT,
    "finalAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renderInfo" JSONB,

    CONSTRAINT "Communication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationAttempt" (
    "id" TEXT NOT NULL,
    "communicationId" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "provider" TEXT,
    "messageLogId" TEXT,
    "status" TEXT NOT NULL,
    "failureCode" TEXT,
    "units" INTEGER,
    "costMinor" INTEGER,
    "currency" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationDedupe" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "recipientRef" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunicationDedupe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommsNonce" (
    "keyId" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsNonce_pkey" PRIMARY KEY ("keyId","nonce")
);

-- CreateTable
CREATE TABLE "CommsProductConfig" (
    "product" TEXT NOT NULL,
    "callbackUrl" TEXT,
    "callbackSecretEnc" TEXT,
    "allowedIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "orgIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lookupBaseUrl" TEXT,
    "hubKeyId" TEXT,
    "hubKeySecretEnc" TEXT,
    "callbackSecretRef" TEXT,
    "hubKeySecretRef" TEXT,
    "replyRouting" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsProductConfig_pkey" PRIMARY KEY ("product")
);

-- CreateTable
CREATE TABLE "CommsTemplate" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "purposes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "variables" JSONB NOT NULL,
    "required" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "textEn" TEXT NOT NULL,
    "textAr" TEXT NOT NULL,
    "subjectEn" TEXT NOT NULL,
    "subjectAr" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommsSenderProfile" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "emailFromName" TEXT,
    "replyTo" TEXT,
    "smsSenderId" TEXT,
    "whatsappMode" TEXT NOT NULL DEFAULT 'SHARED',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsSenderProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InternalStaffMember" (
    "id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "workEmail" TEXT NOT NULL,
    "passportSub" TEXT,
    "roles" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "onboardedBy" TEXT NOT NULL,
    "onboardedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "offboardedBy" TEXT,
    "offboardedAt" TIMESTAMP(3),
    "offboardReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InternalStaffMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InternalAccessReview" (
    "id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "reviewer" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "note" TEXT,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InternalAccessReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterSupportTicket" (
    "id" TEXT NOT NULL,
    "ref" TEXT,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "organizationId" TEXT,
    "tenantId" TEXT,
    "assigneeSub" TEXT,
    "createdBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "queue" TEXT NOT NULL DEFAULT 'GENERAL',
    "escalationTier" INTEGER NOT NULL DEFAULT 1,
    "escalatedAt" TIMESTAMP(3),
    "firstResponseAt" TIMESTAMP(3),
    "rootCauseCode" TEXT,
    "rootCauseTaxonomyVersion" TEXT,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ControlCenterSupportTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterProductDefect" (
    "id" TEXT NOT NULL,
    "rootCauseCode" TEXT NOT NULL,
    "taxonomyVersion" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "recurrenceCount" INTEGER NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowDays" INTEGER NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterProductDefect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterSupportDefectLink" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "defectId" TEXT NOT NULL,
    "rootCauseCode" TEXT NOT NULL,
    "taxonomyVersion" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "recurrenceCount" INTEGER NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "linkedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlCenterSupportDefectLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsContentDocument" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "publishedVersion" INTEGER,
    "scheduledPublishAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CmsContentDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsContentVersion" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "previewToken" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "validatedAt" TIMESTAMP(3),
    "previewedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "scheduledPublishAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "rolledBackFromVersion" INTEGER,

    CONSTRAINT "CmsContentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsPublishStaging" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "contentKey" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "publishedBy" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,

    CONSTRAINT "CmsPublishStaging_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsPublishRun" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "leaseHolder" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CmsPublishRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsDamAsset" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "folder" TEXT NOT NULL DEFAULT '/',
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "scanStatus" TEXT NOT NULL DEFAULT 'CLEAN',
    "scanSignature" TEXT,
    "scanEngine" TEXT,
    "scanEngineVersion" TEXT,
    "scannedAt" TIMESTAMP(3),
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "ownerSub" TEXT NOT NULL,
    "altTextEn" TEXT,
    "altTextAr" TEXT,
    "title" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "CmsDamAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsDamAssetVersion" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CmsDamAssetVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSuccessTask" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'TASK',
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "escalationLevel" INTEGER NOT NULL DEFAULT 0,
    "escalationReason" TEXT,
    "supportTicketId" TEXT,
    "assigneeSub" TEXT,
    "dueAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "CustomerSuccessTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSuccessLifecycleNote" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reasonCode" TEXT,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "offerExpiresAt" TIMESTAMP(3),
    "followUpTaskId" TEXT,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "CustomerSuccessLifecycleNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterSavedReport" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "columns" TEXT[],
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterSavedReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterReportShare" (
    "id" TEXT NOT NULL,
    "savedReportId" TEXT,
    "scheduleId" TEXT,
    "sharedWithSub" TEXT NOT NULL,
    "sharedBySub" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlCenterReportShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterScheduledReport" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "cron" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "columns" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "generationStatus" TEXT NOT NULL DEFAULT 'IDLE',
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "lastExportId" TEXT,
    "lastFailureCode" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterScheduledReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterExportRequest" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "approverSub" TEXT,
    "approvedAt" TIMESTAMP(3),
    "filters" JSONB NOT NULL,
    "columns" TEXT[],
    "markets" TEXT[],
    "resourceScope" JSONB NOT NULL,
    "artifactId" TEXT,
    "byteLength" INTEGER NOT NULL DEFAULT 0,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    "failureCode" TEXT,
    "retentionUntil" TIMESTAMP(3),
    "scheduleId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterExportRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterJitGrant" (
    "id" TEXT NOT NULL,
    "granteeSub" TEXT NOT NULL,
    "grantedRoles" TEXT[],
    "reason" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "requestedRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requestedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedBy" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "activatedAt" TIMESTAMP(3),
    "ttlMinutes" INTEGER,
    "scopeProduct" TEXT,
    "scopeMarket" TEXT,
    "scopeVertical" TEXT,
    "scopeOrgId" TEXT,
    "staffMemberId" TEXT,
    "ticketRef" TEXT,
    "revokeReason" TEXT,

    CONSTRAINT "ControlCenterJitGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterSeatAssignmentApplyRun" (
    "id" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "mappingsDigest" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'APPLIED',
    "results" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "structuredDigest" TEXT,
    "requestKey" TEXT,
    "deploymentEnv" TEXT,
    "identityRealm" TEXT,
    "provenance" JSONB,
    "revocationStatus" TEXT,
    "revokedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlCenterSeatAssignmentApplyRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterSeatAssignment" (
    "id" TEXT NOT NULL,
    "passportSub" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "countries" TEXT[],
    "verticals" TEXT[],
    "organizations" TEXT[],
    "tenants" TEXT[],
    "resources" TEXT[],
    "permissions" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" TIMESTAMP(3),
    "effectiveUntil" TIMESTAMP(3),
    "env" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "mappingsDigest" TEXT NOT NULL,
    "applyRunId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'mapr_apply',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterSeatAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CareFamilyGrant" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "memberSub" TEXT NOT NULL,
    "memberPhoneMasked" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CareFamilyGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReliabilityFact" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "providerType" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "excuseCode" TEXT,
    "excusedBy" TEXT,
    "excusedAt" TIMESTAMP(3),
    "purpose" TEXT NOT NULL DEFAULT 'BOOKING_PROTECTION',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReliabilityFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReliabilityDispute" (
    "id" TEXT NOT NULL,
    "factId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolutionReason" TEXT,
    "resolvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "ReliabilityDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReliabilityConfig" (
    "market" TEXT NOT NULL,
    "windowBookings" INTEGER NOT NULL DEFAULT 10,
    "windowMonths" INTEGER NOT NULL DEFAULT 12,
    "newPatientMinBookings" INTEGER NOT NULL DEFAULT 3,
    "lateCancelHours" JSONB NOT NULL,
    "depositNoShowThreshold" INTEGER NOT NULL DEFAULT 2,
    "depositAmountMinor" INTEGER NOT NULL DEFAULT 0,
    "badgeMinAttended" INTEGER NOT NULL DEFAULT 5,
    "shareAcrossProviders" BOOLEAN NOT NULL DEFAULT true,
    "wording" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReliabilityConfig_pkey" PRIMARY KEY ("market")
);

-- CreateTable
CREATE TABLE "ReliabilityBadgeGrant" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReliabilityBadgeGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientReliabilityPrefs" (
    "sub" TEXT NOT NULL,
    "badgeConsent" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientReliabilityPrefs_pkey" PRIMARY KEY ("sub")
);

-- CreateTable
CREATE TABLE "ConductReport" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "bookingRef" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "outcome" TEXT,
    "decidedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "ConductReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountSanction" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "reportId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "endsAt" TIMESTAMP(3),
    "appealNote" TEXT,
    "appealedAt" TIMESTAMP(3),
    "appealDecision" TEXT,
    "appealReason" TEXT,
    "decidedBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "AccountSanction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DashboardLayout" (
    "sub" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "layout" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DashboardLayout_pkey" PRIMARY KEY ("sub","dashboardId","context")
);

-- CreateTable
CREATE TABLE "DeviceModel" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "manufacturer" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "firmware" TEXT NOT NULL DEFAULT '',
    "protocol" TEXT NOT NULL,
    "capabilities" TEXT[],
    "configuration" TEXT,
    "knownLimitations" TEXT,
    "productVersions" TEXT[],
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationProfile" (
    "integrationKey" TEXT NOT NULL,
    "ownerRef" TEXT NOT NULL,
    "knownLimitations" TEXT,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationProfile_pkey" PRIMARY KEY ("integrationKey")
);

-- CreateTable
CREATE TABLE "QualificationEvidence" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "note" TEXT,
    "recordedBy" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "QualificationEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityRelationship" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "targetKind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "branchId" TEXT,
    "allBranches" BOOLEAN NOT NULL DEFAULT false,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "permissions" TEXT[],
    "restrictions" JSONB NOT NULL DEFAULT '{}',
    "agreementRef" TEXT,
    "evidenceRef" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validTo" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "requestedBy" TEXT NOT NULL,
    "requestedSide" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "suspendedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityRelationship_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityChangeEvent" (
    "id" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityChangeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityCredential" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "scope" TEXT[],
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "evidenceRef" TEXT NOT NULL,
    "verificationMethod" TEXT,
    "verificationSource" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "submittedBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityAccountClaim" (
    "facilityId" TEXT,
    "confirmedBy" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "intendedSub" TEXT,
    "intendedPhoneHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedBy" TEXT,
    "evidenceRef" TEXT,
    "issuedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityAccountClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MasterOrganizationName" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "legalNameAr" TEXT NOT NULL,
    "replacedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "proposalId" TEXT NOT NULL,

    CONSTRAINT "MasterOrganizationName_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkforceIdentity" (
    "id" TEXT NOT NULL,
    "accountSub" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "mergedIntoId" TEXT,
    "createdBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkforceIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMapping" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "canonicalId" TEXT NOT NULL,
    "originalCanonicalId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "sourceOrgRef" TEXT NOT NULL DEFAULT '',
    "localId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "migrationRunId" TEXT,
    "createdBy" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityDuplicateCandidate" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "aId" TEXT NOT NULL,
    "bId" TEXT NOT NULL,
    "strength" TEXT NOT NULL,
    "reasons" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityDuplicateCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityProposal" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "evidenceRefs" TEXT[],
    "reason" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "proposedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMergeRecord" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "proposalId" TEXT NOT NULL,
    "undoneBy" TEXT,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityMergeRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMigrationRun" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRY_RUN',
    "summary" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityMigrationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMigrationItem" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "sourceOrgRef" TEXT NOT NULL DEFAULT '',
    "localId" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "decision" TEXT NOT NULL,
    "candidateIds" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "IdentityMigrationItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityDispute" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidenceRefs" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openedBy" TEXT NOT NULL,
    "resolvedBy" TEXT,
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "IdentityDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityOrgUnit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "parentId" TEXT,
    "branchId" TEXT,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityOrgUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityNotice" (
    "id" TEXT NOT NULL,
    "recipientKind" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityReviewItem" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityAccountDispute" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "raisedBy" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "decidedBy" TEXT,
    "reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "IdentityAccountDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterGovernedAction" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "targetType" TEXT NOT NULL,
    "targetRef" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "reason" TEXT NOT NULL,
    "requiredApprovals" INTEGER NOT NULL DEFAULT 1,
    "approvals" JSONB NOT NULL DEFAULT '[]',
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decisionNote" TEXT,
    "appliedBy" TEXT,
    "appliedAt" TIMESTAMP(3),
    "result" JSONB,
    "failureCode" TEXT,
    "contentHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterGovernedAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterTrustSafetyCase" (
    "id" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "organizationId" TEXT,
    "tenantId" TEXT,
    "vertical" TEXT,
    "subjectType" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "summary" TEXT NOT NULL,
    "assigneeSub" TEXT,
    "sourceRef" TEXT,
    "governedActionId" TEXT,
    "resolution" TEXT,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "ControlCenterTrustSafetyCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterIncident" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DECLARED',
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "markets" TEXT[] DEFAULT ARRAY['EG']::TEXT[],
    "components" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "commanderSub" TEXT,
    "customerImpact" TEXT,
    "timeline" JSONB NOT NULL DEFAULT '[]',
    "rootCause" TEXT,
    "postmortemRef" TEXT,
    "followUps" JSONB NOT NULL DEFAULT '[]',
    "declaredBy" TEXT NOT NULL,
    "declaredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mitigatedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterComplianceItem" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "framework" TEXT NOT NULL,
    "controlKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerSub" TEXT,
    "dueAt" TIMESTAMP(3),
    "evidenceRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signalKey" TEXT,
    "sourceRef" TEXT,
    "riskAcceptedBy" TEXT,
    "riskAcceptedUntil" TIMESTAMP(3),
    "resolution" TEXT,
    "resolvedBy" TEXT,
    "verifiedBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterComplianceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterCustomRole" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "baseRole" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "governedActionId" TEXT,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterCustomRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterRoleDelegation" (
    "id" TEXT NOT NULL,
    "delegatorSub" TEXT NOT NULL,
    "delegateSub" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "customRoleKey" TEXT,
    "productScope" TEXT NOT NULL,
    "countries" TEXT[] DEFAULT ARRAY['EG']::TEXT[],
    "verticals" TEXT[] DEFAULT ARRAY['*']::TEXT[],
    "organizations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tenants" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveUntil" TIMESTAMP(3) NOT NULL,
    "governedActionId" TEXT,
    "approvedBy" TEXT,
    "revokedBy" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterRoleDelegation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterAccessReviewCampaign" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "dueAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "closedBy" TEXT,
    "closedAt" TIMESTAMP(3),
    "summary" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterAccessReviewCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterAccessReviewItem" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "grantKind" TEXT NOT NULL,
    "grantRef" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "scope" JSONB NOT NULL DEFAULT '{}',
    "decision" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "revokeResult" TEXT,

    CONSTRAINT "ControlCenterAccessReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatusProbe" (
    "id" TEXT NOT NULL,
    "component" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "latencyMs" INTEGER,
    "source" TEXT NOT NULL,
    "measuredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatusProbe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatusEvent" (
    "id" TEXT NOT NULL,
    "component" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "bodyAr" TEXT,
    "bodyEn" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StatusEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportPolicy" (
    "market" TEXT NOT NULL,
    "hoursAr" TEXT,
    "hoursEn" TEXT,
    "firstResponseHours" INTEGER,
    "complaintDays" INTEGER,
    "refundDays" INTEGER,
    "draftBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportPolicy_pkey" PRIMARY KEY ("market")
);

-- CreateTable
CREATE TABLE "GuestSupportTicket" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "contactKind" TEXT NOT NULL,
    "contactEnc" TEXT NOT NULL,
    "contactHash" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerRole" TEXT NOT NULL DEFAULT 'support_agent',
    "ownerSub" TEXT,
    "escalationLevel" INTEGER NOT NULL DEFAULT 0,
    "complaintStatus" TEXT NOT NULL DEFAULT 'NONE',
    "refundStatus" TEXT NOT NULL DEFAULT 'NONE',
    "duplicateOfId" TEXT,
    "firstResponseAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuestSupportTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicSandboxTenant" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tenant" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicSandboxTenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterCostLine" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountMinor" BIGINT,
    "currency" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "sourceClass" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "product" TEXT,
    "environment" TEXT,
    "vendor" TEXT,
    "sourceRef" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PENDING_CHECK',
    "makerSub" TEXT NOT NULL,
    "checkerSub" TEXT,
    "decisionNote" TEXT,
    "contentHash" TEXT,
    "supersedesId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "ControlCenterCostLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterCostEvent" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlCenterCostEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterCostAllocationPolicy" (
    "id" TEXT NOT NULL,
    "policyKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_CHECK',
    "makerSub" TEXT NOT NULL,
    "checkerSub" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "ControlCenterCostAllocationPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContentTranslation" (
    "id" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityKey" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "reviewStatus" TEXT NOT NULL DEFAULT 'MACHINE_DRAFT',
    "lifecycle" TEXT NOT NULL DEFAULT 'DRAFT',
    "origin" TEXT NOT NULL DEFAULT 'EDITOR',
    "sourceRevision" TEXT NOT NULL,
    "sourceLanguage" TEXT NOT NULL DEFAULT 'en',
    "vendorStatus" TEXT,
    "authorSub" TEXT NOT NULL,
    "reviewerSub" TEXT,
    "approverSub" TEXT,
    "note" TEXT,
    "rolledBackFromVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "ContentTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HelpArticleControl" (
    "id" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HelpArticleControl_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterExceptionRecord" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "queueId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerSub" TEXT,
    "slaDueAt" TIMESTAMP(3),
    "caseRef" TEXT,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "acknowledgedBy" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "verificationMethod" TEXT,
    "verificationEvidenceRef" TEXT,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "dismissedBy" TEXT,
    "dismissedAt" TIMESTAMP(3),
    "dismissedUntil" TIMESTAMP(3),
    "dismissalReason" TEXT,
    "opsTaskId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterExceptionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterExceptionEvent" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "note" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlCenterExceptionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterRevenueSnapshot" (
    "id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "subscriptionKey" TEXT NOT NULL,
    "canonicalOrgId" TEXT,
    "vertical" TEXT NOT NULL,
    "market" TEXT,
    "status" TEXT NOT NULL,
    "currency" TEXT,
    "contractedMonthlyMinor" BIGINT,
    "basis" TEXT NOT NULL,
    "sourceAsOf" TIMESTAMP(3) NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlCenterRevenueSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2HubEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL,
    "producer" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "recipientRef" TEXT NOT NULL,
    "entityRef" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "messageClass" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "locale" TEXT,
    "channel" TEXT,
    "reviewBy" TEXT,
    "reviewAction" TEXT,
    "reviewAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2HubEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2HubDelivery" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costNotionalMinor" INTEGER NOT NULL DEFAULT 0,
    "costCentre" TEXT NOT NULL,
    "error" TEXT,

    CONSTRAINT "PassportV2HubDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterProviderRegistryIndex" (
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "productScope" TEXT NOT NULL DEFAULT 'business',
    "product" TEXT,
    "name" TEXT,
    "nameAr" TEXT,
    "canonicalOrgId" TEXT,
    "ownerSub" TEXT,
    "health" TEXT,
    "acquisition" TEXT,
    "onboarding" TEXT,
    "commercialReadiness" TEXT,
    "subscriptionStatus" TEXT,
    "activityStatus" TEXT,
    "marketplace" TEXT,
    "compliance" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterProviderRegistryIndex_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "ControlCenterProviderRegistryIndexState" (
    "id" TEXT NOT NULL,
    "refreshedAt" TIMESTAMP(3) NOT NULL,
    "sourceWatermark" TIMESTAMP(3) NOT NULL,
    "sourceFingerprint" TEXT NOT NULL DEFAULT '',
    "classificationFingerprint" TEXT NOT NULL DEFAULT '',
    "rowCount" INTEGER NOT NULL,

    CONSTRAINT "ControlCenterProviderRegistryIndexState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAuthority" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dependantId" TEXT,
    "grantId" TEXT,
    "ownerSub" TEXT NOT NULL,
    "holderSub" TEXT,
    "holderPhoneMasked" TEXT,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "evidenceRef" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyAuthority_pkey" PRIMARY KEY ("id")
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
CREATE INDEX "InboundEventInbox_orgId_state_idx" ON "InboundEventInbox"("orgId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "InboundEventInbox_consumer_eventId_key" ON "InboundEventInbox"("consumer", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditChainCheckpoint_orgId_seq_key" ON "AuditChainCheckpoint"("orgId", "seq");

-- CreateIndex
CREATE INDEX "AuditLog_resource_resourceId_idx" ON "AuditLog"("resource", "resourceId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "InboxEvent_status_receivedAt_idx" ON "InboxEvent"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "InboxEvent_type_receivedAt_idx" ON "InboxEvent"("type", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboxEvent_consumer_eventId_key" ON "InboxEvent"("consumer", "eventId");

-- CreateIndex
CREATE INDEX "ReplicaRecord_model_updatedAt_idx" ON "ReplicaRecord"("model", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_sid_key" ON "AuthSession"("sid");

-- CreateIndex
CREATE INDEX "AuthSession_sub_idx" ON "AuthSession"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "PatientProfile_sub_key" ON "PatientProfile"("sub");

-- CreateIndex
CREATE INDEX "PatientProfile_nationalIdHash_idx" ON "PatientProfile"("nationalIdHash");

-- CreateIndex
CREATE INDEX "Dependant_guardianSub_idx" ON "Dependant"("guardianSub");

-- CreateIndex
CREATE INDEX "ConsentRecord_sub_purpose_createdAt_idx" ON "ConsentRecord"("sub", "purpose", "createdAt");

-- CreateIndex
CREATE INDEX "ConsentRecord_purpose_channel_createdAt_idx" ON "ConsentRecord"("purpose", "channel", "createdAt");

-- CreateIndex
CREATE INDEX "DataRequest_sub_idx" ON "DataRequest"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_pspRef_key" ON "PaymentIntent"("pspRef");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_idempotencyKey_key" ON "PaymentIntent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PaymentIntent_bookingId_idx" ON "PaymentIntent"("bookingId");

-- CreateIndex
CREATE INDEX "PaymentIntent_clinicId_status_idx" ON "PaymentIntent"("clinicId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_idempotencyKey_key" ON "Refund"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerTx_idempotencyKey_key" ON "LedgerTx"("idempotencyKey");

-- CreateIndex
CREATE INDEX "LedgerEntry_account_idx" ON "LedgerEntry"("account");

-- CreateIndex
CREATE INDEX "LedgerEntry_txId_idx" ON "LedgerEntry"("txId");

-- CreateIndex
CREATE UNIQUE INDEX "Payout_payoutRef_key" ON "Payout"("payoutRef");

-- CreateIndex
CREATE UNIQUE INDEX "Payout_clinicId_periodKey_key" ON "Payout"("clinicId", "periodKey");

-- CreateIndex
CREATE INDEX "PspSettlementLine_fileId_idx" ON "PspSettlementLine"("fileId");

-- CreateIndex
CREATE UNIQUE INDEX "PspSettlementLine_psp_pspRef_kind_key" ON "PspSettlementLine"("psp", "pspRef", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "PspSettlementFile_psp_sha256_key" ON "PspSettlementFile"("psp", "sha256");

-- CreateIndex
CREATE INDEX "PaymentDispute_paymentId_idx" ON "PaymentDispute"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentDispute_state_idx" ON "PaymentDispute"("state");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentDispute_psp_pspDisputeRef_key" ON "PaymentDispute"("psp", "pspDisputeRef");

-- CreateIndex
CREATE UNIQUE INDEX "PayMatchSignal_dedupeKey_key" ON "PayMatchSignal"("dedupeKey");

-- CreateIndex
CREATE INDEX "PayMatchSignal_status_decision_createdAt_idx" ON "PayMatchSignal"("status", "decision", "createdAt");

-- CreateIndex
CREATE INDEX "PayMatchSignal_targetId_idx" ON "PayMatchSignal"("targetId");

-- CreateIndex
CREATE UNIQUE INDEX "PayLinkIssue_idempotencyKey_key" ON "PayLinkIssue"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PayLinkIssue_organisationId_createdAt_idx" ON "PayLinkIssue"("organisationId", "createdAt");

-- CreateIndex
CREATE INDEX "PayLinkIssue_subjectId_idx" ON "PayLinkIssue"("subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "PayFraudAssessment_attemptId_key" ON "PayFraudAssessment"("attemptId");

-- CreateIndex
CREATE INDEX "PayFraudAssessment_status_band_createdAt_idx" ON "PayFraudAssessment"("status", "band", "createdAt");

-- CreateIndex
CREATE INDEX "PayFraudAssessment_accountId_idx" ON "PayFraudAssessment"("accountId");

-- CreateIndex
CREATE INDEX "PayWebhookInbox_state_nextAttemptAt_idx" ON "PayWebhookInbox"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "PayWebhookInbox_paymentRef_idx" ON "PayWebhookInbox"("paymentRef");

-- CreateIndex
CREATE UNIQUE INDEX "PayWebhookInbox_psp_eventId_key" ON "PayWebhookInbox"("psp", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_idempotencyKey_key" ON "PaymentAttempt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PaymentAttempt_state_startedAt_idx" ON "PaymentAttempt"("state", "startedAt");

-- CreateIndex
CREATE INDEX "PaymentAttempt_providerAccountId_startedAt_idx" ON "PaymentAttempt"("providerAccountId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_paymentId_seq_key" ON "PaymentAttempt"("paymentId", "seq");

-- CreateIndex
CREATE INDEX "PayRoutingDecision_paymentId_idx" ON "PayRoutingDecision"("paymentId");

-- CreateIndex
CREATE INDEX "PayRoutingDecision_createdAt_idx" ON "PayRoutingDecision"("createdAt");

-- CreateIndex
CREATE INDEX "PayKillSwitch_target_liftedAt_idx" ON "PayKillSwitch"("target", "liftedAt");

-- CreateIndex
CREATE INDEX "PaymentMethodToken_ownerKind_ownerRef_status_idx" ON "PaymentMethodToken"("ownerKind", "ownerRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentMethodToken_providerAccountId_providerTokenRef_key" ON "PaymentMethodToken"("providerAccountId", "providerTokenRef");

-- CreateIndex
CREATE UNIQUE INDEX "Message_dedupeKey_key" ON "Message"("dedupeKey");

-- CreateIndex
CREATE INDEX "Message_sub_createdAt_idx" ON "Message"("sub", "createdAt");

-- CreateIndex
CREATE INDEX "Message_status_scheduledFor_idx" ON "Message"("status", "scheduledFor");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceToken_token_key" ON "DeviceToken"("token");

-- CreateIndex
CREATE INDEX "DeviceToken_sub_revokedAt_idx" ON "DeviceToken"("sub", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FlagValue_flagKey_scope_scopeId_key" ON "FlagValue"("flagKey", "scope", "scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalRecord_ticketNo_key" ON "ApprovalRecord"("ticketNo");

-- CreateIndex
CREATE INDEX "ApprovalRecord_subjectKey_status_idx" ON "ApprovalRecord"("subjectKey", "status");

-- CreateIndex
CREATE INDEX "ApprovalRecord_approvedOn_idx" ON "ApprovalRecord"("approvedOn");

-- CreateIndex
CREATE INDEX "ApprovalAudit_ticketId_idx" ON "ApprovalAudit"("ticketId");

-- CreateIndex
CREATE INDEX "FlagAudit_flagKey_createdAt_idx" ON "FlagAudit"("flagKey", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProductRegistration_keyId_key" ON "ProductRegistration"("keyId");

-- CreateIndex
CREATE INDEX "OrganisationAttribute_releaseCohort_idx" ON "OrganisationAttribute"("releaseCohort");

-- CreateIndex
CREATE INDEX "AiUsage_sub_createdAt_idx" ON "AiUsage"("sub", "createdAt");

-- CreateIndex
CREATE INDEX "MessageLog_channel_createdAt_idx" ON "MessageLog"("channel", "createdAt");

-- CreateIndex
CREATE INDEX "MessageLog_recipient_createdAt_idx" ON "MessageLog"("recipient", "createdAt");

-- CreateIndex
CREATE INDEX "MessageLog_status_createdAt_idx" ON "MessageLog"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PolicySetting_key_scope_scopeId_key" ON "PolicySetting"("key", "scope", "scopeId");

-- CreateIndex
CREATE INDEX "RateLimitBucket_expiresAt_idx" ON "RateLimitBucket"("expiresAt");

-- CreateIndex
CREATE INDEX "CommunicationSuppression_addressHash_idx" ON "CommunicationSuppression"("addressHash");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationSuppression_market_channel_addressHash_key" ON "CommunicationSuppression"("market", "channel", "addressHash");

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
CREATE UNIQUE INDEX "RefundDestinationChoice_refundId_key" ON "RefundDestinationChoice"("refundId");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_sub_idx" ON "RefundDestinationChoice"("sub");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_bookingId_idx" ON "RefundDestinationChoice"("bookingId");

-- CreateIndex
CREATE INDEX "WhatsappContactWindow_lastInboundAt_idx" ON "WhatsappContactWindow"("lastInboundAt");

-- CreateIndex
CREATE INDEX "WhatsappTemplate_key_language_idx" ON "WhatsappTemplate"("key", "language");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappTemplate_metaName_language_key" ON "WhatsappTemplate"("metaName", "language");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionClaim_chargeId_key" ON "CommissionClaim"("chargeId");

-- CreateIndex
CREATE INDEX "CommissionClaim_orgRef_collectionStatus_chargeStatus_idx" ON "CommissionClaim"("orgRef", "collectionStatus", "chargeStatus");

-- CreateIndex
CREATE INDEX "CommissionClaim_runId_idx" ON "CommissionClaim"("runId");

-- CreateIndex
CREATE INDEX "CommissionClaim_market_createdAt_idx" ON "CommissionClaim"("market", "createdAt");

-- CreateIndex
CREATE INDEX "CommissionPolicy_scope_scopeRef_status_idx" ON "CommissionPolicy"("scope", "scopeRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPolicy_scope_scopeRef_version_key" ON "CommissionPolicy"("scope", "scopeRef", "version");

-- CreateIndex
CREATE INDEX "CommissionRatePolicy_scope_scopeRef_status_effectiveFrom_idx" ON "CommissionRatePolicy"("scope", "scopeRef", "status", "effectiveFrom");

-- CreateIndex
CREATE INDEX "CommissionRatePolicy_product_status_idx" ON "CommissionRatePolicy"("product", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionRatePolicy_scope_scopeRef_version_key" ON "CommissionRatePolicy"("scope", "scopeRef", "version");

-- CreateIndex
CREATE INDEX "CommissionOrgRateLink_product_idx" ON "CommissionOrgRateLink"("product");

-- CreateIndex
CREATE INDEX "CommissionSavedMethod_orgRef_status_idx" ON "CommissionSavedMethod"("orgRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionRun_idempotencyKey_key" ON "CommissionRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommissionRun_status_collectAt_idx" ON "CommissionRun"("status", "collectAt");

-- CreateIndex
CREATE INDEX "CommissionRun_market_createdAt_idx" ON "CommissionRun"("market", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionRun_orgRef_periodKey_key" ON "CommissionRun"("orgRef", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionAttempt_idempotencyKey_key" ON "CommissionAttempt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommissionAttempt_runId_attemptNo_idx" ON "CommissionAttempt"("runId", "attemptNo");

-- CreateIndex
CREATE INDEX "CommissionAttempt_status_scheduledFor_idx" ON "CommissionAttempt"("status", "scheduledFor");

-- CreateIndex
CREATE INDEX "CommissionTimeline_subjectType_subjectId_at_idx" ON "CommissionTimeline"("subjectType", "subjectId", "at");

-- CreateIndex
CREATE INDEX "CommissionTimeline_orgRef_at_idx" ON "CommissionTimeline"("orgRef", "at");

-- CreateIndex
CREATE INDEX "CommissionExportAudit_actor_createdAt_idx" ON "CommissionExportAudit"("actor", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionRule_market_service_status_effectiveFr_idx" ON "MarketplaceCommissionRule"("market", "service", "status", "effectiveFrom");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionRule_scope_scopeRef_status_idx" ON "MarketplaceCommissionRule"("scope", "scopeRef", "status");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionRule_status_proposedAt_idx" ON "MarketplaceCommissionRule"("status", "proposedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceCommissionRule_ruleKey_version_key" ON "MarketplaceCommissionRule"("ruleKey", "version");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionAccrual_facilityRef_createdAt_idx" ON "MarketplaceCommissionAccrual"("facilityRef", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionAccrual_bookingRef_createdAt_idx" ON "MarketplaceCommissionAccrual"("bookingRef", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionAccrual_ruleId_ruleVersion_idx" ON "MarketplaceCommissionAccrual"("ruleId", "ruleVersion");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceCommissionAccrual_eventKey_eventType_key" ON "MarketplaceCommissionAccrual"("eventKey", "eventType");

-- CreateIndex
CREATE INDEX "DemoMarker_dataClass_tableName_idx" ON "DemoMarker"("dataClass", "tableName");

-- CreateIndex
CREATE UNIQUE INDEX "ReferenceCatalogue_kind_key" ON "ReferenceCatalogue"("kind");

-- CreateIndex
CREATE INDEX "ReferenceImport_catalogueId_status_idx" ON "ReferenceImport"("catalogueId", "status");

-- CreateIndex
CREATE INDEX "ReferenceImport_createdAt_idx" ON "ReferenceImport"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReferenceImportRow_importId_itemKey_key" ON "ReferenceImportRow"("importId", "itemKey");

-- CreateIndex
CREATE INDEX "ReferenceImportIssue_importId_severity_idx" ON "ReferenceImportIssue"("importId", "severity");

-- CreateIndex
CREATE INDEX "ReferenceItem_catalogueId_snapshotSeq_idx" ON "ReferenceItem"("catalogueId", "snapshotSeq");

-- CreateIndex
CREATE INDEX "ReferenceItem_importId_idx" ON "ReferenceItem"("importId");

-- CreateIndex
CREATE UNIQUE INDEX "ReferenceItem_catalogueId_itemKey_version_key" ON "ReferenceItem"("catalogueId", "itemKey", "version");

-- CreateIndex
CREATE UNIQUE INDEX "PassportTokenIssue_jti_key" ON "PassportTokenIssue"("jti");

-- CreateIndex
CREATE INDEX "PassportTokenIssue_subjectSub_status_idx" ON "PassportTokenIssue"("subjectSub", "status");

-- CreateIndex
CREATE INDEX "PassportTokenIssue_expiresAt_idx" ON "PassportTokenIssue"("expiresAt");

-- CreateIndex
CREATE INDEX "PassportShareGrant_subjectSub_revokedAt_idx" ON "PassportShareGrant"("subjectSub", "revokedAt");

-- CreateIndex
CREATE INDEX "PassportShareGrant_providerOrgId_providerProduct_subjectSub_idx" ON "PassportShareGrant"("providerOrgId", "providerProduct", "subjectSub");

-- CreateIndex
CREATE INDEX "PassportApproval_subjectSub_status_idx" ON "PassportApproval"("subjectSub", "status");

-- CreateIndex
CREATE INDEX "PassportApproval_providerOrgId_providerProduct_idx" ON "PassportApproval"("providerOrgId", "providerProduct");

-- CreateIndex
CREATE INDEX "PassportShareEvent_subjectSub_createdAt_idx" ON "PassportShareEvent"("subjectSub", "createdAt");

-- CreateIndex
CREATE INDEX "ChannelDeadLetter_status_nextAttemptAt_idx" ON "ChannelDeadLetter"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelDeadLetter_messageId_channel_key" ON "ChannelDeadLetter"("messageId", "channel");

-- CreateIndex
CREATE INDEX "ProviderAudit_family_adapterId_createdAt_idx" ON "ProviderAudit"("family", "adapterId", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderAudit_tenantId_createdAt_idx" ON "ProviderAudit"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderIdempotency_tenantId_family_adapterId_keyHash_key" ON "ProviderIdempotency"("tenantId", "family", "adapterId", "keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderWebhookReceipt_family_adapterId_eventHash_key" ON "ProviderWebhookReceipt"("family", "adapterId", "eventHash");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderHealth_family_adapterId_environment_key" ON "ProviderHealth"("family", "adapterId", "environment");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderModeOverride_family_environment_key" ON "ProviderModeOverride"("family", "environment");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOtp_tenantId_refHash_key" ON "ProviderOtp"("tenantId", "refHash");

-- CreateIndex
CREATE INDEX "Communication_state_notBefore_idx" ON "Communication"("state", "notBefore");

-- CreateIndex
CREATE INDEX "Communication_orgId_createdAt_idx" ON "Communication"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "Communication_contactHashes_idx" ON "Communication" USING GIN ("contactHashes");

-- CreateIndex
CREATE UNIQUE INDEX "Communication_product_orgId_idempotencyKey_key" ON "Communication"("product", "orgId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "CommunicationAttempt_communicationId_idx" ON "CommunicationAttempt"("communicationId");

-- CreateIndex
CREATE INDEX "CommunicationAttempt_messageLogId_idx" ON "CommunicationAttempt"("messageLogId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationDedupe_orgId_recipientRef_purpose_key_key" ON "CommunicationDedupe"("orgId", "recipientRef", "purpose", "key");

-- CreateIndex
CREATE INDEX "CommsNonce_seenAt_idx" ON "CommsNonce"("seenAt");

-- CreateIndex
CREATE INDEX "CommsTemplate_key_status_idx" ON "CommsTemplate"("key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommsTemplate_key_version_key" ON "CommsTemplate"("key", "version");

-- CreateIndex
CREATE INDEX "CommsSenderProfile_orgId_market_status_idx" ON "CommsSenderProfile"("orgId", "market", "status");

-- CreateIndex
CREATE INDEX "InternalStaffMember_brand_status_idx" ON "InternalStaffMember"("brand", "status");

-- CreateIndex
CREATE UNIQUE INDEX "InternalStaffMember_brand_workEmail_key" ON "InternalStaffMember"("brand", "workEmail");

-- CreateIndex
CREATE INDEX "InternalAccessReview_brand_createdAt_idx" ON "InternalAccessReview"("brand", "createdAt");

-- CreateIndex
CREATE INDEX "ControlCenterSupportTicket_status_updatedAt_idx" ON "ControlCenterSupportTicket"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "ControlCenterSupportTicket_market_status_idx" ON "ControlCenterSupportTicket"("market", "status");

-- CreateIndex
CREATE INDEX "ControlCenterSupportTicket_productScope_market_status_idx" ON "ControlCenterSupportTicket"("productScope", "market", "status");

-- CreateIndex
CREATE INDEX "ControlCenterSupportTicket_queue_status_idx" ON "ControlCenterSupportTicket"("queue", "status");

-- CreateIndex
CREATE INDEX "CCSupportTicket_rootCause_group_idx" ON "ControlCenterSupportTicket"("rootCauseCode", "rootCauseTaxonomyVersion", "productScope", "market", "createdAt");

-- CreateIndex
CREATE INDEX "ControlCenterProductDefect_productScope_market_status_idx" ON "ControlCenterProductDefect"("productScope", "market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CCProductDefect_rootCause_group_key" ON "ControlCenterProductDefect"("rootCauseCode", "taxonomyVersion", "productScope", "market");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterSupportDefectLink_ticketId_key" ON "ControlCenterSupportDefectLink"("ticketId");

-- CreateIndex
CREATE INDEX "ControlCenterSupportDefectLink_defectId_idx" ON "ControlCenterSupportDefectLink"("defectId");

-- CreateIndex
CREATE INDEX "CCSupportDefectLink_rootCause_group_idx" ON "ControlCenterSupportDefectLink"("rootCauseCode", "taxonomyVersion", "productScope", "market");

-- CreateIndex
CREATE INDEX "CmsContentDocument_status_updatedAt_idx" ON "CmsContentDocument"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "CmsContentDocument_surface_type_idx" ON "CmsContentDocument"("surface", "type");

-- CreateIndex
CREATE UNIQUE INDEX "CmsContentDocument_type_slug_market_key" ON "CmsContentDocument"("type", "slug", "market");

-- CreateIndex
CREATE INDEX "CmsContentVersion_documentId_status_idx" ON "CmsContentVersion"("documentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CmsContentVersion_documentId_version_key" ON "CmsContentVersion"("documentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "CmsPublishStaging_contentKey_key" ON "CmsPublishStaging"("contentKey");

-- CreateIndex
CREATE INDEX "CmsPublishStaging_surface_market_type_idx" ON "CmsPublishStaging"("surface", "market", "type");

-- CreateIndex
CREATE INDEX "CmsPublishStaging_documentId_version_idx" ON "CmsPublishStaging"("documentId", "version");

-- CreateIndex
CREATE INDEX "CmsPublishStaging_expiresAt_idx" ON "CmsPublishStaging"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CmsPublishRun_idempotencyKey_key" ON "CmsPublishRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CmsPublishRun_status_updatedAt_idx" ON "CmsPublishRun"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "CmsPublishRun_documentId_version_idx" ON "CmsPublishRun"("documentId", "version");

-- CreateIndex
CREATE INDEX "CmsDamAsset_product_market_status_updatedAt_idx" ON "CmsDamAsset"("product", "market", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "CmsDamAsset_folder_product_idx" ON "CmsDamAsset"("folder", "product");

-- CreateIndex
CREATE INDEX "CmsDamAsset_ownerSub_idx" ON "CmsDamAsset"("ownerSub");

-- CreateIndex
CREATE INDEX "CmsDamAsset_sha256_idx" ON "CmsDamAsset"("sha256");

-- CreateIndex
CREATE INDEX "CmsDamAsset_scanStatus_status_idx" ON "CmsDamAsset"("scanStatus", "status");

-- CreateIndex
CREATE INDEX "CmsDamAssetVersion_assetId_createdAt_idx" ON "CmsDamAssetVersion"("assetId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CmsDamAssetVersion_assetId_version_key" ON "CmsDamAssetVersion"("assetId", "version");

-- CreateIndex
CREATE INDEX "CustomerSuccessTask_orgRef_status_idx" ON "CustomerSuccessTask"("orgRef", "status");

-- CreateIndex
CREATE INDEX "CustomerSuccessTask_status_dueAt_idx" ON "CustomerSuccessTask"("status", "dueAt");

-- CreateIndex
CREATE INDEX "CustomerSuccessTask_assigneeSub_status_idx" ON "CustomerSuccessTask"("assigneeSub", "status");

-- CreateIndex
CREATE INDEX "CustomerSuccessTask_market_kind_status_idx" ON "CustomerSuccessTask"("market", "kind", "status");

-- CreateIndex
CREATE INDEX "CustomerSuccessLifecycleNote_orgRef_kind_status_idx" ON "CustomerSuccessLifecycleNote"("orgRef", "kind", "status");

-- CreateIndex
CREATE INDEX "CustomerSuccessLifecycleNote_market_kind_status_idx" ON "CustomerSuccessLifecycleNote"("market", "kind", "status");

-- CreateIndex
CREATE INDEX "CustomerSuccessLifecycleNote_status_offerExpiresAt_idx" ON "CustomerSuccessLifecycleNote"("status", "offerExpiresAt");

-- CreateIndex
CREATE INDEX "ControlCenterSavedReport_ownerSub_idx" ON "ControlCenterSavedReport"("ownerSub");

-- CreateIndex
CREATE INDEX "ControlCenterSavedReport_domain_idx" ON "ControlCenterSavedReport"("domain");

-- CreateIndex
CREATE INDEX "ControlCenterReportShare_sharedWithSub_idx" ON "ControlCenterReportShare"("sharedWithSub");

-- CreateIndex
CREATE INDEX "ControlCenterReportShare_savedReportId_idx" ON "ControlCenterReportShare"("savedReportId");

-- CreateIndex
CREATE INDEX "ControlCenterReportShare_scheduleId_idx" ON "ControlCenterReportShare"("scheduleId");

-- CreateIndex
CREATE INDEX "ControlCenterScheduledReport_ownerSub_status_idx" ON "ControlCenterScheduledReport"("ownerSub", "status");

-- CreateIndex
CREATE INDEX "ControlCenterScheduledReport_status_nextRunAt_idx" ON "ControlCenterScheduledReport"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "ControlCenterExportRequest_actorSub_status_idx" ON "ControlCenterExportRequest"("actorSub", "status");

-- CreateIndex
CREATE INDEX "ControlCenterExportRequest_status_createdAt_idx" ON "ControlCenterExportRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ControlCenterExportRequest_artifactId_idx" ON "ControlCenterExportRequest"("artifactId");

-- CreateIndex
CREATE INDEX "ControlCenterExportRequest_domain_idx" ON "ControlCenterExportRequest"("domain");

-- CreateIndex
CREATE INDEX "ControlCenterJitGrant_granteeSub_expiresAt_idx" ON "ControlCenterJitGrant"("granteeSub", "expiresAt");

-- CreateIndex
CREATE INDEX "ControlCenterJitGrant_status_createdAt_idx" ON "ControlCenterJitGrant"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterSeatAssignmentApplyRun_approvalId_key" ON "ControlCenterSeatAssignmentApplyRun"("approvalId");

-- CreateIndex
CREATE INDEX "ControlCenterSeatAssignmentApplyRun_createdAt_idx" ON "ControlCenterSeatAssignmentApplyRun"("createdAt");

-- CreateIndex
CREATE INDEX "ControlCenterSeatAssignmentApplyRun_revocationStatus_idx" ON "ControlCenterSeatAssignmentApplyRun"("revocationStatus");

-- CreateIndex
CREATE INDEX "ControlCenterSeatAssignment_passportSub_status_idx" ON "ControlCenterSeatAssignment"("passportSub", "status");

-- CreateIndex
CREATE INDEX "ControlCenterSeatAssignment_approvalId_idx" ON "ControlCenterSeatAssignment"("approvalId");

-- CreateIndex
CREATE INDEX "ControlCenterSeatAssignment_applyRunId_idx" ON "ControlCenterSeatAssignment"("applyRunId");

-- CreateIndex
CREATE INDEX "CareFamilyGrant_ownerSub_status_idx" ON "CareFamilyGrant"("ownerSub", "status");

-- CreateIndex
CREATE INDEX "CareFamilyGrant_memberSub_status_idx" ON "CareFamilyGrant"("memberSub", "status");

-- CreateIndex
CREATE INDEX "ReliabilityFact_sub_occurredAt_idx" ON "ReliabilityFact"("sub", "occurredAt");

-- CreateIndex
CREATE INDEX "ReliabilityFact_providerKey_sub_idx" ON "ReliabilityFact"("providerKey", "sub");

-- CreateIndex
CREATE INDEX "ReliabilityFact_expiresAt_idx" ON "ReliabilityFact"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReliabilityFact_sourceType_sourceRef_kind_key" ON "ReliabilityFact"("sourceType", "sourceRef", "kind");

-- CreateIndex
CREATE INDEX "ReliabilityDispute_status_createdAt_idx" ON "ReliabilityDispute"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ReliabilityDispute_factId_idx" ON "ReliabilityDispute"("factId");

-- CreateIndex
CREATE INDEX "ReliabilityDispute_sub_idx" ON "ReliabilityDispute"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "ReliabilityBadgeGrant_sub_providerKey_key" ON "ReliabilityBadgeGrant"("sub", "providerKey");

-- CreateIndex
CREATE INDEX "ConductReport_status_createdAt_idx" ON "ConductReport"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ConductReport_sub_idx" ON "ConductReport"("sub");

-- CreateIndex
CREATE INDEX "AccountSanction_sub_status_idx" ON "AccountSanction"("sub", "status");

-- CreateIndex
CREATE INDEX "AccountSanction_status_idx" ON "AccountSanction"("status");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceModel_manufacturer_model_firmware_key" ON "DeviceModel"("manufacturer", "model", "firmware");

-- CreateIndex
CREATE INDEX "QualificationEvidence_subjectKind_subjectRef_idx" ON "QualificationEvidence"("subjectKind", "subjectRef");

-- CreateIndex
CREATE INDEX "IdentityRelationship_sourceKind_sourceId_status_idx" ON "IdentityRelationship"("sourceKind", "sourceId", "status");

-- CreateIndex
CREATE INDEX "IdentityRelationship_targetKind_targetId_status_idx" ON "IdentityRelationship"("targetKind", "targetId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityChangeEvent_subjectType_subjectId_version_key" ON "IdentityChangeEvent"("subjectType", "subjectId", "version");

-- CreateIndex
CREATE INDEX "IdentityCredential_subjectKind_subjectId_idx" ON "IdentityCredential"("subjectKind", "subjectId");

-- CreateIndex
CREATE INDEX "IdentityCredential_type_issuer_number_market_idx" ON "IdentityCredential"("type", "issuer", "number", "market");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityAccountClaim_tokenHash_key" ON "IdentityAccountClaim"("tokenHash");

-- CreateIndex
CREATE INDEX "IdentityAccountClaim_practitionerId_status_idx" ON "IdentityAccountClaim"("practitionerId", "status");

-- CreateIndex
CREATE INDEX "MasterOrganizationName_organizationId_idx" ON "MasterOrganizationName"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkforceIdentity_accountSub_key" ON "WorkforceIdentity"("accountSub");

-- CreateIndex
CREATE INDEX "IdentityMapping_entityType_canonicalId_idx" ON "IdentityMapping"("entityType", "canonicalId");

-- CreateIndex
CREATE INDEX "IdentityMapping_product_localId_idx" ON "IdentityMapping"("product", "localId");

-- CreateIndex
CREATE INDEX "IdentityDuplicateCandidate_status_entityType_idx" ON "IdentityDuplicateCandidate"("status", "entityType");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityDuplicateCandidate_entityType_aId_bId_key" ON "IdentityDuplicateCandidate"("entityType", "aId", "bId");

-- CreateIndex
CREATE INDEX "IdentityProposal_status_entityType_idx" ON "IdentityProposal"("status", "entityType");

-- CreateIndex
CREATE INDEX "IdentityMergeRecord_entityType_sourceId_idx" ON "IdentityMergeRecord"("entityType", "sourceId");

-- CreateIndex
CREATE INDEX "IdentityMergeRecord_entityType_targetId_idx" ON "IdentityMergeRecord"("entityType", "targetId");

-- CreateIndex
CREATE INDEX "IdentityMigrationItem_runId_decision_idx" ON "IdentityMigrationItem"("runId", "decision");

-- CreateIndex
CREATE INDEX "IdentityDispute_status_entityType_idx" ON "IdentityDispute"("status", "entityType");

-- CreateIndex
CREATE INDEX "IdentityDispute_entityType_entityId_idx" ON "IdentityDispute"("entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityOrgUnit_organizationId_kind_code_key" ON "IdentityOrgUnit"("organizationId", "kind", "code");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityNotice_dedupeKey_key" ON "IdentityNotice"("dedupeKey");

-- CreateIndex
CREATE INDEX "IdentityNotice_recipientKind_recipientId_createdAt_idx" ON "IdentityNotice"("recipientKind", "recipientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityReviewItem_dedupeKey_key" ON "IdentityReviewItem"("dedupeKey");

-- CreateIndex
CREATE INDEX "IdentityReviewItem_status_createdAt_idx" ON "IdentityReviewItem"("status", "createdAt");

-- CreateIndex
CREATE INDEX "IdentityAccountDispute_status_createdAt_idx" ON "IdentityAccountDispute"("status", "createdAt");

-- CreateIndex
CREATE INDEX "IdentityAccountDispute_practitionerId_idx" ON "IdentityAccountDispute"("practitionerId");

-- CreateIndex
CREATE INDEX "ControlCenterGovernedAction_status_domain_idx" ON "ControlCenterGovernedAction"("status", "domain");

-- CreateIndex
CREATE INDEX "ControlCenterGovernedAction_targetType_targetRef_idx" ON "ControlCenterGovernedAction"("targetType", "targetRef");

-- CreateIndex
CREATE INDEX "ControlCenterGovernedAction_requestedBy_createdAt_idx" ON "ControlCenterGovernedAction"("requestedBy", "createdAt");

-- CreateIndex
CREATE INDEX "ControlCenterTrustSafetyCase_productScope_market_status_idx" ON "ControlCenterTrustSafetyCase"("productScope", "market", "status");

-- CreateIndex
CREATE INDEX "ControlCenterTrustSafetyCase_subjectType_subjectRef_idx" ON "ControlCenterTrustSafetyCase"("subjectType", "subjectRef");

-- CreateIndex
CREATE INDEX "ControlCenterIncident_status_severity_idx" ON "ControlCenterIncident"("status", "severity");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterComplianceItem_signalKey_key" ON "ControlCenterComplianceItem"("signalKey");

-- CreateIndex
CREATE INDEX "ControlCenterComplianceItem_status_framework_idx" ON "ControlCenterComplianceItem"("status", "framework");

-- CreateIndex
CREATE INDEX "ControlCenterComplianceItem_market_status_idx" ON "ControlCenterComplianceItem"("market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterCustomRole_key_key" ON "ControlCenterCustomRole"("key");

-- CreateIndex
CREATE INDEX "ControlCenterRoleDelegation_delegateSub_status_idx" ON "ControlCenterRoleDelegation"("delegateSub", "status");

-- CreateIndex
CREATE INDEX "ControlCenterRoleDelegation_status_effectiveUntil_idx" ON "ControlCenterRoleDelegation"("status", "effectiveUntil");

-- CreateIndex
CREATE INDEX "ControlCenterAccessReviewItem_campaignId_decision_idx" ON "ControlCenterAccessReviewItem"("campaignId", "decision");

-- CreateIndex
CREATE INDEX "StatusProbe_component_measuredAt_idx" ON "StatusProbe"("component", "measuredAt");

-- CreateIndex
CREATE INDEX "StatusEvent_component_startsAt_idx" ON "StatusEvent"("component", "startsAt");

-- CreateIndex
CREATE INDEX "StatusEvent_published_startsAt_idx" ON "StatusEvent"("published", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "GuestSupportTicket_ref_key" ON "GuestSupportTicket"("ref");

-- CreateIndex
CREATE INDEX "GuestSupportTicket_contactHash_category_status_idx" ON "GuestSupportTicket"("contactHash", "category", "status");

-- CreateIndex
CREATE INDEX "GuestSupportTicket_status_createdAt_idx" ON "GuestSupportTicket"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PublicSandboxTenant_tokenHash_key" ON "PublicSandboxTenant"("tokenHash");

-- CreateIndex
CREATE INDEX "PublicSandboxTenant_expiresAt_idx" ON "PublicSandboxTenant"("expiresAt");

-- CreateIndex
CREATE INDEX "ControlCenterCostLine_period_currency_status_idx" ON "ControlCenterCostLine"("period", "currency", "status");

-- CreateIndex
CREATE INDEX "ControlCenterCostLine_supersedesId_idx" ON "ControlCenterCostLine"("supersedesId");

-- CreateIndex
CREATE INDEX "ControlCenterCostEvent_subjectKind_subjectId_at_idx" ON "ControlCenterCostEvent"("subjectKind", "subjectId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterCostAllocationPolicy_policyKey_version_key" ON "ControlCenterCostAllocationPolicy"("policyKey", "version");

-- CreateIndex
CREATE INDEX "ContentTranslation_entity_entityKey_language_lifecycle_idx" ON "ContentTranslation"("entity", "entityKey", "language", "lifecycle");

-- CreateIndex
CREATE INDEX "ContentTranslation_lifecycle_entity_idx" ON "ContentTranslation"("lifecycle", "entity");

-- CreateIndex
CREATE UNIQUE INDEX "ContentTranslation_entity_entityKey_field_language_version_key" ON "ContentTranslation"("entity", "entityKey", "field", "language", "version");

-- CreateIndex
CREATE INDEX "HelpArticleControl_articleId_createdAt_idx" ON "HelpArticleControl"("articleId", "createdAt");

-- CreateIndex
CREATE INDEX "ControlCenterExceptionRecord_dedupeKey_state_idx" ON "ControlCenterExceptionRecord"("dedupeKey", "state");

-- CreateIndex
CREATE INDEX "ControlCenterExceptionRecord_state_severity_idx" ON "ControlCenterExceptionRecord"("state", "severity");

-- CreateIndex
CREATE INDEX "ControlCenterExceptionEvent_recordId_at_idx" ON "ControlCenterExceptionEvent"("recordId", "at");

-- CreateIndex
CREATE INDEX "ControlCenterRevenueSnapshot_canonicalOrgId_period_idx" ON "ControlCenterRevenueSnapshot"("canonicalOrgId", "period");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterRevenueSnapshot_period_subscriptionKey_key" ON "ControlCenterRevenueSnapshot"("period", "subscriptionKey");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2HubEvent_dedupeKey_key" ON "PassportV2HubEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "PassportV2HubEvent_status_nextAttemptAt_idx" ON "PassportV2HubEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "PassportV2HubEvent_orgRef_type_recipientRef_entityRef_idx" ON "PassportV2HubEvent"("orgRef", "type", "recipientRef", "entityRef");

-- CreateIndex
CREATE INDEX "PassportV2HubEvent_recipientRef_messageClass_idx" ON "PassportV2HubEvent"("recipientRef", "messageClass");

-- CreateIndex
CREATE INDEX "PassportV2HubDelivery_eventId_idx" ON "PassportV2HubDelivery"("eventId");

-- CreateIndex
CREATE INDEX "PassportV2HubDelivery_at_idx" ON "PassportV2HubDelivery"("at");

-- CreateIndex
CREATE INDEX "ControlCenterProviderRegistryIndex_market_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("market", "orgRef");

-- CreateIndex
CREATE INDEX "ControlCenterProviderRegistryIndex_product_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("product", "orgRef");

-- CreateIndex
CREATE INDEX "ControlCenterProviderRegistryIndex_ownerSub_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("ownerSub", "orgRef");

-- CreateIndex
CREATE INDEX "ControlCenterProviderRegistryIndex_canonicalOrgId_idx" ON "ControlCenterProviderRegistryIndex"("canonicalOrgId");

-- CreateIndex
CREATE INDEX "ControlCenterProviderRegistryIndex_subscriptionStatus_orgRe_idx" ON "ControlCenterProviderRegistryIndex"("subscriptionStatus", "orgRef");

-- CreateIndex
CREATE INDEX "ControlCenterProviderRegistryIndex_activityStatus_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("activityStatus", "orgRef");

-- CreateIndex
CREATE INDEX "ControlCenterProviderRegistryIndex_health_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("health", "orgRef");

-- CreateIndex
CREATE INDEX "FamilyAuthority_holderSub_status_idx" ON "FamilyAuthority"("holderSub", "status");

-- CreateIndex
CREATE INDEX "FamilyAuthority_dependantId_status_idx" ON "FamilyAuthority"("dependantId", "status");

-- CreateIndex
CREATE INDEX "FamilyAuthority_grantId_idx" ON "FamilyAuthority"("grantId");

-- CreateIndex
CREATE INDEX "FamilyAuthority_ownerSub_status_idx" ON "FamilyAuthority"("ownerSub", "status");

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_txId_fkey" FOREIGN KEY ("txId") REFERENCES "LedgerTx"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentDispute" ADD CONSTRAINT "PaymentDispute_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantTurn" ADD CONSTRAINT "AssistantTurn_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantToolCall" ADD CONSTRAINT "AssistantToolCall_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES "AssistantTurn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantEscalation" ADD CONSTRAINT "AssistantEscalation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConfirmation" ADD CONSTRAINT "AssistantConfirmation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AssistantSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationAttempt" ADD CONSTRAINT "CommunicationAttempt_communicationId_fkey" FOREIGN KEY ("communicationId") REFERENCES "Communication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsContentVersion" ADD CONSTRAINT "CmsContentVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsPublishStaging" ADD CONSTRAINT "CmsPublishStaging_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsPublishRun" ADD CONSTRAINT "CmsPublishRun_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsDamAssetVersion" ADD CONSTRAINT "CmsDamAssetVersion_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "CmsDamAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ControlCenterSeatAssignment" ADD CONSTRAINT "ControlCenterSeatAssignment_applyRunId_fkey" FOREIGN KEY ("applyRunId") REFERENCES "ControlCenterSeatAssignmentApplyRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportV2HubDelivery" ADD CONSTRAINT "PassportV2HubDelivery_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "PassportV2HubEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
