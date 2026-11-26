import { Prisma, PrismaClient } from '@prisma/client';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WhatsAppRecoveryDiagnosticCoordinationService } from './whatsapp-recovery-diagnostic-coordination.service';

const runDatabaseTests = process.env.RUN_DATABASE_DIAGNOSTIC_TESTS === '1';
const referenceKey = 'task8e-postgres-coordination-reference-key-minimum';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe.skipIf(!runDatabaseTests)(
  'WhatsApp recovery diagnostic shared PostgreSQL coordination',
  () => {
    const firstPrisma = new PrismaClient();
    const secondPrisma = new PrismaClient();
    const config = {
      get: (key: string) =>
        key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY'
          ? referenceKey
          : undefined,
    } as never;
    const first = new WhatsAppRecoveryDiagnosticCoordinationService(
      firstPrisma as never,
      config,
    );
    const second = new WhatsAppRecoveryDiagnosticCoordinationService(
      secondPrisma as never,
      config,
    );

    beforeAll(async () => {
      await Promise.all([firstPrisma.$connect(), secondPrisma.$connect()]);
    });

    afterEach(async () => {
      await firstPrisma.$executeRaw(
        Prisma.sql`DELETE FROM "whatsapp_recovery_diagnostic_throttles"`,
      );
    });

    afterAll(async () => {
      await Promise.all([firstPrisma.$disconnect(), secondPrisma.$disconnect()]);
    });

    it('enforces four attempts in a real rolling window across clients', async () => {
      const adminId = randomUUID();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await expect(
          (attempt % 2 === 0 ? first : second).consumeRateLimit(adminId),
        ).resolves.toBeUndefined();
      }
      await expect(first.consumeRateLimit(adminId)).rejects.toMatchObject({
        status: 429,
      });

      await firstPrisma.$executeRaw(Prisma.sql`
        UPDATE "whatsapp_recovery_diagnostic_throttles"
        SET
          "attemptTimestamps" = ARRAY[
            clock_timestamp() - interval '61 seconds'
          ],
          "expiresAt" = clock_timestamp() - interval '1 second'
      `);
      await expect(second.consumeRateLimit(adminId)).resolves.toBeUndefined();

      const rows = await firstPrisma.$queryRaw<
        Array<{ attempts: number; key_bytes: number }>
      >(Prisma.sql`
        SELECT
          cardinality("attemptTimestamps")::int AS attempts,
          octet_length("adminKey")::int AS key_bytes
        FROM "whatsapp_recovery_diagnostic_throttles"
      `);
      expect(rows).toEqual([{ attempts: 1, key_bytes: 32 }]);
      expect(JSON.stringify(rows)).not.toContain(adminId);
    });

    it('allows one evaluation per admin and two globally across clients', async () => {
      const firstHold = deferred();
      const secondHold = deferred();
      const firstStarted = deferred();
      const secondStarted = deferred();
      const firstAdmin = randomUUID();
      const secondAdmin = randomUUID();

      const firstRun = first.runExclusive(
        firstAdmin,
        { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
        async () => {
          firstStarted.resolve();
          await firstHold.promise;
          return 'first';
        },
      );
      const secondRun = second.runExclusive(
        secondAdmin,
        { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
        async () => {
          secondStarted.resolve();
          await secondHold.promise;
          return 'second';
        },
      );
      await Promise.all([firstStarted.promise, secondStarted.promise]);

      await expect(
        second.runExclusive(
          firstAdmin,
          { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
          () => Promise.resolve('duplicate'),
        ),
      ).rejects.toMatchObject({ status: 429 });
      await expect(
        first.runExclusive(
          randomUUID(),
          { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
          () => Promise.resolve('third'),
        ),
      ).rejects.toMatchObject({ status: 429 });

      firstHold.resolve();
      secondHold.resolve();
      await expect(Promise.all([firstRun, secondRun])).resolves.toEqual([
        'first',
        'second',
      ]);
    });

    it('releases locks after error and keeps the evaluation transaction read-only', async () => {
      const adminId = randomUUID();
      await expect(
        first.runExclusive(
          adminId,
          { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
          () => Promise.reject(new Error('isolated failure')),
        ),
      ).rejects.toThrow('isolated failure');

      await expect(
        second.runExclusive(
          adminId,
          { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
          async (tx) => {
            await tx.$executeRaw(
              Prisma.sql`INSERT INTO "whatsapp_recovery_diagnostic_throttles" (
                "adminKey", "attemptTimestamps", "expiresAt", "updatedAt"
              ) VALUES (
                decode('00', 'hex'),
                ARRAY[clock_timestamp()],
                clock_timestamp() + interval '60 seconds',
                clock_timestamp()
              )`,
            );
          },
        ),
      ).rejects.toThrow(/read-only transaction/i);

      await expect(
        first.runExclusive(
          adminId,
          { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
          () => Promise.resolve('recovered'),
        ),
      ).resolves.toBe('recovered');
    });

    it('cancels a slow statement and releases its locks', async () => {
      const adminId = randomUUID();
      await expect(
        first.runExclusive(
          adminId,
          { statementTimeoutMs: 20, transactionTimeoutMs: 500 },
          async (tx) => tx.$queryRaw(Prisma.sql`SELECT pg_sleep(0.1)`),
        ),
      ).rejects.toThrow(/canceling statement|statement timeout/i);

      await expect(
        second.runExclusive(
          adminId,
          { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
          () => Promise.resolve('recovered'),
        ),
      ).resolves.toBe('recovered');
    });

    it('times out a blocked throttle lock without consuming the rolling window', async () => {
      const adminId = randomUUID();
      const adminKey = createHmac('sha256', referenceKey)
        .update(`whatsapp-recovery-diagnostic:rate:v1:${adminId}`)
        .digest();
      const rateLockKey = createHash('sha256')
        .update(`rate:${adminKey.toString('hex')}`)
        .digest()
        .readBigInt64BE(0);
      const lockStarted = deferred();
      const releaseLock = deferred();
      const blocker = firstPrisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(Prisma.sql`
            WITH lock_owner AS MATERIALIZED (
              SELECT pg_advisory_xact_lock(${rateLockKey})
            )
            SELECT true AS acquired FROM lock_owner
          `);
          lockStarted.resolve();
          await releaseLock.promise;
        },
        { timeout: 5_000 },
      );
      await lockStarted.promise;

      const bounded = new WhatsAppRecoveryDiagnosticCoordinationService(
        secondPrisma as never,
        {
          get: (key: string) => {
            if (key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY') {
              return referenceKey;
            }
            if (key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS') {
              return '100';
            }
            if (key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_TRANSACTION_TIMEOUT_MS') {
              return '500';
            }
            return undefined;
          },
        } as never,
      );
      await expect(bounded.consumeRateLimit(adminId)).rejects.toMatchObject({
        status: 503,
      });
      const rowsDuringBlock = await firstPrisma.$queryRaw<Array<{ count: number }>>(
        Prisma.sql`
          SELECT count(*)::int AS count
          FROM "whatsapp_recovery_diagnostic_throttles"
          WHERE "adminKey" = ${adminKey}
        `,
      );
      expect(rowsDuringBlock).toEqual([{ count: 0 }]);

      releaseLock.resolve();
      await blocker;
      await expect(first.consumeRateLimit(adminId)).resolves.toBeUndefined();
      const rowsAfterRecovery = await firstPrisma.$queryRaw<
        Array<{ attempts: number }>
      >(Prisma.sql`
        SELECT cardinality("attemptTimestamps")::int AS attempts
        FROM "whatsapp_recovery_diagnostic_throttles"
        WHERE "adminKey" = ${adminKey}
      `);
      expect(rowsAfterRecovery).toEqual([{ attempts: 1 }]);
    });

    it('fails closed when PostgreSQL is unavailable and keeps the healthy coordinator usable', async () => {
      const unavailablePrisma = new PrismaClient({
        datasourceUrl:
          'postgresql://task8e:unavailable@127.0.0.1:1/task8e?connect_timeout=1',
      });
      const unavailable = new WhatsAppRecoveryDiagnosticCoordinationService(
        unavailablePrisma as never,
        config,
      );
      try {
        await expect(
          unavailable.consumeRateLimit(randomUUID()),
        ).rejects.toMatchObject({ status: 503 });
      } finally {
        await unavailablePrisma.$disconnect();
      }

      await expect(first.consumeRateLimit(randomUUID())).resolves.toBeUndefined();
    });
  },
);
