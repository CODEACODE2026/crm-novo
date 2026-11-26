import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { WhatsAppRecoveryDiagnosticCoordinationService } from './whatsapp-recovery-diagnostic-coordination.service';

const adminId = '11111111-1111-4111-8111-111111111111';
const referenceKey = 'task8e-shared-coordination-reference-key-minimum-32';

function harness(queryResults: unknown[]) {
  const queryRaw = vi.fn();
  for (const result of queryResults) queryRaw.mockResolvedValueOnce(result);
  const executeRaw = vi.fn().mockResolvedValue(0);
  const tx = { $executeRaw: executeRaw, $queryRaw: queryRaw };
  const prisma = {
    $transaction: vi.fn((operation: (client: typeof tx) => unknown) =>
      operation(tx),
    ),
  };
  const service = new WhatsAppRecoveryDiagnosticCoordinationService(
    prisma as never,
    {
      get: vi.fn((key: string) =>
        key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY'
          ? referenceKey
          : undefined,
      ),
    } as never,
  );
  return { executeRaw, prisma, queryRaw, service, tx };
}

describe('WhatsAppRecoveryDiagnosticCoordinationService', () => {
  it('admits a rate-limited attempt through one shared PostgreSQL transaction', async () => {
    const test = harness([
      [{ configured: true }],
      [{ acquired: true }],
      [{ admitted: 1, cleaned: 0 }],
    ]);

    await expect(test.service.consumeRateLimit(adminId)).resolves.toBeUndefined();
    expect(test.prisma.$transaction).toHaveBeenCalledTimes(1);
    const timeoutSql = test.queryRaw.mock.calls[0]?.[0] as { text: string };
    const lockSql = test.queryRaw.mock.calls[1]?.[0] as { text: string };
    const throttleSql = test.queryRaw.mock.calls[2]?.[0] as { text: string };
    expect(timeoutSql.text).toContain("'lock_timeout'");
    expect(timeoutSql.text).toContain("'statement_timeout'");
    expect(lockSql.text).toContain('pg_advisory_xact_lock');
    expect(throttleSql.text).toContain('clock_timestamp()');
    expect(throttleSql.text).toContain('whatsapp_recovery_diagnostic_throttles');
    expect(`${timeoutSql.text}${lockSql.text}${throttleSql.text}`).not.toContain(
      adminId,
    );
    expect(test.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: 'ReadCommitted',
        maxWait: 5_000,
        timeout: 8_000,
      }),
    );
  });

  it('rejects the fifth shared attempt with a generic 429', async () => {
    const test = harness([
      [{ configured: true }],
      [{ acquired: true }],
      [{ admitted: 0, cleaned: 0 }],
    ]);

    let caught: unknown;
    try {
      await test.service.consumeRateLimit(adminId);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect(caught).toMatchObject({ status: 429 });
    expect(JSON.stringify((caught as HttpException).getResponse())).not.toContain(
      adminId,
    );
  });

  it('fails closed when shared admission is unavailable or malformed', async () => {
    const databaseFailure = harness([]);
    databaseFailure.prisma.$transaction.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await expect(
      databaseFailure.service.consumeRateLimit(adminId),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const malformed = harness([
      [{ configured: true }],
      [{ acquired: true }],
      [],
    ]);
    await expect(malformed.service.consumeRateLimit(adminId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('fails closed when timeout configuration or timeout setup is invalid', async () => {
    const invalid = harness([]);
    invalid.prisma.$transaction.mockClear();
    const invalidService = new WhatsAppRecoveryDiagnosticCoordinationService(
      invalid.prisma as never,
      {
        get: vi.fn((key: string) => {
          if (key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY') {
            return referenceKey;
          }
          if (key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS') {
            return '9000';
          }
          if (key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_TRANSACTION_TIMEOUT_MS') {
            return '8000';
          }
          return undefined;
        }),
      } as never,
    );
    await expect(invalidService.consumeRateLimit(adminId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(invalid.prisma.$transaction).not.toHaveBeenCalled();

    const setupFailure = harness([]);
    setupFailure.queryRaw.mockReset().mockResolvedValueOnce([{ configured: false }]);
    await expect(
      setupFailure.service.consumeRateLimit(adminId),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('holds per-admin and one global slot in the same read-only transaction', async () => {
    const test = harness([
      [{}],
      [{ acquired: true }],
      [{ acquired: true }],
    ]);
    const operation = vi.fn().mockResolvedValue('done');

    await expect(
      test.service.runExclusive(
        adminId,
        { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
        operation,
      ),
    ).resolves.toBe('done');
    expect(test.executeRaw).toHaveBeenCalledTimes(1);
    expect((test.executeRaw.mock.calls[0]?.[0] as { text: string }).text).toContain(
      'SET TRANSACTION READ ONLY',
    );
    expect(operation).toHaveBeenCalledWith(test.tx);
    expect(test.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead', timeout: 8_000 }),
    );
  });

  it('rejects duplicate admin or exhausted global slots before evaluation', async () => {
    const duplicateAdmin = harness([[{}], [{ acquired: false }]]);
    const operation = vi.fn();
    await expect(
      duplicateAdmin.service.runExclusive(
        adminId,
        { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
        operation,
      ),
    ).rejects.toMatchObject({ status: 429 });
    expect(operation).not.toHaveBeenCalled();

    const fullGlobal = harness([
      [{}],
      [{ acquired: true }],
      [{ acquired: false }],
      [{ acquired: false }],
    ]);
    await expect(
      fullGlobal.service.runExclusive(
        adminId,
        { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
        operation,
      ),
    ).rejects.toMatchObject({ status: 429 });
    expect(operation).not.toHaveBeenCalled();
  });

  it('fails closed on ambiguous lock evidence', async () => {
    const test = harness([[{}], []]);
    await expect(
      test.service.runExclusive(
        adminId,
        { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
        vi.fn(),
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
