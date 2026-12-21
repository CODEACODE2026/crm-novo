CREATE TYPE "WhatsAppGroupSendStatus" AS ENUM ('PENDING', 'SENT', 'UNCERTAIN', 'FAILED');

ALTER TABLE "whatsapp_group_messages"
  ADD COLUMN "sendRequestId" VARCHAR(64),
  ADD COLUMN "sendPayloadFingerprint" CHAR(64),
  ADD COLUMN "sendStatus" "WhatsAppGroupSendStatus",
  ADD COLUMN "sendErrorCode" VARCHAR(64);

CREATE UNIQUE INDEX "whatsapp_group_messages_connection_group_send_request_key"
  ON "whatsapp_group_messages"("whatsAppConnectionId", "groupId", "sendRequestId");

CREATE INDEX "whatsapp_group_messages_group_send_status_occurred_idx"
  ON "whatsapp_group_messages"("groupId", "sendStatus", "occurredAt");

ALTER TABLE "whatsapp_group_messages"
  ADD CONSTRAINT "whatsapp_group_messages_send_state_check" CHECK (
    ("sendRequestId" IS NULL AND "sendPayloadFingerprint" IS NULL AND "sendStatus" IS NULL AND "sendErrorCode" IS NULL)
    OR
    ("direction" = 'OUTBOUND' AND "sendRequestId" IS NOT NULL AND "sendPayloadFingerprint" IS NOT NULL AND "sendStatus" IS NOT NULL)
  );
