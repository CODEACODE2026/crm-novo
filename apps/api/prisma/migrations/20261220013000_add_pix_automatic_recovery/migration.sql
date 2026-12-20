CREATE TYPE "PixAutomaticRecoveryStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'NEEDS_REVIEW',
  'FAILED'
);

CREATE TYPE "PaymentOrphanWebhookStatus" AS ENUM (
  'RECEIVED',
  'PROCESSING',
  'CORRELATED',
  'COMPLETED',
  'NEEDS_REVIEW',
  'FAILED'
);

CREATE TABLE "pix_automatic_recovery_jobs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "paymentIntentId" UUID NOT NULL,
  "provider" "PaymentProviderCode" NOT NULL,
  "status" "PixAutomaticRecoveryStatus" NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseOwner" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "lastErrorAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "pix_automatic_recovery_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payment_orphan_webhook_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider" "PaymentProviderCode" NOT NULL,
  "environment" "PaymentProviderEnvironment" NOT NULL,
  "credentialId" UUID,
  "credentialFingerprint" TEXT,
  "accountIdHash" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "providerTransactionId" TEXT NOT NULL,
  "externalStatus" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "signatureDigest" CHAR(64) NOT NULL,
  "correlationFingerprint" CHAR(64) NOT NULL,
  "externalReference" TEXT,
  "sanitizedSnapshot" JSONB NOT NULL,
  "status" "PaymentOrphanWebhookStatus" NOT NULL DEFAULT 'RECEIVED',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseOwner" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "paymentIntentId" UUID,
  "lastErrorCode" TEXT,
  "lastErrorAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "payment_orphan_webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "pix_automatic_recovery_jobs_paymentIntentId_key"
  ON "pix_automatic_recovery_jobs"("paymentIntentId");
CREATE INDEX "pix_automatic_recovery_jobs_status_nextAttemptAt_leaseExpiresAt_idx"
  ON "pix_automatic_recovery_jobs"("status", "nextAttemptAt", "leaseExpiresAt");
CREATE INDEX "pix_automatic_recovery_jobs_provider_status_idx"
  ON "pix_automatic_recovery_jobs"("provider", "status");

CREATE UNIQUE INDEX "payment_orphan_webhook_events_identity_key"
  ON "payment_orphan_webhook_events"(
    "provider", "environment", "accountIdHash", "providerTransactionId", "eventKey"
  );
CREATE INDEX "payment_orphan_webhook_events_status_nextAttemptAt_leaseExpiresAt_idx"
  ON "payment_orphan_webhook_events"("status", "nextAttemptAt", "leaseExpiresAt");
CREATE INDEX "payment_orphan_webhook_events_provider_providerTransactionId_idx"
  ON "payment_orphan_webhook_events"("provider", "providerTransactionId");
CREATE INDEX "payment_orphan_webhook_events_correlationFingerprint_idx"
  ON "payment_orphan_webhook_events"("correlationFingerprint");
CREATE INDEX "payment_orphan_webhook_events_paymentIntentId_idx"
  ON "payment_orphan_webhook_events"("paymentIntentId");

ALTER TABLE "pix_automatic_recovery_jobs"
  ADD CONSTRAINT "pix_automatic_recovery_jobs_paymentIntentId_fkey"
  FOREIGN KEY ("paymentIntentId") REFERENCES "payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payment_orphan_webhook_events"
  ADD CONSTRAINT "payment_orphan_webhook_events_paymentIntentId_fkey"
  FOREIGN KEY ("paymentIntentId") REFERENCES "payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
