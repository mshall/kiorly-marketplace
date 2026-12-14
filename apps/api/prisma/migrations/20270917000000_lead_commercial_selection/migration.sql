-- Depth Master 03.1: the commercial selection recalculated by the platform is kept on the lead. Additive only: one nullable column.
ALTER TABLE "Lead" ADD COLUMN "commercial" JSONB;
