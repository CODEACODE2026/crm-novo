import { describe, expect, it } from 'vitest';
import { assertNewPasswordPolicy, passwordFitsBcrypt } from './password-policy';

describe('account password policy', () => {
  it('accepts a strong password that fits the bcrypt byte boundary', () => {
    expect(passwordFitsBcrypt('StrongPassword!234')).toBe(true);
    expect(() => assertNewPasswordPolicy('StrongPassword!234')).not.toThrow();
  });

  it('rejects multibyte input beyond 72 bytes instead of truncating it', () => {
    const password = '🔐'.repeat(19);
    expect(passwordFitsBcrypt(password)).toBe(false);
    expect(() => assertNewPasswordPolicy(password)).toThrow('72 bytes');
  });
});
