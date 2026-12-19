import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';

describe('AUTH_ACCOUNT_MANAGEMENT1 rollback safety', () => {
  it('proves that secret rotation invalidates every token signed before rollback', async () => {
    const previous = new JwtService({ secret: 'previous-secret-with-at-least-32-characters' });
    const rollback = new JwtService({ secret: 'rollback-secret-with-at-least-32-characters!' });
    const token = await previous.signAsync({ sub: 'user-id' });

    await expect(rollback.verifyAsync(token)).rejects.toMatchObject({ name: 'JsonWebTokenError' });
  });

  it('makes secret rotation and seed prohibition explicit in the executable runbook', () => {
    const runbook = readFileSync(
      resolve(process.cwd(), '../../docs/project/AUTH-ACCOUNT-MANAGEMENT1-RUNBOOK.md'),
      'utf8',
    );
    expect(runbook).toContain('**new** strong `JWT_SECRET`');
    expect(runbook).toContain("Do not run the previous runtime's seed.");
    expect(runbook).toContain('rollback is blocked');
  });
});
