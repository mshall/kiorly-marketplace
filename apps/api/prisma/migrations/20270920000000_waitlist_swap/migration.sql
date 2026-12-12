-- Slice C: waitlist offers for a patient who already holds a booking (additive).
ALTER TABLE "WaitlistEntry" ADD COLUMN IF NOT EXISTS "replacesBookingId" TEXT;
CREATE INDEX IF NOT EXISTS "WaitlistEntry_replacesBookingId_idx" ON "WaitlistEntry"("replacesBookingId");
