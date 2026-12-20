import 'dotenv/config';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';

const MIGRATIONS = [
  '20261219233000_add_pix_remote_result_state',
  '20261220004500_add_pix_recovery_reviews',
  '20261220013000_add_pix_automatic_recovery',
] as const;

type InspectionRow = {
  name: string;
  finished: boolean;
  failed: boolean;
  checksum: string | null;
};

type ObjectRow = {
  stage69: boolean;
  stage70: boolean;
  stage71: boolean;
  any69: boolean;
  any70: boolean;
  any71: boolean;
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
    const rows = await prisma.$queryRaw<InspectionRow[]>(Prisma.sql`
      SELECT migration_name AS name,
        finished_at IS NOT NULL AND rolled_back_at IS NULL AS finished,
        finished_at IS NULL OR rolled_back_at IS NOT NULL AS failed,
        checksum
      FROM "_prisma_migrations"
      WHERE migration_name IN (${Prisma.join([...MIGRATIONS])})
      ORDER BY migration_name
    `);
    const [objects] = await prisma.$queryRaw<ObjectRow[]>(Prisma.sql`
      SELECT
        (SELECT COUNT(*) = 6 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='payment_intents' AND column_name IN ('remoteState','remoteAttemptedAt','remoteUncertainAt','remoteConfirmedAt','remoteLastErrorCode','remoteLastErrorMessage'))
          AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='payment_provider_credentials' AND column_name='providerAccountIdHash')
          AND (SELECT COUNT(*) = 6 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='payment_intent_remote_events')
          AND EXISTS (SELECT 1 FROM pg_type WHERE typname='PaymentIntentRemoteState')
          AND to_regclass(format('%I.%I', current_schema(), 'payment_intent_remote_events_paymentIntentId_createdAt_idx')) IS NOT NULL
          AND to_regclass(format('%I.%I', current_schema(), 'payment_intent_remote_events_type_createdAt_idx')) IS NOT NULL
          AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname='payment_intent_remote_events_paymentIntentId_fkey') AS "stage69",
        (SELECT COUNT(*) = 19 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='payment_intent_recovery_reviews')
          AND EXISTS (SELECT 1 FROM pg_type WHERE typname='PixRecoveryReviewStatus')
          AND to_regclass(format('%I.%I', current_schema(), 'payment_intent_recovery_reviews_intent_created_idx')) IS NOT NULL
          AND to_regclass(format('%I.%I', current_schema(), 'payment_intent_recovery_reviews_provider_tx_idx')) IS NOT NULL
          AND to_regclass(format('%I.%I', current_schema(), 'payment_intent_recovery_reviews_status_expires_idx')) IS NOT NULL
          AND (SELECT COUNT(*) = 4 FROM pg_constraint WHERE conname IN ('payment_intent_recovery_reviews_paymentIntentId_fkey','payment_intent_recovery_reviews_credentialId_fkey','payment_intent_recovery_reviews_createdByUserId_fkey','payment_intent_recovery_reviews_confirmedByUserId_fkey')) AS "stage70",
        (SELECT COUNT(*) = 14 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='pix_automatic_recovery_jobs')
          AND (SELECT COUNT(*) = 25 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='payment_orphan_webhook_events')
          AND EXISTS (SELECT 1 FROM pg_type WHERE typname='PixAutomaticRecoveryStatus')
          AND EXISTS (SELECT 1 FROM pg_type WHERE typname='PaymentOrphanWebhookStatus')
          AND to_regclass(format('%I.%I', current_schema(), 'pix_automatic_recovery_jobs_paymentIntentId_key')) IS NOT NULL
          AND to_regclass(format('%I.%I', current_schema(), 'payment_orphan_webhook_events_identity_key')) IS NOT NULL
          AND (SELECT COUNT(*) = 2 FROM pg_constraint WHERE conname IN ('pix_automatic_recovery_jobs_paymentIntentId_fkey','payment_orphan_webhook_events_paymentIntentId_fkey')) AS "stage71",
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND ((table_name='payment_intents' AND column_name='remoteState') OR (table_name='payment_provider_credentials' AND column_name='providerAccountIdHash'))) OR to_regclass(format('%I.%I', current_schema(), 'payment_intent_remote_events')) IS NOT NULL OR EXISTS (SELECT 1 FROM pg_type WHERE typname='PaymentIntentRemoteState') AS "any69",
        to_regclass(format('%I.%I', current_schema(), 'payment_intent_recovery_reviews')) IS NOT NULL OR EXISTS (SELECT 1 FROM pg_type WHERE typname='PixRecoveryReviewStatus') AS "any70",
        to_regclass(format('%I.%I', current_schema(), 'pix_automatic_recovery_jobs')) IS NOT NULL OR to_regclass(format('%I.%I', current_schema(), 'payment_orphan_webhook_events')) IS NOT NULL OR EXISTS (SELECT 1 FROM pg_type WHERE typname IN ('PixAutomaticRecoveryStatus','PaymentOrphanWebhookStatus')) AS "any71"
    `);
    if (!objects) throw new Error('Inspecao estrutural nao retornou resultado.');
    const byName = new Map(rows.map((row) => [row.name, row]));
    const valid = MIGRATIONS.map((name) => {
      const row = byName.get(name);
      return Boolean(row?.finished && !row.failed && row.checksum === expected[name]);
    });
    const absent = MIGRATIONS.map((name) => !byName.has(name));
    const stages = [objects.stage69, objects.stage70, objects.stage71];
    const any = [objects.any69, objects.any70, objects.any71];
    let state = 'INCOMPATIBLE_OR_PARTIAL';
    if (absent.every(Boolean) && any.every((value) => !value)) state = 'SCHEMA_68_CONFIRMED';
    else if (valid[0] && stages[0] && absent[1] && absent[2] && !any[1] && !any[2])
      state = 'SCHEMA_69_CONFIRMED';
    else if (valid[0] && valid[1] && stages[0] && stages[1] && absent[2] && !any[2])
      state = 'SCHEMA_70_CONFIRMED';
    else if (valid.every(Boolean) && stages.every(Boolean)) state = 'SCHEMA_71_CONFIRMED';

    console.info(
      JSON.stringify(
        {
          state,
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
