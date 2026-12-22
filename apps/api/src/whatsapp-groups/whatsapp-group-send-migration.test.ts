import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WhatsApp Groups migration 73', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma/migrations/20261221215000_add_whatsapp_group_send_state/migration.sql',
    ),
    'utf8',
  );

  it('adds only isolated send identity and state without media secrets or binary storage', () => {
    expect(sql).toContain('"WhatsAppGroupSendStatus"');
    expect(sql).toContain('"sendRequestId"');
    expect(sql).toContain('"sendPayloadFingerprint"');
    expect(sql).toContain('"sendStatus"');
    expect(sql).not.toMatch(/BYTEA|base64|mediaKey|directPath|fileSha/i);
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM/i);
  });

  it('enforces request idempotency and outbound-only send state', () => {
    expect(sql).toContain('whatsapp_group_messages_connection_group_send_request_key');
    expect(sql).toContain('whatsapp_group_messages_send_state_check');
    expect(sql).toContain('"direction" = \'OUTBOUND\'');
  });
});
