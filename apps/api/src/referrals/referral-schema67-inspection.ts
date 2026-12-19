import { Prisma, type PrismaClient } from '@prisma/client';

type SchemaInspectionTx = Pick<PrismaClient, '$queryRaw' | '$queryRawUnsafe'>;

type SchemaInspectionRow = {
  migrationApplied: boolean;
  migrationFailed: boolean;
  deletedAtColumn: boolean;
  supersedesColumn: boolean;
  activeReferenceIndex: boolean;
  activeLegacyIndex: boolean;
  supersedesIndex: boolean;
  deletedByIndex: boolean;
  deletedAtIndex: boolean;
  deletedByForeignKey: boolean;
  supersedesForeignKey: boolean;
  referralDeletedEnumValue: boolean;
  qualificationTransferredEnumValue: boolean;
  contingencyTable: boolean;
  contingencyColumns: boolean;
  contingencyIdempotencyIndex: boolean;
  contingencySequenceIndex: boolean;
  contingencyStatusIndex: boolean;
  contingencyTypeStatusIndex: boolean;
  contingencyType: boolean;
  contingencyStatusType: boolean;
  runtimeControlTable: boolean;
  runtimeControlColumns: boolean;
  runtimeControlPrimaryKey: boolean;
  runtimeControlCheck: boolean;
  runtimeStateType: boolean;
};

export type ReferralSchema67Inspection = SchemaInspectionRow & {
  runtimeControlSingleton: boolean;
  state: 'SCHEMA_66_CONFIRMED' | 'SCHEMA_67_CONFIRMED' | 'INCOMPATIBLE_OR_PARTIAL';
};

export async function inspectReferralSchema67(prisma: SchemaInspectionTx) {
  const rows = await prisma.$queryRaw<SchemaInspectionRow[]>(Prisma.sql`
    SELECT
      EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '20261218011500_add_referral_soft_delete_management' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS "migrationApplied",
      EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '20261218011500_add_referral_soft_delete_management' AND (finished_at IS NULL OR rolled_back_at IS NOT NULL)) AS "migrationFailed",
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'referrals' AND column_name = 'deletedAt') AS "deletedAtColumn",
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'referrals' AND column_name = 'supersedesReferralId') AS "supersedesColumn",
      to_regclass(format('%I.%I', current_schema(), 'referrals_active_referredClientReferenceId_key')) IS NOT NULL AS "activeReferenceIndex",
      to_regclass(format('%I.%I', current_schema(), 'referrals_active_legacy_referredClientId_key')) IS NOT NULL AS "activeLegacyIndex",
      to_regclass(format('%I.%I', current_schema(), 'referrals_supersedesReferralId_key')) IS NOT NULL AS "supersedesIndex",
      to_regclass(format('%I.%I', current_schema(), 'referrals_deletedByUserId_idx')) IS NOT NULL AS "deletedByIndex",
      to_regclass(format('%I.%I', current_schema(), 'referrals_deletedAt_idx')) IS NOT NULL AS "deletedAtIndex",
      EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referrals_deletedByUserId_fkey') AS "deletedByForeignKey",
      EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referrals_supersedesReferralId_fkey') AS "supersedesForeignKey",
      EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ClientEventType' AND e.enumlabel = 'REFERRAL_DELETED') AS "referralDeletedEnumValue",
      EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ReferralHistoryAction' AND e.enumlabel = 'QUALIFICATION_TRANSFERRED') AS "qualificationTransferredEnumValue",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events')) IS NOT NULL AS "contingencyTable",
      (SELECT COUNT(*) = 13 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'referral_contingency_events') AS "contingencyColumns",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events_idempotencyKey_key')) IS NOT NULL AS "contingencyIdempotencyIndex",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events_sequence_key')) IS NOT NULL AS "contingencySequenceIndex",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events_status_sequence_idx')) IS NOT NULL AS "contingencyStatusIndex",
      to_regclass(format('%I.%I', current_schema(), 'referral_contingency_events_type_status_idx')) IS NOT NULL AS "contingencyTypeStatusIndex",
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferralContingencyEventType') AS "contingencyType",
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferralContingencyEventStatus') AS "contingencyStatusType",
      to_regclass(format('%I.%I', current_schema(), 'referral_runtime_control')) IS NOT NULL AS "runtimeControlTable",
      (SELECT COUNT(*) = 6 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'referral_runtime_control') AS "runtimeControlColumns",
      EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referral_runtime_control_pkey' AND contype = 'p') AS "runtimeControlPrimaryKey",
      EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referral_runtime_control_singleton_check' AND contype = 'c') AS "runtimeControlCheck",
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferralRuntimeState') AS "runtimeStateType"
  `);
  const row = rows[0];
  if (!row) throw new Error('Inspecao do schema nao retornou resultado.');

  let runtimeControlSingleton = false;
  if (row.runtimeControlTable) {
    const singleton = await prisma.$queryRawUnsafe<Array<{ valid: boolean }>>(
      `SELECT COUNT(*) = 1 AND BOOL_AND("id" = 'GLOBAL') AS "valid" FROM "referral_runtime_control"`,
    );
    runtimeControlSingleton = singleton[0]?.valid ?? false;
  }

  const objectFlags = [
    row.deletedAtColumn,
    row.supersedesColumn,
    row.activeReferenceIndex,
    row.activeLegacyIndex,
    row.supersedesIndex,
    row.deletedByIndex,
    row.deletedAtIndex,
    row.deletedByForeignKey,
    row.supersedesForeignKey,
    row.referralDeletedEnumValue,
    row.qualificationTransferredEnumValue,
    row.contingencyTable,
    row.contingencyColumns,
    row.contingencyIdempotencyIndex,
    row.contingencySequenceIndex,
    row.contingencyStatusIndex,
    row.contingencyTypeStatusIndex,
    row.contingencyType,
    row.contingencyStatusType,
    row.runtimeControlTable,
    row.runtimeControlColumns,
    row.runtimeControlPrimaryKey,
    row.runtimeControlCheck,
    row.runtimeStateType,
    runtimeControlSingleton,
  ];
  const allObjects = objectFlags.every(Boolean);
  const noObjects = objectFlags.every((value) => !value);
  const state =
    row.migrationApplied && !row.migrationFailed && allObjects
      ? 'SCHEMA_67_CONFIRMED'
      : !row.migrationApplied && !row.migrationFailed && noObjects
        ? 'SCHEMA_66_CONFIRMED'
        : 'INCOMPATIBLE_OR_PARTIAL';

  return { ...row, runtimeControlSingleton, state } satisfies ReferralSchema67Inspection;
}
