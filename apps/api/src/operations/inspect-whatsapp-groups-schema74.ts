import 'dotenv/config';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';

const MIGRATIONS = [
  '20261221140000_add_whatsapp_group_messages_retention',
  '20261221215000_add_whatsapp_group_send_state',
  '20261222113000_add_whatsapp_group_admin_operations',
] as const;

type MigrationRow = {
  name: string;
  finished: boolean;
  failed: boolean;
  checksum: string | null;
};

type StructureRow = {
  stage72: boolean;
  stage73: boolean;
  stage74: boolean;
  any72: boolean;
  any73: boolean;
  any74: boolean;
};

function migrationPath(name: string) {
  const relative = join('prisma', 'migrations', name, 'migration.sql');
  const found = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), 'apps', 'api', relative),
  ].find(existsSync);
  if (!found) throw new Error(`Migration ausente no runtime: ${name}`);
  return found;
}

async function main() {
  const expected = Object.fromEntries(
    MIGRATIONS.map((name) => [
      name,
      createHash('sha256')
        .update(readFileSync(migrationPath(name)))
        .digest('hex'),
    ]),
  );
  const prisma = new PrismaClient();
  try {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const rows = await tx.$queryRaw<MigrationRow[]>(Prisma.sql`
        SELECT migration_name AS name,
          finished_at IS NOT NULL AND rolled_back_at IS NULL AS finished,
          finished_at IS NULL OR rolled_back_at IS NOT NULL AS failed,
          checksum
        FROM "_prisma_migrations"
        WHERE migration_name IN (${Prisma.join([...MIGRATIONS])})
        ORDER BY migration_name
      `);
      const [structure] = await tx.$queryRaw<StructureRow[]>(Prisma.sql`
        SELECT
          (SELECT COUNT(*) = 5 FROM information_schema.tables
            WHERE table_schema=current_schema() AND table_name IN (
              'whatsapp_groups','whatsapp_group_memberships','whatsapp_group_messages',
              'whatsapp_group_read_states','whatsapp_group_history_gaps'))
            AND (SELECT COUNT(*) = 4 FROM pg_type WHERE typname IN (
              'WhatsAppGroupRetentionPolicy','WhatsAppGroupMessageDirection',
              'WhatsAppGroupMessageType','WhatsAppGroupHistoryGapReason'))
            AND to_regclass(format('%I.%I', current_schema(), 'whatsapp_groups_whatsAppConnectionId_jid_key')) IS NOT NULL
            AND to_regclass(format('%I.%I', current_schema(), 'whatsapp_group_messages_whatsAppConnectionId_groupId_eventIdentity_key')) IS NOT NULL
            AND to_regclass(format('%I.%I', current_schema(), 'whatsapp_group_messages_expiresAt_id_idx')) IS NOT NULL
            AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname='whatsapp_group_messages_no_data_url_check')
            AND (SELECT COUNT(*) = 7 FROM pg_constraint WHERE conname IN (
              'whatsapp_groups_connection_fkey','whatsapp_group_memberships_group_fkey',
              'whatsapp_group_messages_group_fkey','whatsapp_group_messages_connection_fkey',
              'whatsapp_group_read_states_group_fkey','whatsapp_group_read_states_user_fkey',
              'whatsapp_group_history_gaps_group_fkey')) AS "stage72",
          (SELECT COUNT(*) = 4 FROM information_schema.columns
            WHERE table_schema=current_schema() AND table_name='whatsapp_group_messages'
              AND column_name IN ('sendRequestId','sendPayloadFingerprint','sendStatus','sendErrorCode'))
            AND EXISTS (SELECT 1 FROM pg_type WHERE typname='WhatsAppGroupSendStatus')
            AND to_regclass(format('%I.%I', current_schema(), 'whatsapp_group_messages_connection_group_send_request_key')) IS NOT NULL
            AND to_regclass(format('%I.%I', current_schema(), 'whatsapp_group_messages_group_send_status_occurred_idx')) IS NOT NULL
            AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname='whatsapp_group_messages_send_state_check') AS "stage73",
          (SELECT COUNT(*) = 20 FROM information_schema.columns
            WHERE table_schema=current_schema() AND table_name='whatsapp_group_admin_operations')
            AND EXISTS (SELECT 1 FROM pg_type WHERE typname='WhatsAppGroupAdminOperationStatus')
            AND to_regclass(format('%I.%I', current_schema(), 'whatsapp_group_admin_operations_connection_request_key')) IS NOT NULL
            AND to_regclass(format('%I.%I', current_schema(), 'whatsapp_group_admin_operations_unresolved_scope_key')) IS NOT NULL
            AND (SELECT COUNT(*) = 4 FROM pg_constraint WHERE conname IN (
              'whatsapp_group_admin_operations_operation_check',
              'whatsapp_group_admin_operations_group_scope_check',
              'whatsapp_group_admin_operations_target_count_check',
              'whatsapp_group_admin_operations_confirmation_check')) AS "stage74",
          to_regclass(format('%I.%I', current_schema(), 'whatsapp_groups')) IS NOT NULL
            OR EXISTS (SELECT 1 FROM pg_type WHERE typname='WhatsAppGroupRetentionPolicy') AS "any72",
          EXISTS (SELECT 1 FROM information_schema.columns
            WHERE table_schema=current_schema() AND table_name='whatsapp_group_messages'
              AND column_name='sendRequestId')
            OR EXISTS (SELECT 1 FROM pg_type WHERE typname='WhatsAppGroupSendStatus') AS "any73",
          to_regclass(format('%I.%I', current_schema(), 'whatsapp_group_admin_operations')) IS NOT NULL
            OR EXISTS (SELECT 1 FROM pg_type WHERE typname='WhatsAppGroupAdminOperationStatus') AS "any74"
      `);
      if (!structure) throw new Error('Inspecao estrutural nao retornou resultado.');
      return { rows, structure };
    });

    const byName = new Map(result.rows.map((row) => [row.name, row]));
    const valid = MIGRATIONS.map((name) => {
      const row = byName.get(name);
      return Boolean(row?.finished && !row.failed && row.checksum === expected[name]);
    });
    const absent = MIGRATIONS.map((name) => !byName.has(name));
    const stages = [result.structure.stage72, result.structure.stage73, result.structure.stage74];
    const any = [result.structure.any72, result.structure.any73, result.structure.any74];
    let state = 'INCOMPATIBLE_OR_PARTIAL';
    if (absent.every(Boolean) && any.every((value) => !value)) state = 'SCHEMA_71_CONFIRMED';
    else if (valid[0] && stages[0] && absent[1] && absent[2] && !any[1] && !any[2])
      state = 'SCHEMA_72_CONFIRMED';
    else if (valid[0] && valid[1] && stages[0] && stages[1] && absent[2] && !any[2])
      state = 'SCHEMA_73_CONFIRMED';
    else if (valid.every(Boolean) && stages.every(Boolean)) state = 'SCHEMA_74_CONFIRMED';

    console.info(
      JSON.stringify(
        {
          state,
          readOnly: true,
          migrations: MIGRATIONS.map((name, index) => ({
            name,
            expectedChecksum: expected[name],
            row: byName.get(name) ?? null,
            structural: stages[index],
          })),
        },
        null,
        2,
      ),
    );
    if (state === 'INCOMPATIBLE_OR_PARTIAL') process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
