ALTER TABLE "recovery_automation_settings"
  ADD COLUMN "activationCutoffAt" TIMESTAMP(3),
  ADD COLUMN "canaryDispatchId" UUID,
  ADD COLUMN "canaryExpiresAt" TIMESTAMP(3);

CREATE TABLE "recovery_activation_policy_events" (
  "id" UUID NOT NULL,
  "settingsId" UUID NOT NULL,
  "previousEnabled" BOOLEAN NOT NULL,
  "nextEnabled" BOOLEAN NOT NULL,
  "activationCutoffAt" TIMESTAMP(3),
  "canaryDispatchId" UUID,
  "canaryExpiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recovery_activation_policy_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "recovery_activation_policy_events_settingsId_createdAt_idx"
  ON "recovery_activation_policy_events"("settingsId", "createdAt");

ALTER TABLE "recovery_activation_policy_events"
  ADD CONSTRAINT "recovery_activation_policy_events_settingsId_fkey"
  FOREIGN KEY ("settingsId") REFERENCES "recovery_automation_settings"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
