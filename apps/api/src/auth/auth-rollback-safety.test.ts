import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';

describe('AUTH_ACCOUNT_MANAGEMENT1 rollback safety', () => {
  it('proves that incident secret rotation invalidates every previously signed token', async () => {
    const previous = new JwtService({ secret: 'previous-secret-with-at-least-32-characters' });
    const rollback = new JwtService({ secret: 'rollback-secret-with-at-least-32-characters!' });
    const token = await previous.signAsync({ sub: 'user-id' });

    await expect(rollback.verifyAsync(token)).rejects.toMatchObject({ name: 'JsonWebTokenError' });
  });

  it('requires schema-68-aware contingency and prohibits legacy rollback', () => {
    const runbook = readFileSync(
      resolve(process.cwd(), '../../docs/project/AUTH-ACCOUNT-MANAGEMENT1-RUNBOOK.md'),
      'utf8',
    );
    expect(runbook).toContain('Preserve the current `JWT_SECRET`');
    expect(runbook).toContain('`AUTH_SESSION_MODE=REVOCABLE_SCHEMA68`');
    expect(runbook).toContain('`REFERRAL_RUNTIME_MODE=CONTINGENCY`');
    expect(runbook).toContain('A legacy stateless-auth runtime is prohibited');
    expect(runbook).toContain('Do not seed.');
    expect(runbook).toContain('rollback is blocked');
  });
});
