BEGIN;

ALTER TYPE "ClientEventType" ADD VALUE IF NOT EXISTS 'REFERRAL_DELETED';
ALTER TYPE "ReferralHistoryAction" ADD VALUE IF NOT EXISTS 'DELETED';
ALTER TYPE "ReferralHistoryAction" ADD VALUE IF NOT EXISTS 'QUALIFICATION_TRANSFERRED';

ALTER TABLE "referrals"
  ADD COLUMN "deletedAt" TIMESTAMP(3),
  ADD COLUMN "deletionReason" TEXT,
  ADD COLUMN "deletedByUserId" UUID,
  ADD COLUMN "supersedesReferralId" UUID;

DROP INDEX "referrals_referredClientReferenceId_key";
DROP INDEX "referrals_legacy_referredClientId_key";

CREATE UNIQUE INDEX "referrals_active_referredClientReferenceId_key"
  ON "referrals"("referredClientReferenceId")
  WHERE "referredClientReferenceId" IS NOT NULL
    AND "deletedAt" IS NULL;

CREATE UNIQUE INDEX "referrals_active_legacy_referredClientId_key"
  ON "referrals"("referredClientId")
  WHERE "referredClientReferenceId" IS NULL
    AND "deletedAt" IS NULL;

CREATE UNIQUE INDEX "referrals_supersedesReferralId_key"
  ON "referrals"("supersedesReferralId");
CREATE INDEX "referrals_deletedByUserId_idx" ON "referrals"("deletedByUserId");
CREATE INDEX "referrals_deletedAt_idx" ON "referrals"("deletedAt");

ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_deletedByUserId_fkey"
  FOREIGN KEY ("deletedByUserId") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "referrals_supersedesReferralId_fkey"
  FOREIGN KEY ("supersedesReferralId") REFERENCES "referrals"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
