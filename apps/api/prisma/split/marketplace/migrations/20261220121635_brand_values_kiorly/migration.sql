-- AlterTable
ALTER TABLE "Review" ALTER COLUMN "source" SET DEFAULT 'KIORLY_BOOKING';

-- AlterTable
ALTER TABLE "TravelAgency" DROP COLUMN "kiorexAgreementRef",
ADD COLUMN     "agreementRef" TEXT;

