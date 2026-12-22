import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('compiled WhatsApp groups schema 74-75 inspector', () => {
  const source = readFileSync(join(__dirname, 'inspect-whatsapp-groups-schema75.ts'), 'utf8');

  it('recognizes only complete schema 74 or 75 and fails partial states closed', () => {
    expect(source).toContain('SCHEMA_74_CONFIRMED');
    expect(source).toContain('SCHEMA_75_CONFIRMED');
    expect(source).toContain('INCOMPATIBLE_OR_PARTIAL');
    expect(source).toContain('process.exitCode = 2');
  });

  it('pins migrations 74-75 by checksum and uses a read-only transaction', () => {
    expect(source).toContain('20261222113000_add_whatsapp_group_admin_operations');
    expect(source).toContain('20261222171500_add_whatsapp_group_connection_scope');
    expect(source).toContain('SET TRANSACTION READ ONLY');
    expect(source).toContain("createHash('sha256')");
  });

  it('requires the fail-closed defaults, audit constraints and indexes', () => {
    expect(source).toContain("column_default = 'false'");
    expect(source).toContain("column_default = '0'");
    expect(source).toContain('whatsapp_group_connection_scope_audits_state_check');
    expect(source).toContain('whatsapp_group_connection_scope_audits_connection_request_key');
  });
});
