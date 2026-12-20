-- G-P0-03: Clinic-originated waitlist offers (WAITLIST_OFFER / _CREATED / _EXPIRED). Additive: two nullable-or-defaulted columns and a unique index.
ALTER TABLE "WaitlistOffer" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'KIORLY';
ALTER TABLE "WaitlistOffer" ADD COLUMN "clinicOfferId" TEXT;
CREATE UNIQUE INDEX "WaitlistOffer_clinicOfferId_key" ON "WaitlistOffer"("clinicOfferId");
