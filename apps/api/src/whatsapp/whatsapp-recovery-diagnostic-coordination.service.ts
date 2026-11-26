import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, createHmac } from 'node:crypto';
import { PrismaService } from '../common/prisma/prisma.service';

const RATE_LIMIT_WINDOW_SECONDS = 60;
const RATE_LIMIT_PER_ADMIN = 4;
const MIN_REFERENCE_KEY_LENGTH = 32;
const RATE_KEY_DOMAIN = 'whatsapp-recovery-diagnostic:rate:v1:';
const ADMIN_LOCK_DOMAIN = 'whatsapp-recovery-diagnostic:admin-lock:v1:';
const GLOBAL_LOCK_DOMAIN = 'whatsapp-recovery-diagnostic:global-lock:v1:';
const DEFAULT_STATEMENT_TIMEOUT_MS = 5_000;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 8_000;
const MIN_STATEMENT_TIMEOUT_MS = 100;
const MAX_STATEMENT_TIMEOUT_MS = 10_000;
const MIN_TRANSACTION_TIMEOUT_MS = 500;
const MAX_TRANSACTION_TIMEOUT_MS = 15_000;

export interface WhatsAppRecoveryDiagnosticCoordinationOptions {
  statementTimeoutMs: number;
  transactionTimeoutMs: number;
}

