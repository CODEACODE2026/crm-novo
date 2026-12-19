import { describe, expect, it } from 'vitest';
import type { Response } from 'express';
import { AuthService } from './auth.service';

function serviceFor(nodeEnv: 'production' | 'development') {
  return new AuthService(
    {} as never,
    {} as never,
    {
      get: (key: string, fallback?: string) => (key === 'NODE_ENV' ? nodeEnv : fallback),
    } as never,
    {} as never,
  );
}

const tokens = {
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  user: {
    id: 'user-id',
    name: 'Admin',
    email: 'admin@example.com',
    role: 'ADMIN' as const,
    authVersion: 1,
    sessionId: 'session-id',
    sessionFamilyId: 'family-id',
  },
};

describe('AuthService cookie policy', () => {
  it('sets separate cross-site compatible HttpOnly cookies in production', () => {
    const cookies: Array<{ name: string; options: Record<string, unknown> }> = [];
    const response = {
      cookie: (name: string, _value: string, options: Record<string, unknown>) =>
        cookies.push({ name, options }),
    } as unknown as Response;

    serviceFor('production').setSessionCookies(response, tokens);

    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toMatchObject({
      name: 'crm_novo_auth',
      options: { httpOnly: true, secure: true, sameSite: 'none', path: '/' },
    });
    expect(cookies[1]).toMatchObject({
      name: 'crm_novo_refresh',
      options: { httpOnly: true, secure: true, sameSite: 'none', path: '/auth' },
    });
  });

  it('uses local-friendly cookies outside production', () => {
    const cookies: unknown[] = [];
    const response = {
      cookie: (_name: string, _value: string, options: unknown) => cookies.push(options),
    } as unknown as Response;

    serviceFor('development').setSessionCookies(response, tokens);

    expect(cookies).toHaveLength(2);
    expect(cookies).toEqual([
      expect.objectContaining({ httpOnly: true, secure: false, sameSite: 'lax', path: '/' }),
      expect.objectContaining({ httpOnly: true, secure: false, sameSite: 'lax', path: '/auth' }),
    ]);
  });

  it('clears both production cookies with matching paths', () => {
    const clearCookies: Array<{ name: string; options: Record<string, unknown> }> = [];
    const response = {
      clearCookie: (name: string, options: Record<string, unknown>) =>
        clearCookies.push({ name, options }),
    } as unknown as Response;

    serviceFor('production').clearSessionCookies(response);

    expect(clearCookies).toHaveLength(2);
    expect(clearCookies[0]).toMatchObject({
      name: 'crm_novo_auth',
      options: { secure: true, sameSite: 'none', path: '/' },
    });
    expect(clearCookies[1]).toMatchObject({
      name: 'crm_novo_refresh',
      options: { secure: true, sameSite: 'none', path: '/auth' },
    });
  });
});
