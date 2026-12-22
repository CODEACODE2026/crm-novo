ALTER TABLE "whatsapp_connections"
  ADD COLUMN "groupsAuthorized" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "groupsAuthorizationVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "groupsAuthorizedAt" TIMESTAMP(3),
  ADD COLUMN "groupsAuthorizedByUserId" UUID;

CREATE TABLE "whatsapp_group_connection_scope_audits" (
  "id" UUID NOT NULL,
  "whatsAppConnectionId" UUID NOT NULL,
  "actorUserId" UUID,
  "requestId" UUID NOT NULL,
  "action" VARCHAR(16) NOT NULL,
  "previousAuthorized" BOOLEAN NOT NULL,
  "nextAuthorized" BOOLEAN NOT NULL,
  "previousVersion" INTEGER NOT NULL,
  "nextVersion" INTEGER NOT NULL,
  "connectionIdentityHash" CHAR(64) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "whatsapp_group_connection_scope_audits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_group_connection_scope_audits_action_check"
    CHECK ("action" IN ('ENABLED', 'DISABLED')),
  CONSTRAINT "whatsapp_group_connection_scope_audits_state_check"
    CHECK (
      ("action" = 'ENABLED' AND "previousAuthorized" = false AND "nextAuthorized" = true)
      OR
      ("action" = 'DISABLED' AND "previousAuthorized" = true AND "nextAuthorized" = false)
    ),
  CONSTRAINT "whatsapp_group_connection_scope_audits_version_check"
    CHECK ("previousVersion" >= 0 AND "nextVersion" = "previousVersion" + 1)
);

CREATE UNIQUE INDEX "whatsapp_group_connection_scope_audits_connection_request_key"
  ON "whatsapp_group_connection_scope_audits"("whatsAppConnectionId", "requestId");
CREATE INDEX "whatsapp_group_connection_scope_audits_connection_created_idx"
  ON "whatsapp_group_connection_scope_audits"("whatsAppConnectionId", "createdAt");
CREATE INDEX "whatsapp_group_connection_scope_audits_actor_created_idx"
  ON "whatsapp_group_connection_scope_audits"("actorUserId", "createdAt");

ALTER TABLE "whatsapp_group_connection_scope_audits"
  ADD CONSTRAINT "whatsapp_group_connection_scope_audits_connection_fkey"
  FOREIGN KEY ("whatsAppConnectionId") REFERENCES "whatsapp_connections"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
