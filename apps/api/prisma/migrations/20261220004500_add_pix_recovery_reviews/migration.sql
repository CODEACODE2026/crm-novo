CREATE TYPE "PixRecoveryReviewStatus" AS ENUM ('PREVIEWED', 'BLOCKED', 'ADOPTED', 'EXPIRED');

CREATE TABLE "payment_intent_recovery_reviews" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "paymentIntentId" UUID NOT NULL,
  "provider" "PaymentProviderCode" NOT NULL,
  "providerTransactionId" TEXT NOT NULL,
  "credentialId" UUID,
  "environment" "PaymentProviderEnvironment",
  "credentialFingerprint" TEXT,
  "providerAccountIdHash" TEXT,
  "expectedIntentUpdatedAt" TIMESTAMP(3) NOT NULL,
  "externalSnapshot" JSONB NOT NULL,
  "blockers" JSONB NOT NULL,
  "proofHash" CHAR(64) NOT NULL,
  "status" "PixRecoveryReviewStatus" NOT NULL,
  "justification" TEXT,
  "createdByUserId" UUID NOT NULL,
  "confirmedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "confirmedAt" TIMESTAMP(3),

  CONSTRAINT "payment_intent_recovery_reviews_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "payment_intent_recovery_reviews_intent_created_idx"
  ON "payment_intent_recovery_reviews"("paymentIntentId", "createdAt");
CREATE INDEX "payment_intent_recovery_reviews_provider_tx_idx"
  ON "payment_intent_recovery_reviews"("provider", "providerTransactionId");
CREATE INDEX "payment_intent_recovery_reviews_status_expires_idx"
  ON "payment_intent_recovery_reviews"("status", "expiresAt");

ALTER TABLE "payment_intent_recovery_reviews"
  ADD CONSTRAINT "payment_intent_recovery_reviews_paymentIntentId_fkey"
  FOREIGN KEY ("paymentIntentId") REFERENCES "payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_intent_recovery_reviews"
  ADD CONSTRAINT "payment_intent_recovery_reviews_credentialId_fkey"
  FOREIGN KEY ("credentialId") REFERENCES "payment_provider_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_intent_recovery_reviews"
  ADD CONSTRAINT "payment_intent_recovery_reviews_createdByUserId_fkey"
  FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_intent_recovery_reviews"
  ADD CONSTRAINT "payment_intent_recovery_reviews_confirmedByUserId_fkey"
  FOREIGN KEY ("confirmedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
