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


-- AppendOnlyGuard (same body as the baseline supplement; CREATE OR REPLACE keeps this idempotent where the function already exists)
CREATE OR REPLACE FUNCTION public.growth_p2_append_only_maint()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF current_setting('kx.growth_maintenance', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only: % is not allowed (use growth_erase_subject or growth_purge_expired_v2)', TG_TABLE_NAME, TG_OP USING ERRCODE = '55000';
END $function$;

-- Raw-SQL objects Prisma does not model (equal to the baseline supplement)
ALTER TABLE "RefundDestinationChoice" ADD CONSTRAINT "RefundDestinationChoice_choice_check" CHECK ((choice = ANY (ARRAY['ORIGINAL'::text, 'CREDIT'::text])));

ALTER TABLE "RefundDestinationChoice" ADD CONSTRAINT "RefundDestinationChoice_source_check" CHECK ((source = ANY (ARRAY['PATIENT_CANCEL'::text, 'PATIENT_REFUND_REQUEST'::text])));

CREATE TRIGGER refund_destination_choice_immutable BEFORE DELETE OR UPDATE ON public."RefundDestinationChoice" FOR EACH ROW EXECUTE FUNCTION growth_p2_append_only_maint();
