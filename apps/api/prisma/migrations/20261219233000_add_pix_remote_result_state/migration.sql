CREATE TYPE "PaymentIntentRemoteState" AS ENUM (
  'RESERVED',
  'DISPATCHING',
  'UNCERTAIN',
  'CONFIRMED'
);

ALTER TABLE "payment_intents"
  ADD COLUMN "remoteState" "PaymentIntentRemoteState",
  ADD COLUMN "remoteAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "remoteUncertainAt" TIMESTAMP(3),
  ADD COLUMN "remoteConfirmedAt" TIMESTAMP(3),
  ADD COLUMN "remoteLastErrorCode" TEXT,
  ADD COLUMN "remoteLastErrorMessage" TEXT;

ALTER TABLE "payment_provider_credentials"
  ADD COLUMN "providerAccountIdHash" TEXT;

CREATE TABLE "payment_intent_remote_events" (
  "id" UUID NOT NULL,
  "paymentIntentId" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "provider" "PaymentProviderCode" NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "payment_intent_remote_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "payment_intent_remote_events_paymentIntentId_createdAt_idx"
  ON "payment_intent_remote_events"("paymentIntentId", "createdAt");

CREATE INDEX "payment_intent_remote_events_type_createdAt_idx"
  ON "payment_intent_remote_events"("type", "createdAt");

ALTER TABLE "payment_intent_remote_events"
  ADD CONSTRAINT "payment_intent_remote_events_paymentIntentId_fkey"
  FOREIGN KEY ("paymentIntentId") REFERENCES "payment_intents"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
