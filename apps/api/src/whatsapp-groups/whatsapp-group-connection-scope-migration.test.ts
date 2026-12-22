import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WhatsApp group connection scope migration 75', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../prisma/migrations/20261222171500_add_whatsapp_group_connection_scope/migration.sql',
    ),
    'utf8',
  );

  it('is additive, fail-closed and versioned', () => {
    expect(sql).toContain('"groupsAuthorized" BOOLEAN NOT NULL DEFAULT false');
    expect(sql).toContain('"groupsAuthorizationVersion" INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('whatsapp_group_connection_scope_audits');
    expect(sql).toContain('nextVersion" = "previousVersion" + 1');
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
  });

  it('stores only sanitized authorization evidence', () => {
    for (const forbidden of ['token', 'phone', 'jid', 'payload', 'response', 'base64', 'binary']) {
      expect(sql.toLowerCase()).not.toContain(`"${forbidden}"`);
    }
    expect(sql).not.toMatch(/\bBYTEA\b/i);
  });
});