@Injectable()
export class WhatsAppRecoveryDiagnosticCoordinationService {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(ConfigService)
    private readonly config: ConfigService,
  ) {}

  async consumeRateLimit(adminId: string): Promise<void> {
    this.assertAdminId(adminId);
    const adminKey = this.rateAdminKey(adminId);
    const rateLockKey = this.lockKey(`rate:${adminKey.toString('hex')}`);
    const options = this.coordinationTimeouts();

    try {
      const rows = await this.prisma.$transaction(async (tx) => {
        const timeoutRows = await tx.$queryRaw<Array<{ configured: boolean }>>(
          Prisma.sql`
            SELECT
              set_config(
                'lock_timeout',
                ${`${options.statementTimeoutMs}ms`},
                true
              ) IS NOT NULL
              AND set_config(
                'statement_timeout',
                ${`${options.statementTimeoutMs}ms`},
                true
              ) IS NOT NULL AS configured
          `,
        );
        if (
          timeoutRows.length !== 1 ||
          timeoutRows[0]?.configured !== true
        ) {
          throw this.coordinationUnavailable();
        }

        const lockRows = await tx.$queryRaw<Array<{ acquired: boolean }>>(
          Prisma.sql`
            WITH lock_owner AS MATERIALIZED (
              SELECT pg_advisory_xact_lock(${rateLockKey})
            )
            SELECT true AS acquired FROM lock_owner
          `,
        );
        if (lockRows.length !== 1 || lockRows[0]?.acquired !== true) {
          throw this.coordinationUnavailable();
        }

        return tx.$queryRaw<Array<{ admitted: number; cleaned: number }>>(Prisma.sql`
          WITH database_clock AS (
            SELECT clock_timestamp() AS database_now
          ),
          recent_attempts AS (
            SELECT
              clock.database_now,
              COALESCE(
                (
                  SELECT array_agg(attempted_at ORDER BY attempted_at)
                  FROM unnest(
                    COALESCE(throttle."attemptTimestamps", ARRAY[]::timestamptz[])
                  ) AS attempted_at
                  WHERE attempted_at > clock.database_now - make_interval(secs => ${RATE_LIMIT_WINDOW_SECONDS})
                ),
                ARRAY[]::timestamptz[]
              ) AS attempts
            FROM database_clock AS clock
            LEFT JOIN "whatsapp_recovery_diagnostic_throttles" AS throttle
              ON throttle."adminKey" = ${adminKey}
          ),
          admitted_attempt AS (
            INSERT INTO "whatsapp_recovery_diagnostic_throttles" (
              "adminKey",
              "attemptTimestamps",
              "expiresAt",
              "updatedAt"
            )
            SELECT
              ${adminKey},
              array_append(attempts, database_now),
              database_now + make_interval(secs => ${RATE_LIMIT_WINDOW_SECONDS}),
              database_now
            FROM recent_attempts
            WHERE cardinality(attempts) < ${RATE_LIMIT_PER_ADMIN}
            ON CONFLICT ("adminKey") DO UPDATE SET
              "attemptTimestamps" = EXCLUDED."attemptTimestamps",
              "expiresAt" = EXCLUDED."expiresAt",
              "updatedAt" = EXCLUDED."updatedAt"
            RETURNING 1
          ),
          expired_cleanup AS (
            DELETE FROM "whatsapp_recovery_diagnostic_throttles"
            WHERE "expiresAt" <= (SELECT database_now FROM database_clock)
              AND "adminKey" <> ${adminKey}
            RETURNING 1
          )
          SELECT
            (SELECT count(*)::int FROM admitted_attempt) AS admitted,
            (SELECT count(*)::int FROM expired_cleanup) AS cleaned
        `);
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: options.statementTimeoutMs,
        timeout: options.transactionTimeoutMs,
      });

      if (
        rows.length !== 1 ||
        typeof rows[0]?.admitted !== 'number' ||
        typeof rows[0]?.cleaned !== 'number'
      ) {
        throw this.coordinationUnavailable();
      }
      if (rows[0].admitted !== 1) {
        throw this.limitReached('Limite de diagnosticos WhatsApp excedido.');
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw this.coordinationUnavailable();
    }
  }

  async runExclusive<T>(
    adminId: string,
    options: WhatsAppRecoveryDiagnosticCoordinationOptions,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    this.assertAdminId(adminId);
    const adminLockKey = this.lockKey(
      this.opaqueAdminKey(ADMIN_LOCK_DOMAIN, adminId).toString('hex'),
    );
    const globalSlotKeys = [
      this.lockKey(`${GLOBAL_LOCK_DOMAIN}1`),
      this.lockKey(`${GLOBAL_LOCK_DOMAIN}2`),
    ];

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
        await tx.$queryRaw(
          Prisma.sql`SELECT set_config(
            'statement_timeout',
            ${`${options.statementTimeoutMs}ms`},
            true
          )`,
        );

        if (!(await this.tryTransactionLock(tx, adminLockKey))) {
          throw this.limitReached(
            'Ja existe um diagnostico WhatsApp em andamento para este administrador.',
          );
        }

        let globalSlotAcquired = false;
        for (const slotKey of globalSlotKeys) {
          if (await this.tryTransactionLock(tx, slotKey)) {
            globalSlotAcquired = true;
            break;
          }
        }
        if (!globalSlotAcquired) {
          throw this.limitReached(
            'Limite global de diagnosticos WhatsApp simultaneos atingido.',
          );
        }

        return operation(tx);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: options.transactionTimeoutMs,
      },
    );
  }

  private async tryTransactionLock(
    tx: Prisma.TransactionClient,
    lockKey: bigint,
  ) {
    const rows = await tx.$queryRaw<Array<{ acquired: boolean }>>(
      Prisma.sql`SELECT pg_try_advisory_xact_lock(${lockKey}) AS acquired`,
    );
    if (rows.length !== 1 || typeof rows[0]?.acquired !== 'boolean') {
      throw this.coordinationUnavailable();
    }
    return rows[0].acquired;
  }

  private rateAdminKey(adminId: string) {
    return this.opaqueAdminKey(RATE_KEY_DOMAIN, adminId);
  }

  private opaqueAdminKey(domain: string, adminId: string) {
    return createHmac('sha256', this.referenceKey())
      .update(`${domain}${adminId}`)
      .digest();
  }

  private lockKey(value: string) {
    return createHash('sha256').update(value).digest().readBigInt64BE(0);
  }

  private referenceKey() {
    const key =
      this.config.get<string>('WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY') ?? '';
    if (key.length < MIN_REFERENCE_KEY_LENGTH) {
      throw this.coordinationUnavailable();
    }
    return key;
  }

  private coordinationTimeouts(): WhatsAppRecoveryDiagnosticCoordinationOptions {
    const statementTimeoutMs = this.configuredTimeout(
      'WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS',
      DEFAULT_STATEMENT_TIMEOUT_MS,
      MIN_STATEMENT_TIMEOUT_MS,
      MAX_STATEMENT_TIMEOUT_MS,
    );
    const transactionTimeoutMs = this.configuredTimeout(
      'WHATSAPP_RECOVERY_DIAGNOSTIC_TRANSACTION_TIMEOUT_MS',
      DEFAULT_TRANSACTION_TIMEOUT_MS,
      MIN_TRANSACTION_TIMEOUT_MS,
      MAX_TRANSACTION_TIMEOUT_MS,
    );
    if (transactionTimeoutMs <= statementTimeoutMs) {
      throw this.coordinationUnavailable();
    }
    return { statementTimeoutMs, transactionTimeoutMs };
  }

  private configuredTimeout(
    key: string,
    defaultValue: number,
    minimum: number,
    maximum: number,
  ) {
    const configured = this.config.get<string>(key);
    if (configured === undefined || configured === '') return defaultValue;
    const parsed = Number(configured);
    if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
      throw this.coordinationUnavailable();
    }
    return parsed;
  }

  private assertAdminId(adminId: string) {
    if (!adminId.trim()) {
      throw new HttpException(
        { code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_ADMIN_INVALID' },
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  private limitReached(message: string) {
    return new HttpException(
      {
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_LIMIT_REACHED',
        message,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private coordinationUnavailable() {
    return new ServiceUnavailableException({
      code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_COORDINATION_UNAVAILABLE',
      message: 'Diagnostico WhatsApp indisponivel.',
    });
  }
}
