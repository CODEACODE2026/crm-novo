BEGIN;

ALTER TYPE "ClientEventType" ADD VALUE IF NOT EXISTS 'REFERRAL_DELETED';
ALTER TYPE "ReferralHistoryAction" ADD VALUE IF NOT EXISTS 'DELETED';
ALTER TYPE "ReferralHistoryAction" ADD VALUE IF NOT EXISTS 'QUALIFICATION_TRANSFERRED';

CREATE TYPE "ReferralContingencyEventType" AS ENUM (
  'CREATE_PENDING',
  'QUALIFY_AFTER_INITIAL_ACTIVATION',
  'CANCEL_BEFORE_PAYMENT'
);

CREATE TYPE "ReferralContingencyEventStatus" AS ENUM ('PENDING', 'APPLIED');
CREATE TYPE "ReferralRuntimeState" AS ENUM ('CONTINGENCY', 'REPLAYING', 'NORMAL');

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

CREATE TABLE "referral_contingency_events" (
  "id" UUID NOT NULL,
  "sequence" BIGSERIAL NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "type" "ReferralContingencyEventType" NOT NULL,
  "status" "ReferralContingencyEventStatus" NOT NULL DEFAULT 'PENDING',
  "payload" JSONB NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "resultReferralId" UUID,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "referral_contingency_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "referral_contingency_events_idempotencyKey_key"
  ON "referral_contingency_events"("idempotencyKey");
CREATE UNIQUE INDEX "referral_contingency_events_sequence_key"
  ON "referral_contingency_events"("sequence");
CREATE INDEX "referral_contingency_events_status_sequence_idx"
  ON "referral_contingency_events"("status", "sequence");
CREATE INDEX "referral_contingency_events_type_status_idx"
  ON "referral_contingency_events"("type", "status");

CREATE TABLE "referral_runtime_control" (
  "id" TEXT NOT NULL,
  "state" "ReferralRuntimeState" NOT NULL DEFAULT 'NORMAL',
  "contingencyActivatedAt" TIMESTAMP(3),
  "replayStartedAt" TIMESTAMP(3),
  "normalActivatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "referral_runtime_control_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "referral_runtime_control_singleton_check" CHECK ("id" = 'GLOBAL')
);

INSERT INTO "referral_runtime_control" ("id", "state") VALUES ('GLOBAL', 'NORMAL');

COMMIT;
