import 'dotenv/config';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';

const MIGRATION_NAME = '20261219130000_add_auth_account_management';

type InspectionRow = {
  migrationApplied: boolean;
  migrationFailed: boolean;
  migrationChecksum: string | null;
  anyUserColumns: boolean;
  userColumns: boolean;
  sessionsTable: boolean;
  sessionsColumns: boolean;
  eventsTable: boolean;
  eventsColumns: boolean;
  revokeReasonType: boolean;
  securityEventType: boolean;
  refreshHashIndex: boolean;
  sessionUserIndex: boolean;
  sessionFamilyIndex: boolean;
  sessionExpiryIndex: boolean;
  eventUserIndex: boolean;
  eventTypeIndex: boolean;
  sessionUserForeignKey: boolean;
  sessionParentForeignKey: boolean;
  eventUserForeignKey: boolean;
};

async function main() {
  const relativeMigrationPath = join('prisma', 'migrations', MIGRATION_NAME, 'migration.sql');
  const migrationPath = [
    resolve(process.cwd(), relativeMigrationPath),
    resolve(process.cwd(), 'apps', 'api', relativeMigrationPath),
  ].find(existsSync);
  if (!migrationPath) throw new Error('Migration 68 nao encontrada no runtime atual.');
  const expectedChecksum = createHash('sha256').update(readFileSync(migrationPath)).digest('hex');
  const prisma = new PrismaClient();

  try {
    const [row] = await prisma.$queryRaw<InspectionRow[]>(Prisma.sql`
      SELECT
        EXISTS (
          SELECT 1 FROM "_prisma_migrations"
          WHERE migration_name = ${MIGRATION_NAME}
            AND finished_at IS NOT NULL AND rolled_back_at IS NULL
        ) AS "migrationApplied",
        EXISTS (
          SELECT 1 FROM "_prisma_migrations"
          WHERE migration_name = ${MIGRATION_NAME}
            AND (finished_at IS NULL OR rolled_back_at IS NOT NULL)
        ) AS "migrationFailed",
        (SELECT checksum FROM "_prisma_migrations"
          WHERE migration_name = ${MIGRATION_NAME}
          ORDER BY started_at DESC LIMIT 1) AS "migrationChecksum",
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'users'
            AND column_name IN (
              'authVersion', 'passwordChangedAt', 'failedLoginCount',
              'failedLoginWindowStartedAt', 'lockedUntil', 'lastLoginAt'
            )) AS "anyUserColumns",
        (SELECT COUNT(*) = 6 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'users'
            AND column_name IN (
              'authVersion', 'passwordChangedAt', 'failedLoginCount',
              'failedLoginWindowStartedAt', 'lockedUntil', 'lastLoginAt'
            )) AS "userColumns",
        to_regclass(format('%I.%I', current_schema(), 'auth_sessions')) IS NOT NULL AS "sessionsTable",
        (SELECT COUNT(*) = 13 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'auth_sessions') AS "sessionsColumns",
        to_regclass(format('%I.%I', current_schema(), 'auth_security_events')) IS NOT NULL AS "eventsTable",
        (SELECT COUNT(*) = 6 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'auth_security_events') AS "eventsColumns",
        EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AuthSessionRevokeReason') AS "revokeReasonType",
        EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AuthSecurityEventType') AS "securityEventType",
        to_regclass(format('%I.%I', current_schema(), 'auth_sessions_refreshTokenHash_key')) IS NOT NULL AS "refreshHashIndex",
        to_regclass(format('%I.%I', current_schema(), 'auth_sessions_userId_revokedAt_idx')) IS NOT NULL AS "sessionUserIndex",
        to_regclass(format('%I.%I', current_schema(), 'auth_sessions_familyId_revokedAt_idx')) IS NOT NULL AS "sessionFamilyIndex",
        to_regclass(format('%I.%I', current_schema(), 'auth_sessions_expiresAt_idx')) IS NOT NULL AS "sessionExpiryIndex",
        to_regclass(format('%I.%I', current_schema(), 'auth_security_events_userId_occurredAt_idx')) IS NOT NULL AS "eventUserIndex",
        to_regclass(format('%I.%I', current_schema(), 'auth_security_events_type_occurredAt_idx')) IS NOT NULL AS "eventTypeIndex",
        EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auth_sessions_userId_fkey') AS "sessionUserForeignKey",
        EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auth_sessions_parentSessionId_fkey') AS "sessionParentForeignKey",
        EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auth_security_events_userId_fkey') AS "eventUserForeignKey"
    `);
    if (!row) throw new Error('Inspecao do schema nao retornou resultado.');

    const objectFlags = [
      row.userColumns,
      row.sessionsTable,
      row.sessionsColumns,
      row.eventsTable,
      row.eventsColumns,
      row.revokeReasonType,
      row.securityEventType,
      row.refreshHashIndex,
      row.sessionUserIndex,
      row.sessionFamilyIndex,
      row.sessionExpiryIndex,
      row.eventUserIndex,
      row.eventTypeIndex,
      row.sessionUserForeignKey,
      row.sessionParentForeignKey,
      row.eventUserForeignKey,
    ];
    const checksumMatches = row.migrationChecksum === expectedChecksum;
    const allObjects = objectFlags.every(Boolean);
    const noObjects = !row.anyUserColumns && objectFlags.every((value) => !value);
    const state =
      row.migrationApplied && !row.migrationFailed && checksumMatches && allObjects
        ? 'SCHEMA_68_CONFIRMED'
        : !row.migrationApplied &&
            !row.migrationFailed &&
            row.migrationChecksum === null &&
            noObjects
          ? 'SCHEMA_67_CONFIRMED'
          : 'INCOMPATIBLE_OR_PARTIAL';

    console.info(JSON.stringify({ ...row, expectedChecksum, checksumMatches, state }, null, 2));
    if (state === 'INCOMPATIBLE_OR_PARTIAL') process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
