import {
  BadRequestException,
  NotFoundException,
  RequestTimeoutException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { EvaluateWhatsAppRecoveryDiagnosticDto } from './dto/evaluate-whatsapp-recovery-diagnostic.dto';
import { WhatsAppRecoveryDiagnosticService } from './whatsapp-recovery-diagnostic.service';

const targetConnectionId = '11111111-1111-4111-8111-111111111111';
const predecessorId = '22222222-2222-4222-8222-222222222222';
const secondPredecessorId = '33333333-3333-4333-8333-333333333333';
const referenceKey = 'task8a-local-reference-key-with-32-characters-minimum';
const adminId = '44444444-4444-4444-8444-444444444444';

function dto(overrides: Partial<EvaluateWhatsAppRecoveryDiagnosticDto> = {}) {
  return {
    targetConnectionId,
    predecessorConversationIds: [predecessorId, secondPredecessorId],
    comparisonMode: 'CANONICAL_ONLY' as const,
    ...overrides,
  };
}

function harness(configOverrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED: 'true',
    WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY: referenceKey,
    ...configOverrides,
  };
  const config = {
    get: vi.fn((key: string) => values[key]),
  };
  const eligibility = {
    evaluateInTransaction: vi.fn().mockResolvedValue({
      items: [
        {
          predecessorConversationId: predecessorId,
          classification: {
            category: 'REMOTE_IDENTITY_PROOF_REQUIRED',
            shortlistIncluded: true,
          },
        },
        {
          predecessorConversationId: secondPredecessorId,
          classification: {
            category: 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED',
            shortlistIncluded: false,
          },
        },
      ],
      shortlist: [],
    }),
  };
  const coordination = {
    runExclusive: vi.fn(
      async (
        _adminId: string,
        _options: unknown,
        operation: (tx: unknown) => Promise<unknown>,
      ) => operation({}),
    ),
  };
  return {
    config,
    coordination,
    eligibility,
    service: new WhatsAppRecoveryDiagnosticService(
      config as never,
      eligibility as never,
      coordination as never,
    ),
  };
}

