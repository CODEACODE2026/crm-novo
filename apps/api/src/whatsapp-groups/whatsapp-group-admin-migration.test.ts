import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WhatsApp group admin migration 74', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../prisma/migrations/20261222113000_add_whatsapp_group_admin_operations/migration.sql',
    ),
    'utf8',
  );

  it('adds a sanitized lifecycle ledger and serializes unresolved scopes', () => {
    expect(sql).toContain('whatsapp_group_admin_operations');
    expect(sql).toContain("WHERE \"status\" IN ('PENDING', 'UNCERTAIN')");
    expect(sql).toContain('payloadFingerprint');
    expect(sql).toContain('targetDigests');
    expect(sql).toContain('lastStateCheckedAt');
  });

  it('cannot persist raw phones, names, descriptions, images or provider payloads', () => {
    for (const forbiddenColumn of [
      'phone',
      'phones',
      'name',
      'description',
      'image',
      'details',
      'response',
      'base64',
      'binary',
    ]) {
      expect(sql).not.toContain(`"${forbiddenColumn}"`);
    }
    expect(sql).not.toMatch(/\bBYTEA\b/i);
  });
});
