import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  join(
    __dirname,
    '../../prisma/migrations/20261216211500_chat_pix_avulso_attempt_lifecycle/migration.sql',
  ),
  'utf8',
);

describe('CHAT-PIX-AVULSO1-FIX2 migration', () => {
  it('is additive and creates the persistent lifecycle and append-only audit tables', () => {
    expect(migration).toContain('CREATE TABLE "manual_charge_conversation_attempts"');
    expect(migration).toContain('CREATE TABLE "manual_charge_conversation_attempt_events"');
    expect(migration).toContain('CREATE TRIGGER "manual_charge_attempt_events_append_only"');
    expect(migration).toContain('BEFORE UPDATE OR DELETE');
    expect(migration).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM/i);
  });

  it('enforces one active attempt per conversation and unique idempotency', () => {
    expect(migration).toContain('"manual_charge_attempts_idempotency_key_key"');
    expect(migration).toContain('"manual_charge_attempts_one_active_conversation_key"');
    expect(migration).toContain("WHERE \"status\" IN ('DRAFT', 'CHARGE_CREATED')");
  });

  it('preserves audit ownership and relational recovery across restart', () => {
    expect(migration).toContain('"manual_charge_attempt_events_attempt_fkey"');
    expect(migration).toContain('"manual_charge_attempts_conversation_fkey"');
    expect(migration).toContain('"manual_charge_attempts_receivable_fkey"');
    expect(migration).toContain('ON DELETE SET NULL');
  });
});
