CREATE TYPE "WhatsAppGroupAdminOperationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'UNCERTAIN', 'FAILED');

CREATE TABLE "whatsapp_group_admin_operations" (
  "id" UUID NOT NULL,
  "whatsAppConnectionId" UUID NOT NULL,
  "groupId" UUID,
  "groupJid" VARCHAR(160),
  "requestId" VARCHAR(64) NOT NULL,
  "scopeKey" VARCHAR(255) NOT NULL,
  "operation" VARCHAR(32) NOT NULL,
  "payloadFingerprint" CHAR(64) NOT NULL,
  "stateValueDigest" CHAR(64),
  "targetDigests" JSONB,
  "targetCount" INTEGER NOT NULL DEFAULT 0,
  "status" "WhatsAppGroupAdminOperationStatus" NOT NULL DEFAULT 'PENDING',
  "errorCode" VARCHAR(64),
  "resultGroupJid" VARCHAR(160),
  "actorUserId" UUID,
  "confirmedAt" TIMESTAMP(3),
  "lastStateCheckedAt" TIMESTAMP(3),
  "stateCheckCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_group_admin_operations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_group_admin_operations_operation_check" CHECK ("operation" IN ('CREATE', 'PARTICIPANTS_ADD', 'PARTICIPANTS_REMOVE', 'PARTICIPANTS_PROMOTE', 'PARTICIPANTS_DEMOTE', 'NAME', 'PHOTO', 'DESCRIPTION', 'LEAVE')),
  CONSTRAINT "whatsapp_group_admin_operations_group_scope_check" CHECK (("operation" = 'CREATE' AND "groupJid" IS NULL) OR ("operation" <> 'CREATE' AND "groupJid" LIKE '%@g.us')),
  CONSTRAINT "whatsapp_group_admin_operations_target_count_check" CHECK ("targetCount" >= 0 AND ("targetDigests" IS NULL OR (jsonb_typeof("targetDigests") = 'array' AND jsonb_array_length("targetDigests") = "targetCount"))),
  CONSTRAINT "whatsapp_group_admin_operations_confirmation_check" CHECK (("status" = 'CONFIRMED' AND "confirmedAt" IS NOT NULL) OR ("status" <> 'CONFIRMED')),
  CONSTRAINT "whatsapp_group_admin_operations_connection_fkey" FOREIGN KEY ("whatsAppConnectionId") REFERENCES "whatsapp_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "whatsapp_group_admin_operations_group_fkey" FOREIGN KEY ("groupId") REFERENCES "whatsapp_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "whatsapp_group_admin_operations_connection_request_key" ON "whatsapp_group_admin_operations"("whatsAppConnectionId", "requestId");
CREATE UNIQUE INDEX "whatsapp_group_admin_operations_unresolved_scope_key" ON "whatsapp_group_admin_operations"("scopeKey") WHERE "status" IN ('PENDING', 'UNCERTAIN');
CREATE INDEX "whatsapp_group_admin_operations_scope_status_created_idx" ON "whatsapp_group_admin_operations"("scopeKey", "status", "createdAt");
CREATE INDEX "whatsapp_group_admin_operations_group_created_idx" ON "whatsapp_group_admin_operations"("groupId", "createdAt");
CREATE INDEX "whatsapp_group_admin_operations_actor_created_idx" ON "whatsapp_group_admin_operations"("actorUserId", "createdAt");
