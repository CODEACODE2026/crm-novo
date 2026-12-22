import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.validation';

const strongSecret = '12345678901234567890123456789012';

function productionEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://crm:secret@db.internal:5432/crm?schema=public',
    JWT_SECRET: strongSecret,
    CORS_ORIGIN: 'https://crm.example.com',
    WHATSAPP_TOKEN_ENCRYPTION_KEY: strongSecret,
    KIRAGO_WEBHOOK_TOKEN: `${strongSecret}-webhook`,
    BILLING_SCHEDULER_ENABLED: 'false',
    RECOVERY_SCHEDULER_ENABLED: 'false',
    PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED: 'false',
    CRM_API_PUBLIC_URL: 'https://api.example.com',
    ...overrides,
  };
}

describe('validateEnv', () => {
  it.each([
    'WHATSAPP_GROUPS_SEND_TEXT_ENABLED',
    'WHATSAPP_GROUPS_SEND_MEDIA_ENABLED',
    'WHATSAPP_GROUPS_SEND_STICKER_ENABLED',
    'WHATSAPP_GROUPS_MEDIA_DOWNLOAD_ENABLED',
    'WHATSAPP_GROUPS_ADMIN_CREATE_ENABLED',
    'WHATSAPP_GROUPS_ADMIN_PARTICIPANTS_ENABLED',
    'WHATSAPP_GROUPS_ADMIN_EDIT_ENABLED',
    'WHATSAPP_GROUPS_ADMIN_LEAVE_ENABLED',
  ])('keeps %s disabled by default and validates the kill switch', (key) => {
    expect(validateEnv({ NODE_ENV: 'test' })[key]).toBeUndefined();
    expect(validateEnv({ [key]: 'false' })).toMatchObject({ [key]: 'false' });
    expect(() => validateEnv({ [key]: 'yes' })).toThrow(`${key} deve ser true ou false.`);
  });

  it('validates bounded private group-media cache configuration', () => {
    expect(
      validateEnv({
        WHATSAPP_GROUPS_MEDIA_CACHE_TTL_SECONDS: '300',
        WHATSAPP_GROUPS_MEDIA_CACHE_MAX_ENTRIES: '500',
        WHATSAPP_GROUPS_MEDIA_CACHE_MAX_BYTES: '67108864',
        WHATSAPP_GROUPS_MEDIA_MAX_FILE_BYTES: '16777216',
      }),
    ).toMatchObject({ WHATSAPP_GROUPS_MEDIA_CACHE_TTL_SECONDS: '300' });
    expect(() => validateEnv({ WHATSAPP_GROUPS_MEDIA_CACHE_TTL_SECONDS: '10' })).toThrow(
      'WHATSAPP_GROUPS_MEDIA_CACHE_TTL_SECONDS deve estar entre 30 e 3600.',
    );
  });

  it.each(['NORMAL', 'SCHEMA67_CONTINGENCY_READ_ONLY'])(
    'accepts REFERRAL_RUNTIME_MODE=%s',
    (value) => {
      expect(validateEnv({ REFERRAL_RUNTIME_MODE: value })).toMatchObject({
        REFERRAL_RUNTIME_MODE: value,
      });
    },
  );

  it('rejects an unknown referral runtime mode', () => {
    expect(() => validateEnv({ REFERRAL_RUNTIME_MODE: 'LEGACY' })).toThrow(
      'REFERRAL_RUNTIME_MODE deve ser um de: NORMAL, SCHEMA67_CONTINGENCY_READ_ONLY.',
    );
  });

  it('defaults the international phone feature to disabled when absent', () => {
    expect(validateEnv({ NODE_ENV: 'test' }).PHONE_INTERNATIONAL_ENABLED).toBeUndefined();
  });

  it.each(['true', 'false'])('accepts PHONE_INTERNATIONAL_ENABLED=%s', (value) => {
    expect(validateEnv({ PHONE_INTERNATIONAL_ENABLED: value })).toMatchObject({
      PHONE_INTERNATIONAL_ENABLED: value,
    });
  });

  it('keeps successor preparation apply disabled when the flag is absent', () => {
    expect(
      validateEnv({ NODE_ENV: 'test' }).WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED,
    ).toBeUndefined();
  });

  it.each(['true', 'false'])('accepts WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED=%s', (value) => {
    expect(validateEnv({ WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED: value })).toMatchObject({
      WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED: value,
    });
  });

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects invalid WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED=%j',
    (value) => {
      expect(() => validateEnv({ WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED: value })).toThrow(
        'WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED deve ser true ou false.',
      );
    },
  );

  it.each(['TRUE', '1', 'yes', ''])('rejects invalid PHONE_INTERNATIONAL_ENABLED=%j', (value) => {
    expect(() => validateEnv({ PHONE_INTERNATIONAL_ENABLED: value })).toThrow(
      'PHONE_INTERNATIONAL_ENABLED deve ser true ou false.',
    );
  });

  it('keeps the apply predecessor allowlist empty by default and accepts unique UUIDv4 values', () => {
    const key = 'WHATSAPP_SUCCESSOR_PREPARATION_APPLY_PREDECESSOR_ALLOWLIST';
    const value = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa,bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    expect(validateEnv({ NODE_ENV: 'test' })[key]).toBeUndefined();
    expect(validateEnv({ [key]: value })).toMatchObject({ [key]: value });
  });

  it.each([
    'not-a-uuid',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa,',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa,aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  ])('rejects invalid apply predecessor allowlist=%j', (value) => {
    expect(() =>
      validateEnv({
        WHATSAPP_SUCCESSOR_PREPARATION_APPLY_PREDECESSOR_ALLOWLIST: value,
      }),
    ).toThrow('deve conter UUIDv4 unicos');
  });

  it('keeps the future Billing pilot allowlist disabled when absent and accepts UUIDv4 pairs', () => {
    const key = 'WHATSAPP_SUCCESSOR_PREPARATION_FUTURE_BILLING_PILOT_ALLOWLIST';
    const pair = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    expect(validateEnv({ NODE_ENV: 'test' })[key]).toBeUndefined();
    expect(validateEnv({ [key]: pair })).toMatchObject({ [key]: pair });
  });

  it.each([
    'not-a-pair',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:not-a-uuid',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb,aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  ])('rejects invalid future Billing pilot allowlist=%j', (value) => {
    expect(() =>
      validateEnv({
        WHATSAPP_SUCCESSOR_PREPARATION_FUTURE_BILLING_PILOT_ALLOWLIST: value,
      }),
    ).toThrow('deve conter pares UUIDv4');
  });

  it.each(['true', 'false'])('accepts PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED=%s', (value) => {
    expect(validateEnv({ PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED: value })).toMatchObject({
      PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED: value,
    });
  });

  it.each(['true', 'false'])('accepts PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED=%s', (value) => {
    expect(validateEnv({ PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED: value })).toMatchObject({
      PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED: value,
    });
  });

  it.each(['TEXT', 'MEDIA', 'VOICE'] as const)(
    'keeps global manual %s disabled when absent and validates its kill switch',
    (operation) => {
      const key = `PHONE_GLOBAL_MANUAL_${operation}_ENABLED`;
      expect(validateEnv({ NODE_ENV: 'test' })[key]).toBeUndefined();
      expect(validateEnv({ [key]: 'true' })).toMatchObject({ [key]: 'true' });
      expect(() => validateEnv({ [key]: 'yes' })).toThrow(`${key} deve ser true ou false.`);
    },
  );

  it('keeps global message actions disabled when absent and validates its kill switch', () => {
    const key = 'PHONE_GLOBAL_MESSAGE_ACTIONS_ENABLED';
    expect(validateEnv({ NODE_ENV: 'test' })[key]).toBeUndefined();
    expect(validateEnv({ [key]: 'false' })).toMatchObject({ [key]: 'false' });
    expect(() => validateEnv({ [key]: '1' })).toThrow(`${key} deve ser true ou false.`);
  });

  it.each(['MEDIA', 'VOICE'] as const)(
    'defaults international manual %s and its country allowlist to disabled',
    (operation) => {
      const env = validateEnv({ NODE_ENV: 'test' });
      expect(env[`PHONE_INTERNATIONAL_MANUAL_${operation}_ENABLED`]).toBeUndefined();
      expect(env[`PHONE_INTERNATIONAL_MANUAL_${operation}_COUNTRIES`]).toBeUndefined();
    },
  );

  it.each(['MEDIA', 'VOICE'] as const)(
    'accepts the controlled international manual %s configuration',
    (operation) => {
      expect(
        validateEnv({
          [`PHONE_INTERNATIONAL_MANUAL_${operation}_ENABLED`]: 'true',
          [`PHONE_INTERNATIONAL_MANUAL_${operation}_COUNTRIES`]: ' US,US, PT ',
        }),
      ).toMatchObject({
        [`PHONE_INTERNATIONAL_MANUAL_${operation}_ENABLED`]: 'true',
        [`PHONE_INTERNATIONAL_MANUAL_${operation}_COUNTRIES`]: ' US,US, PT ',
      });
    },
  );

  it.each(['MEDIA', 'VOICE'] as const)(
    'rejects invalid international manual %s configuration',
    (operation) => {
      expect(() =>
        validateEnv({ [`PHONE_INTERNATIONAL_MANUAL_${operation}_ENABLED`]: 'yes' }),
      ).toThrow(`PHONE_INTERNATIONAL_MANUAL_${operation}_ENABLED deve ser true ou false.`);
      expect(() =>
        validateEnv({ [`PHONE_INTERNATIONAL_MANUAL_${operation}_COUNTRIES`]: 'US, pt' }),
      ).toThrow(
        `PHONE_INTERNATIONAL_MANUAL_${operation}_COUNTRIES deve conter codigos ISO alpha-2 maiusculos separados por virgula.`,
      );
    },
  );

  it.each(['true', 'false'])('accepts PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED=%s', (value) => {
    expect(validateEnv({ PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED: value })).toMatchObject({
      PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED: value,
    });
  });

  it.each(['true', 'false'])('accepts PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED=%s', (value) => {
    expect(validateEnv({ PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED: value })).toMatchObject({
      PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED: value,
    });
  });

  it.each(['true', 'false'])('accepts PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED=%s', (value) => {
    expect(validateEnv({ PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED: value })).toMatchObject({
      PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED: value,
    });
  });

  it('defaults international PIX buttons and their country allowlist to disabled', () => {
    const env = validateEnv({ NODE_ENV: 'test' });
    expect(env.PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED).toBeUndefined();
    expect(env.PHONE_INTERNATIONAL_PIX_BUTTONS_COUNTRIES).toBeUndefined();
  });

  it('accepts a controlled international PIX buttons country allowlist', () => {
    expect(validateEnv({ PHONE_INTERNATIONAL_PIX_BUTTONS_COUNTRIES: ' US,US, PT ' })).toMatchObject(
      {
        PHONE_INTERNATIONAL_PIX_BUTTONS_COUNTRIES: ' US,US, PT ',
      },
    );
  });

  it.each(['us', 'USA', 'US, pt', 'US,,PT'])(
    'rejects invalid international PIX buttons country allowlist %j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_PIX_BUTTONS_COUNTRIES: value })).toThrow(
        'PHONE_INTERNATIONAL_PIX_BUTTONS_COUNTRIES deve conter codigos ISO alpha-2 maiusculos separados por virgula.',
      );
    },
  );

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects invalid PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED=%j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED: value })).toThrow(
        'PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED deve ser true ou false.',
      );
    },
  );

  it.each(['true', 'false'])('accepts PHONE_INTERNATIONAL_BILLING_ENABLED=%s', (value) => {
    expect(validateEnv({ PHONE_INTERNATIONAL_BILLING_ENABLED: value })).toMatchObject({
      PHONE_INTERNATIONAL_BILLING_ENABLED: value,
    });
  });

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects invalid PHONE_INTERNATIONAL_BILLING_ENABLED=%j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_BILLING_ENABLED: value })).toThrow(
        'PHONE_INTERNATIONAL_BILLING_ENABLED deve ser true ou false.',
      );
    },
  );

  it('accepts a controlled international Billing country allowlist', () => {
    expect(validateEnv({ PHONE_INTERNATIONAL_BILLING_COUNTRIES: 'US,PT' })).toMatchObject({
      PHONE_INTERNATIONAL_BILLING_COUNTRIES: 'US,PT',
    });
  });

  it('accepts spaces and duplicate valid countries without broadening the allowlist', () => {
    expect(validateEnv({ PHONE_INTERNATIONAL_BILLING_COUNTRIES: ' US,US, PT ' })).toMatchObject({
      PHONE_INTERNATIONAL_BILLING_COUNTRIES: ' US,US, PT ',
    });
  });

  it.each(['us', 'USA', 'US, pt', 'US,,PT'])(
    'rejects invalid international Billing country allowlist %j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_BILLING_COUNTRIES: value })).toThrow(
        'PHONE_INTERNATIONAL_BILLING_COUNTRIES deve conter codigos ISO alpha-2 maiusculos separados por virgula.',
      );
    },
  );

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects invalid PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED=%j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED: value })).toThrow(
        'PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED deve ser true ou false.',
      );
    },
  );

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects invalid PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED=%j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED: value })).toThrow(
        'PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED deve ser true ou false.',
      );
    },
  );

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects invalid PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED=%j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED: value })).toThrow(
        'PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED deve ser true ou false.',
      );
    },
  );

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects invalid PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED=%j',
    (value) => {
      expect(() => validateEnv({ PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED: value })).toThrow(
        'PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED deve ser true ou false.',
      );
    },
  );
  it('accepts a complete production env', () => {
    const env = productionEnv();

    expect(validateEnv(env)).toBe(env);
  });

  it('accepts explicit fail-closed Mercado Pago test configuration', () => {
    expect(
      validateEnv({
        MERCADO_PAGO_ENABLED: 'false',
        MERCADO_PAGO_ENVIRONMENT: 'TEST',
        MERCADO_PAGO_HTTP_TIMEOUT_MS: '8000',
        MERCADO_PAGO_WEBHOOK_MAX_AGE_MS: '86400000',
        MERCADO_PAGO_WEBHOOK_FUTURE_TOLERANCE_MS: '300000',
        MERCADO_PAGO_WEBHOOK_LEASE_MS: '120000',
      }),
    ).toMatchObject({
      MERCADO_PAGO_ENABLED: 'false',
      MERCADO_PAGO_ENVIRONMENT: 'TEST',
    });
  });

  it.each([
    'MERCADO_PAGO_WEBHOOK_MAX_AGE_MS',
    'MERCADO_PAGO_WEBHOOK_FUTURE_TOLERANCE_MS',
    'MERCADO_PAGO_WEBHOOK_LEASE_MS',
  ])('rejects an invalid %s', (key) => {
    expect(() => validateEnv({ [key]: '999' })).toThrow(`${key} deve ser inteiro`);
    expect(() => validateEnv({ [key]: 'not-a-number' })).toThrow(`${key} deve ser inteiro`);
  });

  it('requires an explicit environment when Mercado Pago is enabled', () => {
    expect(() => validateEnv({ MERCADO_PAGO_ENABLED: 'true' })).toThrow(
      'MERCADO_PAGO_ENVIRONMENT e obrigatorio',
    );
  });

  it.each(['sandbox', 'prod', ''])('rejects invalid Mercado Pago environment %j', (value) => {
    expect(() => validateEnv({ MERCADO_PAGO_ENVIRONMENT: value })).toThrow();
  });

  it('allows the official APRO simulator only with an explicit TEST environment', () => {
    expect(
      validateEnv({
        MERCADO_PAGO_ENVIRONMENT: 'TEST',
        MERCADO_PAGO_SANDBOX_APRO_ENABLED: 'true',
      }),
    ).toMatchObject({
      MERCADO_PAGO_ENVIRONMENT: 'TEST',
      MERCADO_PAGO_SANDBOX_APRO_ENABLED: 'true',
    });

    expect(() =>
      validateEnv({
        MERCADO_PAGO_ENVIRONMENT: 'PRODUCTION',
        MERCADO_PAGO_SANDBOX_APRO_ENABLED: 'true',
      }),
    ).toThrow('MERCADO_PAGO_SANDBOX_APRO_ENABLED exige MERCADO_PAGO_ENVIRONMENT=TEST.');
  });

  it.each([
    [
      'billing true / recovery false',
      { BILLING_SCHEDULER_ENABLED: 'true', RECOVERY_SCHEDULER_ENABLED: 'false' },
    ],
    [
      'billing false / recovery true',
      { BILLING_SCHEDULER_ENABLED: 'false', RECOVERY_SCHEDULER_ENABLED: 'true' },
    ],
    [
      'billing false / recovery false',
      { BILLING_SCHEDULER_ENABLED: 'false', RECOVERY_SCHEDULER_ENABLED: 'false' },
    ],
    [
      'billing true / recovery true',
      { BILLING_SCHEDULER_ENABLED: 'true', RECOVERY_SCHEDULER_ENABLED: 'true' },
    ],
  ])('accepts explicit production scheduler flags: %s', (_label, overrides) => {
    const env = productionEnv(overrides);

    expect(validateEnv(env)).toBe(env);
  });

  it.each([
    ['weak JWT secret', { JWT_SECRET: 'secret' }],
    ['wildcard CORS', { CORS_ORIGIN: '*' }],
    ['HTTP production CORS', { CORS_ORIGIN: 'http://crm.example.com' }],
    ['missing billing scheduler flag', { BILLING_SCHEDULER_ENABLED: undefined }],
    ['missing recovery scheduler flag', { RECOVERY_SCHEDULER_ENABLED: undefined }],
    [
      'missing PIX uncertain recovery worker flag',
      { PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED: undefined },
    ],
    ['empty billing scheduler flag', { BILLING_SCHEDULER_ENABLED: '' }],
    ['empty recovery scheduler flag', { RECOVERY_SCHEDULER_ENABLED: '' }],
    ['empty PIX recovery worker flag', { PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED: '' }],
    ['uppercase billing scheduler true', { BILLING_SCHEDULER_ENABLED: 'TRUE' }],
    ['uppercase recovery scheduler true', { RECOVERY_SCHEDULER_ENABLED: 'TRUE' }],
    ['uppercase billing scheduler false', { BILLING_SCHEDULER_ENABLED: 'FALSE' }],
    ['uppercase recovery scheduler false', { RECOVERY_SCHEDULER_ENABLED: 'FALSE' }],
    ['zero billing scheduler flag', { BILLING_SCHEDULER_ENABLED: '0' }],
    ['zero recovery scheduler flag', { RECOVERY_SCHEDULER_ENABLED: '0' }],
    ['invalid billing scheduler flag', { BILLING_SCHEDULER_ENABLED: 'yes' }],
    ['invalid recovery scheduler flag', { RECOVERY_SCHEDULER_ENABLED: 'enabled' }],
    ['invalid PIX recovery worker flag', { PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED: 'enabled' }],
    ['missing Kirago webhook token', { KIRAGO_WEBHOOK_TOKEN: undefined }],
    ['invalid provider encryption key', { WHATSAPP_TOKEN_ENCRYPTION_KEY: 'short' }],
  ])('rejects production env with %s', (_label, overrides) => {
    expect(() => validateEnv(productionEnv(overrides))).toThrow();
  });

  it.each([
    [
      'billing true / recovery missing',
      { BILLING_SCHEDULER_ENABLED: 'true', RECOVERY_SCHEDULER_ENABLED: undefined },
    ],
    [
      'billing missing / recovery false',
      { BILLING_SCHEDULER_ENABLED: undefined, RECOVERY_SCHEDULER_ENABLED: 'false' },
    ],
  ])('rejects production env with one scheduler flag missing: %s', (_label, overrides) => {
    expect(() => validateEnv(productionEnv(overrides))).toThrow();
  });
});
