-- OB-13 / N-2 (onboarding verification 4 Dec 2026): a Kiorly-only verification record on the partner connection. Partner intake writes `readiness` only;
-- document advice, the recorded WhatsApp opt-in and later KYC/KYB results live here, so a partner can never forge them. Additive, idempotent.
ALTER TABLE "PartnerConnection" ADD COLUMN IF NOT EXISTS "verification" JSONB NOT NULL DEFAULT '{}';
