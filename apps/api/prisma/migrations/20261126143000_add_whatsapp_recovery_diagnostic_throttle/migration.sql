CREATE TABLE "whatsapp_recovery_diagnostic_throttles" (
    "adminKey" BYTEA NOT NULL,
    "attemptTimestamps" TIMESTAMPTZ(6)[] NOT NULL,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_recovery_diagnostic_throttles_pkey" PRIMARY KEY ("adminKey"),
    CONSTRAINT "whatsapp_recovery_diagnostic_throttles_attempts_check" CHECK (
      cardinality("attemptTimestamps") BETWEEN 1 AND 4
    )
);

CREATE INDEX "whatsapp_recovery_diagnostic_throttles_expiresAt_idx"
ON "whatsapp_recovery_diagnostic_throttles"("expiresAt");
