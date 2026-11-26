import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildWhatsAppRecoveryDispatchEvidenceSql,
  queryWhatsAppRecoveryDispatchEvidence,
  WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES,
  type WhatsAppRecoveryDispatchEvidenceInput,
} from './whatsapp-recovery-dispatch-evidence.query';

function input(size = 2): WhatsAppRecoveryDispatchEvidenceInput {
  return {
    cases: Array.from({ length: size }, (_, index) => ({
      predecessorConversationId: randomUUID(),
      clientId: index % 2 === 0 ? randomUUID() : null,
      phoneNormalized: `5544999900${String(index).padStart(2, '0')}`,
    })),
    relevantConnectionIds: [randomUUID(), randomUUID()],
  };
}

describe('WhatsApp recovery dispatch evidence query', () => {
  it.each(WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES)(
    'builds %s as one parameterized Prisma query',
    (strategy) => {
      const query = buildWhatsAppRecoveryDispatchEvidenceSql(input(), strategy);
      const sql = query.strings.join('?');

      expect(sql).toContain('message_dispatches');
      expect(sql).toContain('REGEXP_REPLACE');
      expect(sql).toContain('PROVIDER_CONFIRMATION_MISSING');
      expect(sql).not.toContain('5544999900');
      expect(query.values.length).toBeGreaterThan(0);
    },
  );

  it('uses UNION as the isolated default after the benchmark decision', async () => {
    const request = input(1);
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          predecessorConversationId:
            request.cases[0]!.predecessorConversationId,
          hasActiveOrRetryableDispatch: false,
        },
      ]),
    };

    await queryWhatsAppRecoveryDispatchEvidence(tx as never, request);

    const query = tx.$queryRaw.mock.calls[0]![0] as unknown as Prisma.Sql;
    expect(query.strings.join('?')).toContain('UNION');
  });

  it.each(WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES)(
    'orders %s results by the requested cases',
    async (strategy) => {
      const request = input();
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([
          {
            predecessorConversationId:
              request.cases[1]!.predecessorConversationId,
            hasActiveOrRetryableDispatch: false,
          },
          {
            predecessorConversationId:
              request.cases[0]!.predecessorConversationId,
            hasActiveOrRetryableDispatch: true,
          },
        ]),
      };

      const result = await queryWhatsAppRecoveryDispatchEvidence(
        tx as never,
        request,
        strategy,
      );

      expect(result).toEqual([
        {
          predecessorConversationId:
            request.cases[0]!.predecessorConversationId,
          hasActiveOrRetryableDispatch: true,
        },
        {
          predecessorConversationId:
            request.cases[1]!.predecessorConversationId,
          hasActiveOrRetryableDispatch: false,
        },
      ]);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      name: 'missing row',
      rows: [],
    },
    {
      name: 'duplicate row',
      rows: (request: WhatsAppRecoveryDispatchEvidenceInput) => [
        {
          predecessorConversationId:
            request.cases[0]!.predecessorConversationId,
          hasActiveOrRetryableDispatch: false,
        },
        {
          predecessorConversationId:
            request.cases[0]!.predecessorConversationId,
          hasActiveOrRetryableDispatch: true,
        },
      ],
    },
    {
      name: 'unknown row',
      rows: [
        {
          predecessorConversationId: randomUUID(),
          hasActiveOrRetryableDispatch: false,
        },
      ],
    },
    {
      name: 'ambiguous boolean',
      rows: (request: WhatsAppRecoveryDispatchEvidenceInput) => [
        {
          predecessorConversationId:
            request.cases[0]!.predecessorConversationId,
          hasActiveOrRetryableDispatch: null,
        },
      ],
    },
  ])('fails closed on $name', async ({ rows }) => {
    const request = input(1);
    const resolvedRows = typeof rows === 'function' ? rows(request) : rows;
    const tx = { $queryRaw: vi.fn().mockResolvedValue(resolvedRows) };

    await expect(
      queryWhatsAppRecoveryDispatchEvidence(tx as never, request),
    ).rejects.toThrow(/ambiguous|cardinality/i);
  });

  it('propagates database errors and returns no partial result', async () => {
    const tx = {
      $queryRaw: vi.fn().mockRejectedValue(new Error('statement timeout')),
    };

    await expect(
      queryWhatsAppRecoveryDispatchEvidence(tx as never, input()),
    ).rejects.toThrow('statement timeout');
  });

  it.each([
    input(0),
    input(26),
    { ...input(1), relevantConnectionIds: [] },
  ])('rejects invalid input before querying', async (request) => {
    const tx = { $queryRaw: vi.fn() };

    await expect(
      queryWhatsAppRecoveryDispatchEvidence(tx as never, request),
    ).rejects.toThrow();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