describe('EvaluateWhatsAppRecoveryDiagnosticDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const metadata = {
    type: 'body' as const,
    metatype: EvaluateWhatsAppRecoveryDiagnosticDto,
    data: undefined,
  };

  it('accepts only UUIDv4 batches from 1 to 25 in CANONICAL_ONLY mode', async () => {
    await expect(pipe.transform(dto(), metadata)).resolves.toMatchObject(dto());

    await expect(
      pipe.transform(dto({ predecessorConversationIds: [] }), metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        dto({
          predecessorConversationIds: Array.from(
            { length: 26 },
            () => predecessorId,
          ),
        }),
        metadata,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        dto({ predecessorConversationIds: [predecessorId, predecessorId] }),
        metadata,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(dto({ targetConnectionId: 'not-a-uuid' }), metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        { ...dto(), comparisonMode: 'LEGACY_SHADOW' },
        metadata,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['apply', 'send', 'prepare', 'link', 'unknown']) (
    'rejects forbidden or unknown property %s',
    async (property) => {
      await expect(
        pipe.transform({ ...dto(), [property]: true }, metadata),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
});

describe('WhatsAppRecoveryDiagnosticService', () => {
  it('fails before eligibility when the opt-in flag is disabled', async () => {
    const test = harness({ WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED: 'false' });
    const absent = harness({ WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED: undefined });

    await expect(test.service.evaluate(dto(), adminId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(absent.service.evaluate(dto(), adminId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(test.coordination.runExclusive).not.toHaveBeenCalled();
    expect(absent.coordination.runExclusive).not.toHaveBeenCalled();
  });

  it('requires an isolated reference key and bounded timeout configuration', async () => {
    const missingKey = harness({
      WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY: 'short',
    });
    await expect(missingKey.service.evaluate(dto(), adminId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(missingKey.coordination.runExclusive).not.toHaveBeenCalled();

    const invalidTimeout = harness({
      WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS: '20000',
    });
    await expect(invalidTimeout.service.evaluate(dto(), adminId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(invalidTimeout.coordination.runExclusive).not.toHaveBeenCalled();

    const invertedTimeouts = harness({
      WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS: '5000',
      WHATSAPP_RECOVERY_DIAGNOSTIC_TRANSACTION_TIMEOUT_MS: '5000',
    });
    await expect(invertedTimeouts.service.evaluate(dto(), adminId)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('defensively rejects invalid direct callers before eligibility', async () => {
    const test = harness();

    await expect(
      test.service.evaluate(
        dto({ predecessorConversationIds: [predecessorId, predecessorId] }),
        adminId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      test.service.evaluate(
        { ...dto(), comparisonMode: 'LEGACY' } as never,
        adminId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(test.coordination.runExclusive).not.toHaveBeenCalled();
  });

  it.each(['missing', 'duplicate', 'unexpected'])(
    'fails closed when eligibility returns %s cardinality',
    async (variant) => {
      const test = harness();
      const result = {
        items: [
          {
            predecessorConversationId: predecessorId,
            classification: {
              category: 'REMOTE_IDENTITY_PROOF_REQUIRED',
              shortlistIncluded: true,
            },
          },
          {
            predecessorConversationId: secondPredecessorId,
            classification: {
              category: 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED',
              shortlistIncluded: false,
            },
          },
        ],
        shortlist: [],
      };
      if (variant === 'missing') result.items.pop();
      if (variant === 'duplicate') result.items[1] = result.items[0]!;
      if (variant === 'unexpected') {
        result.items[1] = {
          predecessorConversationId: '44444444-4444-4444-8444-444444444444',
          classification: {
            category: 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED',
            shortlistIncluded: false,
          },
        };
      }
      test.eligibility.evaluateInTransaction.mockResolvedValueOnce(result);

      await expect(test.service.evaluate(dto(), adminId)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    },
  );

  it('returns only HMAC references, canonical categories and aggregate counts', async () => {
    const test = harness();

    const first = await test.service.evaluate(dto(), adminId);
    const second = await test.service.evaluate(dto(), adminId);

    expect(first).toMatchObject({
      mode: 'DIAGNOSTIC_READ_ONLY',
      comparisonMode: 'CANONICAL_ONLY',
      notAuthorization: true,
      summary: {
        total: 2,
        shortlistCount: 1,
        categories: {
          REMOTE_IDENTITY_PROOF_REQUIRED: 1,
          ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED: 1,
        },
      },
    });
    expect(first.items.map((item) => item.caseRef)).toEqual(
      second.items.map((item) => item.caseRef),
    );
    expect(first.runRef).not.toBe(second.runRef);
    expect(first.items.every((item) => /^[A-Za-z0-9_-]{24}$/.test(item.caseRef))).toBe(
      true,
    );
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain(targetConnectionId);
    expect(serialized).not.toContain(predecessorId);
    expect(serialized).not.toContain(secondPredecessorId);
    expect(serialized).not.toContain(referenceKey);
    expect(test.coordination.runExclusive).toHaveBeenCalledWith(
      adminId,
      { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
      expect.any(Function),
    );
    expect(test.eligibility.evaluateInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      {
        predecessorConversationIds: [predecessorId, secondPredecessorId],
        targetConnectionId,
      },
    );
  });

  it('sanitizes database errors and raw identifiers', async () => {
    const test = harness();
    test.eligibility.evaluateInTransaction.mockRejectedValueOnce(
      new Error(`database failed for ${predecessorId}`),
    );

    let caught: unknown;
    try {
      await test.service.evaluate(dto(), adminId);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ServiceUnavailableException);
    expect(JSON.stringify((caught as ServiceUnavailableException).getResponse())).not.toContain(
      predecessorId,
    );
  });

  it('maps query and transaction timeout errors to a sanitized timeout', async () => {
    const test = harness();
    test.eligibility.evaluateInTransaction.mockRejectedValueOnce(
      new Error(`canceling statement due to statement timeout ${predecessorId}`),
    );

    await expect(test.service.evaluate(dto(), adminId)).rejects.toBeInstanceOf(
      RequestTimeoutException,
    );
  });

  it('maps eligibility validation errors without exposing their original payload', async () => {
    const test = harness();
    test.eligibility.evaluateInTransaction.mockRejectedValueOnce(
      new BadRequestException(`invalid ${predecessorId}`),
    );

    let caught: unknown;
    try {
      await test.service.evaluate(dto(), adminId);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify((caught as BadRequestException).getResponse())).not.toContain(
      predecessorId,
    );
  });
});
