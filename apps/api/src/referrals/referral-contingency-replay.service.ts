import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { Prisma, type ReferralContingencyEventType } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import type {
  ReferralContingencyCancelPayload,
  ReferralContingencyCreatePayload,
  ReferralContingencyQualifyPayload,
} from './referral-contingency-event';
import { ReferralsService } from './referrals.service';
import {
  lockReferralRuntimeControlForRecovery,
  referralRuntimeControlId,
} from './referral-runtime-control';

type PendingEvent = {
  id: string;
  type: ReferralContingencyEventType;
  payload: Prisma.JsonValue;
};

class ReferralContingencyReplayError extends Error {
  constructor(
    readonly eventId: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'ReferralContingencyReplayError';
    this.cause = cause;
  }
}

@Injectable()
export class ReferralContingencyReplayService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ReferralsService) private readonly referrals: ReferralsService,
  ) {}

  async replay(limit = 100) {
    this.referrals.assertOperationalWritesAllowed();
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit), 1_000));
    const applied: string[] = [];

    const initialState = await this.beginOrResumeReplay();
    if (initialState === 'NORMAL') {
      return { appliedCount: 0, appliedEventIds: applied, pending: 0 };
    }

    while (applied.length < safeLimit) {
      try {
        const result = await this.replayNext();
        if (!result) break;
        applied.push(result);
      } catch (error) {
        if (error instanceof ReferralContingencyReplayError) {
          await this.prisma.referralContingencyEvent.updateMany({
            where: { id: error.eventId, status: 'PENDING' },
            data: {
              attempts: { increment: 1 },
              lastError: error.message.slice(0, 2_000),
            },
          });
        }
        throw error;
      }
    }

    await this.finalizeReplayIfDrained();

    const pending = await this.prisma.referralContingencyEvent.count({
      where: { status: 'PENDING' },
    });
    return { appliedCount: applied.length, appliedEventIds: applied, pending };
  }

  private async replayNext() {
    return this.prisma.$transaction(async (tx) => {
      const state = await lockReferralRuntimeControlForRecovery(tx);
      if (state === 'NORMAL') return null;
      if (state !== 'REPLAYING') {
        throw new ConflictException(`Replay indisponivel no estado ${state}.`);
      }

      const rows = await tx.$queryRaw<PendingEvent[]>(Prisma.sql`
        SELECT "id", "type", "payload"
        FROM "referral_contingency_events"
        WHERE "status" = 'PENDING'
        ORDER BY "sequence" ASC
        LIMIT 1
        FOR UPDATE
      `);
      const event = rows[0];
      if (!event) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "referral_runtime_control"
          SET "state" = 'NORMAL',
              "normalActivatedAt" = CURRENT_TIMESTAMP,
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = ${referralRuntimeControlId}
        `);
        return null;
      }

      try {
        const resultReferralId = await this.applyEvent(tx, event);
        await tx.referralContingencyEvent.update({
          where: { id: event.id },
          data: {
            status: 'APPLIED',
            attempts: { increment: 1 },
            lastError: null,
            resultReferralId,
            processedAt: new Date(),
          },
        });
        return event.id;
      } catch (error) {
        throw new ReferralContingencyReplayError(event.id, error);
      }
    });
  }

  private async applyEvent(tx: Prisma.TransactionClient, event: PendingEvent) {
    if (event.type === 'CREATE_PENDING') {
      const payload = this.createPayload(event.payload);
      const existing = await tx.referral.findFirst({
        where: { referredClientReferenceId: payload.referredClientReferenceId, deletedAt: null },
      });
      if (existing) {
        if (
          existing.referredClientId === payload.referredClientId &&
          existing.referrerClientId === payload.referrerClientId
        ) {
          return existing.id;
        }
        throw new ConflictException('Evento de criacao conflita com outra indicacao ativa.');
      }

      const created = await this.referrals.createPending(
        tx,
        {
          ...payload,
          rewardValue:
            payload.rewardValue === null ? null : new Prisma.Decimal(payload.rewardValue),
        },
        { fromReplay: true },
      );
      if (!created) throw new ConflictException('Evento de criacao nao produziu indicacao.');
      return created.id;
    }

    if (event.type === 'QUALIFY_AFTER_INITIAL_ACTIVATION') {
      const payload = this.qualifyPayload(event.payload);
      const current = await tx.referral.findFirst({
        where: { referredClientReferenceId: payload.referredClientReferenceId, deletedAt: null },
      });
      if (
        current?.qualificationReceivableId === payload.receivableId &&
        (current.status === 'QUALIFIED' || current.status === 'REWARDED')
      ) {
        return current.id;
      }

      const qualified = await this.referrals.qualifyAfterInitialActivation(
        tx,
        payload.referredClientId,
        payload.referredClientReferenceId,
        payload.receivableId,
        payload.actorUserId,
        { fromReplay: true },
      );
      if (!qualified) throw new ConflictException('Evento de qualificacao nao e mais aplicavel.');
      return qualified.id;
    }

    const payload = this.cancelPayload(event.payload);
    const current = await tx.referral.findFirst({
      where: { referredClientReferenceId: payload.referredClientReferenceId, deletedAt: null },
    });
    if (current?.status === 'CANCELED') return current.id;

    const canceled = await this.referrals.cancelPendingForReferenceBeforePayment(
      tx,
      payload.referredClientId,
      payload.referredClientReferenceId,
      payload.reason,
      payload.actorUserId,
      undefined,
      { fromReplay: true },
    );
    if (!canceled) throw new ConflictException('Evento de cancelamento nao e mais aplicavel.');
    return canceled.id;
  }

  private async beginOrResumeReplay() {
    return this.prisma.$transaction(async (tx) => {
      const state = await lockReferralRuntimeControlForRecovery(tx);
      const pendingRows = await tx.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS "count"
        FROM "referral_contingency_events"
        WHERE "status" = 'PENDING'
      `);
      const pending = Number(pendingRows[0]?.count ?? 0n);

      if (state === 'NORMAL' && pending === 0) return state;
      if (state === 'REPLAYING') return state;

      await tx.$executeRaw(Prisma.sql`
        UPDATE "referral_runtime_control"
        SET "state" = 'REPLAYING',
            "replayStartedAt" = CURRENT_TIMESTAMP,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${referralRuntimeControlId}
      `);
      return 'REPLAYING' as const;
    });
  }

  private async finalizeReplayIfDrained() {
    return this.prisma.$transaction(async (tx) => {
      const state = await lockReferralRuntimeControlForRecovery(tx);
      if (state !== 'REPLAYING') return state;

      const rows = await tx.$queryRaw<Array<{ pending: boolean }>>(Prisma.sql`
        SELECT EXISTS (
          SELECT 1 FROM "referral_contingency_events" WHERE "status" = 'PENDING'
        ) AS "pending"
      `);
      if (rows[0]?.pending) return state;

      await tx.$executeRaw(Prisma.sql`
        UPDATE "referral_runtime_control"
        SET "state" = 'NORMAL',
            "normalActivatedAt" = CURRENT_TIMESTAMP,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${referralRuntimeControlId}
      `);
      return 'NORMAL' as const;
    });
  }

  private createPayload(value: Prisma.JsonValue): ReferralContingencyCreatePayload {
    const data = this.objectPayload(value);
    return {
      referredClientId: this.stringField(data, 'referredClientId'),
      referredClientReferenceId: this.stringField(data, 'referredClientReferenceId'),
      referrerClientId: this.stringField(data, 'referrerClientId'),
      rewardType: this.enumField(data, 'rewardType', ['FREE_MONTH', 'CREDIT', 'CUSTOM']),
      rewardValue: this.nullableStringField(data, 'rewardValue'),
      rewardDescription: this.nullableStringField(data, 'rewardDescription'),
      origin: this.enumField(data, 'origin', ['AUTOMATIC', 'MANUAL']),
      actorUserId: this.nullableStringField(data, 'actorUserId'),
    };
  }

  private qualifyPayload(value: Prisma.JsonValue): ReferralContingencyQualifyPayload {
    const data = this.objectPayload(value);
    return {
      referredClientId: this.stringField(data, 'referredClientId'),
      referredClientReferenceId: this.stringField(data, 'referredClientReferenceId'),
      receivableId: this.stringField(data, 'receivableId'),
      actorUserId: this.nullableStringField(data, 'actorUserId'),
    };
  }

  private cancelPayload(value: Prisma.JsonValue): ReferralContingencyCancelPayload {
    const data = this.objectPayload(value);
    return {
      referredClientId: this.stringField(data, 'referredClientId'),
      referredClientReferenceId: this.stringField(data, 'referredClientReferenceId'),
      reason: this.nullableStringField(data, 'reason'),
      actorUserId: this.nullableStringField(data, 'actorUserId'),
    };
  }

  private objectPayload(value: Prisma.JsonValue) {
    if (!value || Array.isArray(value) || typeof value !== 'object') {
      throw new Error('Payload de contingencia invalido.');
    }
    return value as Record<string, Prisma.JsonValue>;
  }

  private stringField(data: Record<string, Prisma.JsonValue>, field: string) {
    const value = data[field];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`Campo invalido: ${field}.`);
    return value;
  }

  private nullableStringField(data: Record<string, Prisma.JsonValue>, field: string) {
    const value = data[field];
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') throw new Error(`Campo invalido: ${field}.`);
    return value;
  }

  private enumField<const T extends string>(
    data: Record<string, Prisma.JsonValue>,
    field: string,
    accepted: readonly T[],
  ) {
    const value = this.stringField(data, field);
    if (!accepted.includes(value as T)) throw new Error(`Campo invalido: ${field}.`);
    return value as T;
  }
}
