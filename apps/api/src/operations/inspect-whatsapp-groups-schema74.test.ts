import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('compiled WhatsApp groups schema 71-74 inspector', () => {
  const source = readFileSync(join(__dirname, 'inspect-whatsapp-groups-schema74.ts'), 'utf8');

  it('recognizes every supported schema state and fails partial states closed', () => {
    for (const state of [71, 72, 73, 74]) {
      expect(source).toContain(`SCHEMA_${state}_CONFIRMED`);
    }
    expect(source).toContain('INCOMPATIBLE_OR_PARTIAL');
    expect(source).toContain('process.exitCode = 2');
  });

  it('pins migrations 72-74 by checksum and uses a read-only transaction', () => {
    expect(source).toContain('20261221140000_add_whatsapp_group_messages_retention');
    expect(source).toContain('20261221215000_add_whatsapp_group_send_state');
    expect(source).toContain('20261222113000_add_whatsapp_group_admin_operations');
    expect(source).toContain('SET TRANSACTION READ ONLY');
    expect(source).toContain("createHash('sha256')");
  });
});
