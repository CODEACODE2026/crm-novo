import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma, type ReferralRuntimeState } from '@prisma/client';
import type { ReferralRuntimeMode } from './referral-runtime-mode';

export const referralRuntimeControlId = 'GLOBAL';
const referralRuntimeFenceKey = 764_015_670_001n;

type RuntimeControlTx = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;

type RuntimeControlRow = {
  state: ReferralRuntimeState;
};

export const referralRecoveryError = {
  code: 'REFERRAL_RECOVERY_IN_PROGRESS',
  message:
    'Indicacoes estao recuperando eventos da contingencia. Operacoes manuais permanecem bloqueadas ate a drenagem integral.',
} as const;

async function acquireReferralProducerFence(tx: RuntimeControlTx) {
  await tx.$queryRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock_shared(${referralRuntimeFenceKey}::bigint)::text AS "locked"
  `);
}

async function acquireReferralRecoveryFence(tx: RuntimeControlTx) {
  await tx.$queryRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock(${referralRuntimeFenceKey}::bigint)::text AS "locked"
  `);
}

async function readReferralRuntimeControl(tx: RuntimeControlTx) {
  const rows = await tx.$queryRaw<RuntimeControlRow[]>(Prisma.sql`
    SELECT "state"
    FROM "referral_runtime_control"
    WHERE "id" = ${referralRuntimeControlId}
  `);
  const row = rows[0];
  if (!row) throw new Error('Controle duravel do runtime de indicacoes ausente.');
  return row.state;
}

export async function lockReferralRuntimeControlForRecovery(tx: RuntimeControlTx) {
  await acquireReferralRecoveryFence(tx);
  const rows = await tx.$queryRaw<RuntimeControlRow[]>(Prisma.sql`
    SELECT "state"
    FROM "referral_runtime_control"
    WHERE "id" = ${referralRuntimeControlId}
    FOR UPDATE
  `);
  const row = rows[0];
  if (!row) throw new Error('Controle duravel do runtime de indicacoes ausente.');
  return row.state;
}

export async function activateReferralContingency(tx: RuntimeControlTx) {
  const state = await lockReferralRuntimeControlForRecovery(tx);
  if (state === 'CONTINGENCY') return state;

  await tx.$executeRaw(Prisma.sql`
    UPDATE "referral_runtime_control"
    SET "state" = 'CONTINGENCY',
        "contingencyActivatedAt" = CURRENT_TIMESTAMP,
        "replayStartedAt" = NULL,
        "normalActivatedAt" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = ${referralRuntimeControlId}
  `);
  return 'CONTINGENCY' as const;
}

export async function lockReferralProducerFence(
  tx: RuntimeControlTx,
  runtimeMode: ReferralRuntimeMode,
) {
  await acquireReferralProducerFence(tx);
  const state = await readReferralRuntimeControl(tx);
  if (runtimeMode === 'SCHEMA67_CONTINGENCY_READ_ONLY' && state === 'NORMAL') {
    throw new Error('Runtime de contingencia iniciou sem ativar o fence duravel de indicacoes.');
  }
  return state;
}

export async function shouldJournalReferralHook(
  tx: RuntimeControlTx,
  runtimeMode: ReferralRuntimeMode,
) {
  const state = await lockReferralProducerFence(tx, runtimeMode);
  return state !== 'NORMAL';
}

export async function assertReferralManualWritesAllowed(
  tx: RuntimeControlTx,
  runtimeMode: ReferralRuntimeMode,
) {
  const state = await lockReferralProducerFence(tx, runtimeMode);
  if (runtimeMode === 'SCHEMA67_CONTINGENCY_READ_ONLY' || state !== 'NORMAL') {
    throw new ServiceUnavailableException(referralRecoveryError);
  }
}
