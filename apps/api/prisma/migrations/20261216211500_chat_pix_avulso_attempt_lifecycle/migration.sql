-- CHAT-PIX-AVULSO1-FIX2: persistent, auditable conversation-scoped manual charge attempts.

CREATE TYPE "ManualChargeConversationAttemptStatus" AS ENUM (
  'DRAFT',
  'CHARGE_CREATED',
  'CLOSED'
);

CREATE TYPE "ManualChargeConversationAttemptEventType" AS ENUM (
  'ATTEMPT_CREATED',
  'ATTEMPT_RECOVERED',
  'CHARGE_BOUND',
  'NEXT_ATTEMPT_AUTHORIZED',
  'NEXT_ATTEMPT_BLOCKED'
);

CREATE TABLE "manual_charge_conversation_attempts" (
  "id" UUID NOT NULL,
  "operatorUserId" UUID,
  "conversationId" UUID NOT NULL,
  "predecessorId" UUID,
  "receivableId" UUID,
  "idempotencyKey" VARCHAR(120) NOT NULL,
  "payloadFingerprint" VARCHAR(64),
  "status" "ManualChargeConversationAttemptStatus" NOT NULL DEFAULT 'DRAFT',
  "closedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "manual_charge_conversation_attempts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "manual_charge_conversation_attempt_events" (
  "id" UUID NOT NULL,
  "attemptId" UUID NOT NULL,
  "actorUserId" UUID,
  "type" "ManualChargeConversationAttemptEventType" NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "manual_charge_conversation_attempt_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "manual_charge_attempts_idempotency_key_key"
  ON "manual_charge_conversation_attempts"("idempotencyKey");

CREATE UNIQUE INDEX "manual_charge_attempts_predecessor_id_key"
  ON "manual_charge_conversation_attempts"("predecessorId");

CREATE UNIQUE INDEX "manual_charge_attempts_receivable_id_key"
  ON "manual_charge_conversation_attempts"("receivableId");

CREATE UNIQUE INDEX "manual_charge_attempts_one_active_conversation_key"
  ON "manual_charge_conversation_attempts"("conversationId")
  WHERE "status" IN ('DRAFT', 'CHARGE_CREATED');

CREATE INDEX "manual_charge_attempts_conversation_status_idx"
  ON "manual_charge_conversation_attempts"("conversationId", "status");

CREATE INDEX "manual_charge_attempts_operator_created_idx"
  ON "manual_charge_conversation_attempts"("operatorUserId", "createdAt");

CREATE INDEX "manual_charge_attempts_created_idx"
  ON "manual_charge_conversation_attempts"("createdAt");

CREATE INDEX "manual_charge_attempt_events_attempt_created_idx"
  ON "manual_charge_conversation_attempt_events"("attemptId", "createdAt");

CREATE INDEX "manual_charge_attempt_events_actor_created_idx"
  ON "manual_charge_conversation_attempt_events"("actorUserId", "createdAt");

CREATE INDEX "manual_charge_attempt_events_type_created_idx"
  ON "manual_charge_conversation_attempt_events"("type", "createdAt");

CREATE FUNCTION "prevent_manual_charge_attempt_event_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'manual charge attempt events are append-only';
END;
$$;

CREATE TRIGGER "manual_charge_attempt_events_append_only"
  BEFORE UPDATE OR DELETE ON "manual_charge_conversation_attempt_events"
  FOR EACH ROW
  EXECUTE FUNCTION "prevent_manual_charge_attempt_event_mutation"();

ALTER TABLE "manual_charge_conversation_attempts"
  ADD CONSTRAINT "manual_charge_attempts_operator_fkey"
  FOREIGN KEY ("operatorUserId") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "manual_charge_conversation_attempts"
  ADD CONSTRAINT "manual_charge_attempts_conversation_fkey"
  FOREIGN KEY ("conversationId") REFERENCES "whatsapp_conversations"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "manual_charge_conversation_attempts"
  ADD CONSTRAINT "manual_charge_attempts_predecessor_fkey"
  FOREIGN KEY ("predecessorId") REFERENCES "manual_charge_conversation_attempts"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "manual_charge_conversation_attempts"
  ADD CONSTRAINT "manual_charge_attempts_receivable_fkey"
  FOREIGN KEY ("receivableId") REFERENCES "receivables"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "manual_charge_conversation_attempt_events"
  ADD CONSTRAINT "manual_charge_attempt_events_attempt_fkey"
  FOREIGN KEY ("attemptId") REFERENCES "manual_charge_conversation_attempts"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "manual_charge_conversation_attempt_events"
  ADD CONSTRAINT "manual_charge_attempt_events_actor_fkey"
  FOREIGN KEY ("actorUserId") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
