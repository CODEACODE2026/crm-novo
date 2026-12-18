import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

type SchemaInspectionRow = {
  migrationApplied: boolean;
  migrationFailed: boolean;
  deletedAtColumn: boolean;
  supersedesColumn: boolean;
  activeReferenceIndex: boolean;
  activeLegacyIndex: boolean;
  contingencyTable: boolean;
  contingencySequence: boolean;
  contingencyIdempotencyIndex: boolean;
  contingencyStatusIndex: boolean;
  contingencyType: boolean;
  contingencyStatusType: boolean;
};

export type ReferralSchema67Inspection = SchemaInspectionRow & {
  state: 'SCHEMA_66_CONFIRMED' | 'SCHEMA_67_CONFIRMED' | 'INCOMPATIBLE_OR_PARTIAL';
};

export async function inspectReferralSchema67(prisma: PrismaClient) {
  const rows = await prisma.$queryRaw<SchemaInspectionRow[]>`
    SELECT
      EXISTS (
        SELECT 1 FROM "_prisma_migrations"
        WHERE migration_name = '20261218011500_add_referral_soft_delete_management'
          AND finished_at IS NOT NULL
          AND rolled_back_at IS NULL
      ) AS "migrationApplied",
      EXISTS (
        SELECT 1 FROM "_prisma_migrations"
        WHERE migration_name = '20261218011500_add_referral_soft_delete_management'
          AND (finished_at IS NULL OR rolled_back_at IS NOT NULL)
      ) AS "migrationFailed",
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'referrals' AND column_name = 'deletedAt'
      ) AS "deletedAtColumn",
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'referrals' AND column_name = 'supersedesReferralId'
      ) AS "supersedesColumn",
      to_regclass(format('%I.%I', current_schema(), 'referrals_active_referredClientReferenceId_key')) IS NOT NULL
        AS "activeReferenceIndex",
      to_regclass(format('%I.%I', current_schema(), 'referrals_active_legacy_referredClientId_key')) IS NOT NULL
        AS "activeLegacyIndex",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events')) IS NOT NULL
        AS "contingencyTable",
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'referral_contingency_events'
          AND column_name = 'sequence'
      ) AS "contingencySequence",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events_idempotencyKey_key')) IS NOT NULL
        AS "contingencyIdempotencyIndex",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events_status_sequence_idx')) IS NOT NULL
        AS "contingencyStatusIndex",
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferralContingencyEventType')
        AS "contingencyType",
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferralContingencyEventStatus')
        AS "contingencyStatusType"
  `;
  const row = rows[0];
  if (!row) throw new Error('Inspecao do schema nao retornou resultado.');

  const objectFlags = [
    row.deletedAtColumn,
    row.supersedesColumn,
    row.activeReferenceIndex,
    row.activeLegacyIndex,
    row.contingencyTable,
    row.contingencySequence,
    row.contingencyIdempotencyIndex,
    row.contingencyStatusIndex,
    row.contingencyType,
    row.contingencyStatusType,
  ];
  const allObjects = objectFlags.every(Boolean);
  const noObjects = objectFlags.every((value) => !value);
  const state =
    row.migrationApplied && !row.migrationFailed && allObjects
      ? 'SCHEMA_67_CONFIRMED'
      : !row.migrationApplied && !row.migrationFailed && noObjects
        ? 'SCHEMA_66_CONFIRMED'
        : 'INCOMPATIBLE_OR_PARTIAL';

  return { ...row, state } satisfies ReferralSchema67Inspection;
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const result = await inspectReferralSchema67(prisma);
    console.info(JSON.stringify(result, null, 2));
    if (result.state === 'INCOMPATIBLE_OR_PARTIAL') process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('inspect-referral-schema67.ts')) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
