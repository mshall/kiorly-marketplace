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

-- CreateIndex
CREATE UNIQUE INDEX "RefundDestinationChoice_refundId_key" ON "RefundDestinationChoice"("refundId");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_sub_idx" ON "RefundDestinationChoice"("sub");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_bookingId_idx" ON "RefundDestinationChoice"("bookingId");

