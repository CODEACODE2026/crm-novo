import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = join(
  process.cwd(),
  'prisma/migrations/20261218011500_add_referral_soft_delete_management/migration.sql',
);
const schemaPath = join(process.cwd(), 'prisma/schema.prisma');

describe('referral soft-delete migration contract', () => {
  it('is transactional and replaces only active referral uniqueness', () => {
    const migration = readFileSync(migrationPath, 'utf8');

    expect(migration.trim().startsWith('BEGIN;')).toBe(true);
    expect(migration.trim().endsWith('COMMIT;')).toBe(true);
    expect(migration).toContain('ADD COLUMN "deletedAt" TIMESTAMP(3)');
    expect(migration).toContain('"referrals_active_referredClientReferenceId_key"');
    expect(migration).toContain('"deletedAt" IS NULL');
    expect(migration).toContain('"referrals_active_legacy_referredClientId_key"');
    expect(migration).toContain('"referrals_supersedesReferralId_fkey"');
    expect(migration).toContain('CREATE TABLE "referral_contingency_events"');
    expect(migration).toContain('"sequence" BIGSERIAL NOT NULL');
    expect(migration).toContain('"referral_contingency_events_idempotencyKey_key"');
    expect(migration).toContain(
      "CREATE TYPE \"ReferralRuntimeState\" AS ENUM ('CONTINGENCY', 'REPLAYING', 'NORMAL')",
    );
    expect(migration).toContain('CREATE TABLE "referral_runtime_control"');
    expect(migration).toContain('"referral_runtime_control_singleton_check"');
    expect(migration).toContain(
      'INSERT INTO "referral_runtime_control" ("id", "state") VALUES (\'GLOBAL\', \'NORMAL\')',
    );
    expect(migration).not.toContain('DROP TABLE');
    expect(migration).not.toContain('DELETE FROM');
  });

  it('keeps payment evidence unique and records deletion and transfer audit actions', () => {
    const migration = readFileSync(migrationPath, 'utf8');
    const schema = readFileSync(schemaPath, 'utf8');

    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'DELETED'");
    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'QUALIFICATION_TRANSFERRED'");
    expect(schema).toContain('qualificationReceivableId String?            @unique');
    expect(schema).toContain('supersedesReferralId      String?            @unique');
    expect(schema).toContain('deletedBy                 User?');
    expect(schema).toContain('model ReferralContingencyEvent');
    expect(schema).toContain('model ReferralRuntimeControl');
  });
});
