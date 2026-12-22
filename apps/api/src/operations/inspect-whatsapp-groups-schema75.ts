import 'dotenv/config';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';

const MIGRATIONS = [
  '20261222113000_add_whatsapp_group_admin_operations',
  '20261222171500_add_whatsapp_group_connection_scope',
] as const;

type MigrationRow = {
  name: string;
  finished: boolean;
  failed: boolean;
  checksum: string | null;
};

type StructureRow = {
  stage74: boolean;
  stage75: boolean;
  any75: boolean;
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
          (SELECT COUNT(*) = 4 FROM information_schema.columns
            WHERE table_schema=current_schema() AND table_name='whatsapp_connections'
              AND column_name IN ('groupsAuthorized','groupsAuthorizationVersion',
                'groupsAuthorizedAt','groupsAuthorizedByUserId'))
            AND (SELECT COUNT(*) = 11 FROM information_schema.columns
              WHERE table_schema=current_schema()
                AND table_name='whatsapp_group_connection_scope_audits')
            AND to_regclass(format('%I.%I', current_schema(),
              'whatsapp_group_connection_scope_audits_connection_request_key')) IS NOT NULL
            AND to_regclass(format('%I.%I', current_schema(),
              'whatsapp_group_connection_scope_audits_connection_created_idx')) IS NOT NULL
            AND to_regclass(format('%I.%I', current_schema(),
              'whatsapp_group_connection_scope_audits_actor_created_idx')) IS NOT NULL
            AND (SELECT COUNT(*) = 4 FROM pg_constraint WHERE conname IN (
              'whatsapp_group_connection_scope_audits_action_check',
              'whatsapp_group_connection_scope_audits_state_check',
              'whatsapp_group_connection_scope_audits_version_check',
              'whatsapp_group_connection_scope_audits_connection_fkey'))
            AND COALESCE((SELECT column_default = 'false' FROM information_schema.columns
              WHERE table_schema=current_schema() AND table_name='whatsapp_connections'
                AND column_name='groupsAuthorized'), false)
            AND COALESCE((SELECT column_default = '0' FROM information_schema.columns
              WHERE table_schema=current_schema() AND table_name='whatsapp_connections'
                AND column_name='groupsAuthorizationVersion'), false) AS "stage75",
          EXISTS (SELECT 1 FROM information_schema.columns
            WHERE table_schema=current_schema() AND table_name='whatsapp_connections'
              AND column_name IN ('groupsAuthorized','groupsAuthorizationVersion',
                'groupsAuthorizedAt','groupsAuthorizedByUserId'))
            OR to_regclass(format('%I.%I', current_schema(),
              'whatsapp_group_connection_scope_audits')) IS NOT NULL AS "any75"
      `);
      if (!structure) throw new Error('Inspecao estrutural nao retornou resultado.');
      return { rows, structure };
    });

    const byName = new Map(result.rows.map((row) => [row.name, row]));
    const valid = MIGRATIONS.map((name) => {
      const row = byName.get(name);
      return Boolean(row?.finished && !row.failed && row.checksum === expected[name]);
    });
    const migration75Absent = !byName.has(MIGRATIONS[1]);
    let state = 'INCOMPATIBLE_OR_PARTIAL';
    if (valid[0] && result.structure.stage74 && migration75Absent && !result.structure.any75)
      state = 'SCHEMA_74_CONFIRMED';
    else if (valid.every(Boolean) && result.structure.stage74 && result.structure.stage75)
      state = 'SCHEMA_75_CONFIRMED';

    console.info(
      JSON.stringify(
        {
          state,
          readOnly: true,
          migrations: MIGRATIONS.map((name, index) => ({
            name,
            expectedChecksum: expected[name],
            row: byName.get(name) ?? null,
            structural: index === 0 ? result.structure.stage74 : result.structure.stage75,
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
