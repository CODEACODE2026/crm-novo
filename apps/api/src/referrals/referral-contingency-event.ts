import { Prisma, type ReferralRewardType, type ReferralOrigin } from '@prisma/client';

export type ReferralContingencyCreatePayload = {
  referredClientId: string;
  referredClientReferenceId: string;
  referrerClientId: string;
  rewardType: ReferralRewardType;
  rewardValue: string | null;
  rewardDescription: string | null;
  origin: ReferralOrigin;
  actorUserId: string | null;
};

export type ReferralContingencyQualifyPayload = {
  referredClientId: string;
  referredClientReferenceId: string;
  receivableId: string;
  actorUserId: string | null;
};

export type ReferralContingencyCancelPayload = {
  referredClientId: string;
  referredClientReferenceId: string;
  reason: string | null;
  actorUserId: string | null;
};

export type ReferralContingencyPayload =
  | ReferralContingencyCreatePayload
  | ReferralContingencyQualifyPayload
  | ReferralContingencyCancelPayload;

type ContingencyEventTx = Pick<Prisma.TransactionClient, 'referralContingencyEvent'>;

export async function enqueueReferralContingencyEvent(
  tx: ContingencyEventTx,
  event: {
    idempotencyKey: string;
    type: 'CREATE_PENDING' | 'QUALIFY_AFTER_INITIAL_ACTIVATION' | 'CANCEL_BEFORE_PAYMENT';
    payload: ReferralContingencyPayload;
  },
) {
  await tx.referralContingencyEvent.createMany({
    data: {
      idempotencyKey: event.idempotencyKey,
      type: event.type,
      payload: event.payload,
    },
    skipDuplicates: true,
  });
}

export function contingencyCreateKey(referenceId: string, referrerClientId: string) {
  return `CREATE_PENDING:${referenceId}:${referrerClientId}`;
}

export function contingencyQualifyKey(referenceId: string, receivableId: string) {
  return `QUALIFY_AFTER_INITIAL_ACTIVATION:${referenceId}:${receivableId}`;
}

export function contingencyCancelKey(referenceId: string, sourceEventId?: string) {
  return `CANCEL_BEFORE_PAYMENT:${referenceId}:${sourceEventId ?? 'LEGACY'}`;
}
