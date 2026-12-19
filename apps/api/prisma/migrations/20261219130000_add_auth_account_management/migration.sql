-- Additive authentication hardening. Existing users start at credential version 1.
ALTER TABLE "users"
  ADD COLUMN "authVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "passwordChangedAt" TIMESTAMP(3),
  ADD COLUMN "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "failedLoginWindowStartedAt" TIMESTAMP(3),
  ADD COLUMN "lockedUntil" TIMESTAMP(3),
  ADD COLUMN "lastLoginAt" TIMESTAMP(3);

CREATE TYPE "AuthSessionRevokeReason" AS ENUM (
  'LOGOUT',
  'LOGOUT_ALL',
  'PASSWORD_CHANGED',
  'ADMIN_RECOVERY',
  'REFRESH_REUSE',
  'USER_DISABLED'
);

CREATE TYPE "AuthSecurityEventType" AS ENUM (
  'LOGIN_SUCCEEDED',
  'LOGIN_FAILED',
  'LOGIN_LOCKED',
  'SESSION_REFRESHED',
  'LOGOUT',
  'LOGOUT_ALL',
  'PASSWORD_CHANGED',
  'ADMIN_RECOVERY',
  'REFRESH_REUSE_DETECTED'
);

CREATE TABLE "auth_sessions" (
  "id" UUID NOT NULL,
  "familyId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "refreshTokenHash" CHAR(64) NOT NULL,
  "authVersion" INTEGER NOT NULL,
  "parentSessionId" UUID,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokeReason" "AuthSessionRevokeReason",
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "auth_security_events" (
  "id" UUID NOT NULL,
  "userId" UUID,
  "type" "AuthSecurityEventType" NOT NULL,
  "sessionId" UUID,
  "metadata" JSONB,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "auth_security_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "auth_sessions_refreshTokenHash_key"
  ON "auth_sessions"("refreshTokenHash");
CREATE INDEX "auth_sessions_userId_revokedAt_idx"
  ON "auth_sessions"("userId", "revokedAt");
CREATE INDEX "auth_sessions_familyId_revokedAt_idx"
  ON "auth_sessions"("familyId", "revokedAt");
CREATE INDEX "auth_sessions_expiresAt_idx"
  ON "auth_sessions"("expiresAt");
CREATE INDEX "auth_security_events_userId_occurredAt_idx"
  ON "auth_security_events"("userId", "occurredAt");
CREATE INDEX "auth_security_events_type_occurredAt_idx"
  ON "auth_security_events"("type", "occurredAt");

ALTER TABLE "auth_sessions"
  ADD CONSTRAINT "auth_sessions_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth_sessions"
  ADD CONSTRAINT "auth_sessions_parentSessionId_fkey"
  FOREIGN KEY ("parentSessionId") REFERENCES "auth_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "auth_security_events"
  ADD CONSTRAINT "auth_security_events_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
