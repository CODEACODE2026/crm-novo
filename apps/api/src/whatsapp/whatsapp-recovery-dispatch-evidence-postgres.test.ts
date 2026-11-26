import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  queryWhatsAppRecoveryDispatchEvidence,
  WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES,
  type WhatsAppRecoveryDispatchEvidenceCase,
} from './whatsapp-recovery-dispatch-evidence.query';

const runDatabaseTests =
  process.env.RUN_DATABASE_DISPATCH_QUERY_TESTS === '1';

interface OracleDispatch {
  whatsAppConnectionId: string | null;
  clientId: string | null;
  phone: string;
  origin: 'MANUAL' | 'INITIAL_ACTIVATION' | 'BILLING' | 'RECOVERY';
  status:
    | 'PENDING'
    | 'SCHEDULED'
    | 'PROCESSING'
    | 'SENT'
    | 'FAILED'
    | 'CANCELED'
    | 'IGNORED';
  attempts: number;
  providerMessageId: string | null;
  errorCode: string | null;
  sentAt: Date | null;
}

describe.skipIf(!runDatabaseTests)(
  'WhatsApp recovery dispatch evidence differential PostgreSQL QA',
  () => {
    const prisma = new PrismaClient();
    const cases: WhatsAppRecoveryDispatchEvidenceCase[] = [];
    const dispatches: OracleDispatch[] = [];
    const relevantConnectionIds: string[] = [];
    let unrelatedConnectionId = '';

    beforeAll(async () => {
      await prisma.$connect();
      await assertDisposableDatabase();
      await seedCases();
      await seedDispatches();
    }, 120_000);

    afterAll(async () => prisma.$disconnect());

    it('matches the legacy in-memory oracle for every strategy', async () => {
      const expected = legacyOracle(cases, relevantConnectionIds, dispatches);
      const countsBefore = await relevantCounts();

      for (const strategy of WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES) {
        const actual = await prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
            return queryWhatsAppRecoveryDispatchEvidence(
              tx,
              { cases, relevantConnectionIds },
              strategy,
            );
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        );
        expect(actual, strategy).toEqual(expected);
      }

      await expect(relevantCounts()).resolves.toEqual(countsBefore);
    });

    it.each([1, 5, 10, 25] as const)(
      'keeps UNION equivalent to the legacy oracle for batch %i',
      async (batchSize) => {
        const batch = cases.slice(0, batchSize);
        const expected = legacyOracle(
          batch,
          relevantConnectionIds,
          dispatches,
        );
        const actual = await prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
            return queryWhatsAppRecoveryDispatchEvidence(
              tx,
              { cases: batch, relevantConnectionIds },
              'UNION',
            );
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        );

        expect(actual).toEqual(expected);
      },
    );

    it('preserves the critical edge-case decisions without origin exceptions', () => {
      const expected = legacyOracle(cases, relevantConnectionIds, dispatches);
      const blocked = new Map(
        expected.map((item) => [
          item.predecessorConversationId,
          item.hasActiveOrRetryableDispatch,
        ]),
      );

      expect(blocked.get(cases[0]!.predecessorConversationId)).toBe(true);
      expect(blocked.get(cases[1]!.predecessorConversationId)).toBe(true);
      expect(blocked.get(cases[2]!.predecessorConversationId)).toBe(true);
      expect(blocked.get(cases[3]!.predecessorConversationId)).toBe(true);
      expect(blocked.get(cases[4]!.predecessorConversationId)).toBe(false);
      expect(blocked.get(cases[5]!.predecessorConversationId)).toBe(false);
      expect(blocked.get(cases[6]!.predecessorConversationId)).toBe(false);
      expect(blocked.get(cases[7]!.predecessorConversationId)).toBe(false);
    });

    async function assertDisposableDatabase() {
      const rows = await prisma.$queryRaw<Array<{ databaseName: string }>>(
        Prisma.sql`SELECT current_database() AS "databaseName"`,
      );
      const databaseName = rows[0]?.databaseName;
      if (!databaseName?.startsWith('crm_task5_isolated_')) {
        throw new Error(
          `Dispatch differential QA requires crm_task5_isolated_*, got ${databaseName ?? 'unknown'}.`,
        );
      }
    }

    async function seedCases() {
      const original = await prisma.whatsAppConnection.create({
        data: connectionData('original'),
      });
      const target = await prisma.whatsAppConnection.create({
        data: connectionData('target'),
      });
      const unrelated = await prisma.whatsAppConnection.create({
        data: connectionData('unrelated'),
      });
      relevantConnectionIds.push(original.id, target.id);
      unrelatedConnectionId = unrelated.id;

      const plan = await prisma.plan.create({
        data: {
          name: `Task5 differential ${randomUUID()}`,
          durationMonths: 1,
          defaultValue: '10.00',
        },
      });
      for (let index = 0; index < 25; index += 1) {
        const phone = `5544997${String(index).padStart(6, '0')}`;
        const client = await prisma.client.create({
          data: {
            name: `Task5 client ${index}`,
            phone,
            phoneNormalized: phone,
            phoneE164: `+${phone}`,
            reference: `TASK5-${randomUUID()}`,
            planId: plan.id,
            recurringValue: '10.00',
            dueDate: new Date('2026-12-01T00:00:00.000Z'),
            billingAnchorDay: 1,
            billingNoticeDays: 3,
          },
        });
        cases.push({
          predecessorConversationId: randomUUID(),
          clientId: index === 8 ? null : client.id,
          phoneNormalized: index === 9 ? '' : phone,
        });
      }
    }

    async function seedDispatches() {
      const [original, target] = relevantConnectionIds;
      const explicit: OracleDispatch[] = [
        dispatchFor(0, original!, 'BILLING', 'PENDING'),
        dispatchFor(1, target!, 'RECOVERY', 'SCHEDULED', { byPhone: true }),
        dispatchFor(2, original!, 'MANUAL', 'PROCESSING'),
        dispatchFor(3, target!, 'INITIAL_ACTIVATION', 'FAILED', {
          attempts: 2,
          providerMessageId: '',
          errorCode: 'PROVIDER_TEMPORARY_ERROR',
        }),
        dispatchFor(4, original!, 'BILLING', 'FAILED', { attempts: 3 }),
        dispatchFor(5, original!, 'RECOVERY', 'FAILED', {
          errorCode: ' PROVIDER_CONFIRMATION_MISSING ',
        }),
        dispatchFor(6, original!, 'RECOVERY', 'FAILED', {
          providerMessageId: 'provider-confirmed',
        }),
        dispatchFor(7, original!, 'RECOVERY', 'FAILED', {
          sentAt: new Date('2026-11-20T00:00:00.000Z'),
        }),
        dispatchFor(8, target!, 'BILLING', 'SCHEDULED', { byPhone: true }),
        dispatchFor(9, target!, 'RECOVERY', 'SCHEDULED', {
          byPhone: true,
          phone: '---',
        }),
        dispatchFor(10, unrelatedConnectionId, 'BILLING', 'SCHEDULED'),
        dispatchFor(11, original!, 'RECOVERY', 'SENT'),
      ];

      let state = 0x5eed1234;
      const next = () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0x1_0000_0000;
      };
      const origins: OracleDispatch['origin'][] = [
        'MANUAL',
        'INITIAL_ACTIVATION',
        'BILLING',
        'RECOVERY',
      ];
      const statuses: OracleDispatch['status'][] = [
        'PENDING',
        'SCHEDULED',
        'PROCESSING',
        'SENT',
        'FAILED',
        'CANCELED',
        'IGNORED',
      ];
      const randomDispatches = Array.from({ length: 2_000 }, (_, index) => {
        const randomCaseIndex =
          12 + Math.floor(next() * (cases.length - 12));
        const recoveryCase = cases[randomCaseIndex]!;
        const connectionRoll = next();
        const connectionId =
          connectionRoll < 0.4
            ? original!
            : connectionRoll < 0.8
              ? target!
              : unrelatedConnectionId;
        const matchClient = next() < 0.3;
        const matchPhone = next() < 0.3;
        const status = statuses[Math.floor(next() * statuses.length)]!;
        const providerRoll = next();
        return {
          whatsAppConnectionId: connectionId,
          clientId: matchClient ? recoveryCase.clientId : null,
          phone: matchPhone
            ? formatPhone(recoveryCase.phoneNormalized)
            : `55118${String(index).padStart(7, '0')}`,
          origin: origins[Math.floor(next() * origins.length)]!,
          status,
          attempts: Math.floor(next() * 5),
          providerMessageId:
            providerRoll < 0.2 ? '' : providerRoll < 0.4 ? 'confirmed' : null,
          errorCode:
            next() < 0.2 ? 'PROVIDER_RESULT_UNCERTAIN' : 'TEMPORARY',
          sentAt: next() < 0.2 ? new Date('2026-11-20T00:00:00.000Z') : null,
        } satisfies OracleDispatch;
      });
      dispatches.push(...explicit, ...randomDispatches);

      for (let offset = 0; offset < dispatches.length; offset += 500) {
        await prisma.messageDispatch.createMany({
          data: dispatches.slice(offset, offset + 500).map((dispatch) => ({
            ...dispatch,
            body: 'synthetic differential dispatch',
            requestId: `task5-differential-${randomUUID()}`,
          })),
        });
      }
    }

    function dispatchFor(
      caseIndex: number,
      connectionId: string,
      origin: OracleDispatch['origin'],
      status: OracleDispatch['status'],
      override: Partial<OracleDispatch> & {
        byPhone?: boolean;
        phone?: string;
      } = {},
    ): OracleDispatch {
      const recoveryCase = cases[caseIndex]!;
      return {
        whatsAppConnectionId: connectionId,
        clientId: override.byPhone ? null : recoveryCase.clientId,
        phone:
          override.phone ??
          (override.byPhone
            ? formatPhone(recoveryCase.phoneNormalized)
            : '5511999999999'),
        origin,
        status,
        attempts: override.attempts ?? 0,
        providerMessageId: override.providerMessageId ?? null,
        errorCode: override.errorCode ?? null,
        sentAt: override.sentAt ?? null,
      };
    }

    function legacyOracle(
      inputCases: WhatsAppRecoveryDispatchEvidenceCase[],
      connectionIds: string[],
      inputDispatches: OracleDispatch[],
    ) {
      const relevantConnections = new Set(connectionIds);
      return inputCases.map((recoveryCase) => ({
        predecessorConversationId: recoveryCase.predecessorConversationId,
        hasActiveOrRetryableDispatch: inputDispatches.some(
          (dispatch) =>
            Boolean(
              relevantConnections.has(dispatch.whatsAppConnectionId ?? '') &&
                ((recoveryCase.clientId &&
                  dispatch.clientId === recoveryCase.clientId) ||
                  digits(dispatch.phone) === recoveryCase.phoneNormalized) &&
                isBlocking(dispatch),
            ),
        ),
      }));
    }

    function isBlocking(dispatch: OracleDispatch) {
      if (
        dispatch.status === 'PENDING' ||
        dispatch.status === 'SCHEDULED' ||
        dispatch.status === 'PROCESSING'
      ) {
        return true;
      }
      return Boolean(
        dispatch.status === 'FAILED' &&
          dispatch.attempts < 3 &&
          !dispatch.providerMessageId &&
          !dispatch.sentAt &&
          ![
            'PROVIDER_CONFIRMATION_MISSING',
            'PROVIDER_PERSISTENCE_UNCERTAIN',
            'PROVIDER_RESULT_UNCERTAIN',
          ].includes(dispatch.errorCode?.trim() ?? ''),
      );
    }

    function formatPhone(phone: string) {
      if (!phone) return '';
      return `+${phone.slice(0, 2)} (${phone.slice(2, 4)}) ${phone.slice(4)}`;
    }

    function digits(value: string) {
      return value.replace(/[^0-9]/g, '');
    }

    function connectionData(label: string) {
      return {
        name: `Task5 ${label} ${randomUUID()}`,
        providerUserId: `task5-user-${randomUUID()}`,
        providerInstanceName: `task5-instance-${randomUUID()}`,
        providerTokenEncrypted: 'isolated-encrypted-token',
        status: 'CONNECTED' as const,
        connected: true,
        loggedIn: true,
        webhookConfigured: true,
      };
    }

    async function relevantCounts() {
      const [connections, plans, clients, dispatchCount] = await Promise.all([
        prisma.whatsAppConnection.count(),
        prisma.plan.count(),
        prisma.client.count(),
        prisma.messageDispatch.count(),
      ]);
      return { connections, plans, clients, dispatchCount };
    }
  },
);
