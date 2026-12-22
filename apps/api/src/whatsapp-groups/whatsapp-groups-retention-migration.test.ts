import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WhatsApp Groups migration 72', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma/migrations/20261221140000_add_whatsapp_group_messages_retention/migration.sql',
    ),
    'utf8',
  );

  it('is additive, indexed and contains no media binary/base64 column', () => {
    expect(sql).toContain('CREATE TABLE "whatsapp_groups"');
    expect(sql).toContain('CREATE TABLE "whatsapp_group_messages"');
    expect(sql).toContain('"retentionPolicy"');
    expect(sql).toContain('"expiresAt"');
    expect(sql).not.toMatch(/BYTEA|base64|mediaKey|directPath/i);
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM/i);
  });

  it('has the dedupe, cursor and cleanup indexes required by runtime', () => {
    expect(sql).toContain('whatsapp_group_messages_whatsAppConnectionId_groupId_eventIdentity_key');
    expect(sql).toContain('whatsapp_group_messages_groupId_occurredAt_id_idx');
    expect(sql).toContain('whatsapp_group_messages_expiresAt_id_idx');
  });
});
