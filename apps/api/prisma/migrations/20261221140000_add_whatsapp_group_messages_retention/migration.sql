CREATE TYPE "WhatsAppGroupRetentionPolicy" AS ENUM ('REALTIME_ONLY', 'HOURS_24', 'DAYS_7', 'DAYS_30', 'FULL');
CREATE TYPE "WhatsAppGroupMessageDirection" AS ENUM ('INBOUND', 'OUTBOUND');
CREATE TYPE "WhatsAppGroupMessageType" AS ENUM ('TEXT', 'IMAGE', 'AUDIO', 'VIDEO', 'DOCUMENT', 'STICKER', 'UNKNOWN');
CREATE TYPE "WhatsAppGroupHistoryGapReason" AS ENUM ('CAPTURE_STARTED', 'CONNECTION_OFFLINE', 'INSTANCE_REPLACED');

CREATE TABLE "whatsapp_groups" (
  "id" UUID NOT NULL,
  "whatsAppConnectionId" UUID NOT NULL,
  "jid" VARCHAR(160) NOT NULL,
  "name" VARCHAR(255),
  "ownerJid" VARCHAR(160),
  "topic" TEXT,
  "retentionPolicy" "WhatsAppGroupRetentionPolicy" NOT NULL DEFAULT 'DAYS_7',
  "fullHistoryQuotaMessages" INTEGER NOT NULL DEFAULT 100000,
  "mediaRetentionEnabled" BOOLEAN NOT NULL DEFAULT false,
  "historyComplete" BOOLEAN NOT NULL DEFAULT false,
  "captureStartedAt" TIMESTAMP(3),
  "lastMessageAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_groups_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_groups_full_quota_check" CHECK ("fullHistoryQuotaMessages" BETWEEN 1000 AND 1000000)
);

CREATE TABLE "whatsapp_group_memberships" (
  "id" UUID NOT NULL,
  "groupId" UUID NOT NULL,
  "participantJid" VARCHAR(160) NOT NULL,
  "displayName" VARCHAR(255),
  "isAdmin" BOOLEAN NOT NULL DEFAULT false,
  "isSuperAdmin" BOOLEAN NOT NULL DEFAULT false,
  "lastSeenAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_group_memberships_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "whatsapp_group_messages" (
  "id" UUID NOT NULL,
  "groupId" UUID NOT NULL,
  "whatsAppConnectionId" UUID NOT NULL,
  "providerMessageId" VARCHAR(255),
  "eventIdentity" CHAR(64) NOT NULL,
  "participantJid" VARCHAR(160),
  "participantName" VARCHAR(255),
  "direction" "WhatsAppGroupMessageDirection" NOT NULL,
  "type" "WhatsAppGroupMessageType" NOT NULL,
  "text" TEXT,
  "mediaMimeType" VARCHAR(255),
  "mediaFileName" VARCHAR(255),
  "mediaSizeBytes" BIGINT,
  "mediaDurationSeconds" INTEGER,
  "replyToProviderMessageId" VARCHAR(255),
  "quotedParticipantJid" VARCHAR(160),
  "quotedText" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3),
  "ephemeralExpiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_group_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_group_messages_no_data_url_check" CHECK (
    "mediaFileName" IS NULL OR "mediaFileName" !~* '^data:'
  )
);

CREATE TABLE "whatsapp_group_read_states" (
  "id" UUID NOT NULL,
  "groupId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "lastReadAt" TIMESTAMP(3) NOT NULL,
  "lastReadMessageId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_group_read_states_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "whatsapp_group_history_gaps" (
  "id" UUID NOT NULL,
  "groupId" UUID NOT NULL,
  "reason" "WhatsAppGroupHistoryGapReason" NOT NULL,
  "startedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_group_history_gaps_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "whatsapp_groups_whatsAppConnectionId_jid_key" ON "whatsapp_groups"("whatsAppConnectionId", "jid");
CREATE INDEX "whatsapp_groups_whatsAppConnectionId_lastMessageAt_idx" ON "whatsapp_groups"("whatsAppConnectionId", "lastMessageAt");
CREATE UNIQUE INDEX "whatsapp_group_memberships_groupId_participantJid_key" ON "whatsapp_group_memberships"("groupId", "participantJid");
CREATE INDEX "whatsapp_group_memberships_groupId_lastSeenAt_idx" ON "whatsapp_group_memberships"("groupId", "lastSeenAt");
CREATE UNIQUE INDEX "whatsapp_group_messages_whatsAppConnectionId_groupId_eventIdentity_key" ON "whatsapp_group_messages"("whatsAppConnectionId", "groupId", "eventIdentity");
CREATE INDEX "whatsapp_group_messages_groupId_occurredAt_id_idx" ON "whatsapp_group_messages"("groupId", "occurredAt", "id");
CREATE INDEX "whatsapp_group_messages_expiresAt_id_idx" ON "whatsapp_group_messages"("expiresAt", "id");
CREATE INDEX "whatsapp_group_messages_connection_group_provider_idx" ON "whatsapp_group_messages"("whatsAppConnectionId", "groupId", "providerMessageId");
CREATE UNIQUE INDEX "whatsapp_group_read_states_groupId_userId_key" ON "whatsapp_group_read_states"("groupId", "userId");
CREATE INDEX "whatsapp_group_read_states_userId_updatedAt_idx" ON "whatsapp_group_read_states"("userId", "updatedAt");
CREATE INDEX "whatsapp_group_history_gaps_groupId_createdAt_idx" ON "whatsapp_group_history_gaps"("groupId", "createdAt");

ALTER TABLE "whatsapp_groups" ADD CONSTRAINT "whatsapp_groups_connection_fkey" FOREIGN KEY ("whatsAppConnectionId") REFERENCES "whatsapp_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_group_memberships" ADD CONSTRAINT "whatsapp_group_memberships_group_fkey" FOREIGN KEY ("groupId") REFERENCES "whatsapp_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "whatsapp_group_messages" ADD CONSTRAINT "whatsapp_group_messages_group_fkey" FOREIGN KEY ("groupId") REFERENCES "whatsapp_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "whatsapp_group_messages" ADD CONSTRAINT "whatsapp_group_messages_connection_fkey" FOREIGN KEY ("whatsAppConnectionId") REFERENCES "whatsapp_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_group_read_states" ADD CONSTRAINT "whatsapp_group_read_states_group_fkey" FOREIGN KEY ("groupId") REFERENCES "whatsapp_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "whatsapp_group_read_states" ADD CONSTRAINT "whatsapp_group_read_states_user_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "whatsapp_group_history_gaps" ADD CONSTRAINT "whatsapp_group_history_gaps_group_fkey" FOREIGN KEY ("groupId") REFERENCES "whatsapp_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
