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

