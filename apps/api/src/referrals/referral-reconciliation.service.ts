import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { formatBusinessDate } from '../clients/utils/business-date';
import { PrismaService } from '../common/prisma/prisma.service';
import { ReferralsService } from './referrals.service';
import { inspectReferralQualificationEvidence } from './referral-qualification';

type ReconciliationTx = Prisma.TransactionClient | PrismaService;

type ReferralForReconciliation = Prisma.ReferralGetPayload<{
  include: {
    referredClient: { include: { references: true } };
    referredClientReference: true;
    referrerClient: { include: { references: true } };
    rewardClientReference: true;
  };
}>;

export type ReferralReconciliationRow = {
  referralId: string;
  referrer: { id: string; name: string; reference: string };
  referred: { id: string; name: string; reference: string };
  referralStatus: string;
  rewardType: string;
  clientReference: { id: string; reference: string } | null;
  referenceStatus: string | null;
  initialActivationReceivableId: string | null;
  paymentStatus: string | null;
  paidAt: string | null;
  eligible: boolean;
  reason: string;
};

export type ReferralReconciliationApplyResult = {
  dryRun: false;
  candidate: ReferralReconciliationRow;
  applied: boolean;
  before: { status: string; qualifiedAt: string | null };
  after: { status: string; qualifiedAt: string | null };
};

@Injectable()
export class ReferralReconciliationService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ReferralsService) private readonly referralsService: ReferralsService,
  ) {}

  async dryRun(options: { referralId?: string | undefined; limit?: number | undefined } = {}) {
    const limit = options.limit ?? 100;
    const referrals = await this.findReferralsForDryRun(this.prisma, options.referralId, limit);

    return {
      dryRun: true,
      items: await Promise.all(
        referrals.map((referral) => this.inspectReferral(this.prisma, referral)),
      ),
    };
  }

  async apply(referralId: string, actorUserId: string | null = null) {
    if (!referralId.trim()) {
      throw new BadRequestException('Informe uma Referral especifica para aplicar reconciliacao.');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.referralsService.assertManualWritesAllowed(tx);
      const referral = await this.findReferral(tx, referralId);
      const candidate = await this.inspectReferral(tx, referral);

      if (!candidate.eligible || !candidate.initialActivationReceivableId) {
        return {
          dryRun: false,
          candidate,
          applied: false,
          before: this.referralState(referral),
          after: this.referralState(referral),
        } satisfies ReferralReconciliationApplyResult;
      }

      const before = this.referralState(referral);

      await this.referralsService.qualifyAfterInitialActivation(
        tx,
        referral.referredClientId,
        referral.referredClientReferenceId!,
        candidate.initialActivationReceivableId,
        actorUserId,
      );

      const updated = await this.findReferral(tx, referralId);

      return {
        dryRun: false,
        candidate,
        applied:
          before.status !== updated.status ||
          before.qualifiedAt !== this.formatDate(updated.qualifiedAt),
        before,
        after: this.referralState(updated),
      } satisfies ReferralReconciliationApplyResult;
    });
  }

  private async findReferralsForDryRun(
    tx: ReconciliationTx,
    referralId: string | undefined,
    limit: number,
  ) {
    if (referralId) {
      return [await this.findReferral(tx, referralId)];
    }

    return tx.referral.findMany({
      where: { status: 'PENDING', deletedAt: null },
      include: {
        referredClient: { include: { references: true } },
        referredClientReference: true,
        referrerClient: { include: { references: true } },
        rewardClientReference: true,
      },
      orderBy: [{ createdAt: 'asc' }],
      take: Math.max(1, Math.min(limit, 500)),
    });
  }

  private async findReferral(tx: ReconciliationTx, referralId: string) {
    const referral = await tx.referral.findUnique({
      where: { id: referralId },
      include: {
        referredClient: { include: { references: true } },
        referredClientReference: true,
        referrerClient: { include: { references: true } },
        rewardClientReference: true,
      },
    });

    if (!referral) {
      throw new NotFoundException('Indicacao nao encontrada.');
    }

    if (referral.deletedAt) {
      throw new BadRequestException('Indicacao excluida nao pode ser reconciliada.');
    }

    return referral;
  }

  private async inspectReferral(tx: ReconciliationTx, referral: ReferralForReconciliation) {
    if (!referral.referredClientReferenceId || !referral.referredClientReference) {
      return {
        referralId: referral.id,
        referrer: {
          id: referral.referrerClient.id,
          name: referral.referrerClient.name,
          reference: referral.referrerClient.reference,
        },
        referred: {
          id: referral.referredClient.id,
          name: referral.referredClient.name,
          reference: referral.referredClient.reference,
        },
        referralStatus: referral.status,
        rewardType: referral.rewardType,
        clientReference: null,
        referenceStatus: null,
        initialActivationReceivableId: null,
        paymentStatus: null,
        paidAt: null,
        eligible: false,
        reason: 'Indicacao legada sem referencia indicada; associacao automatica bloqueada.',
      } satisfies ReferralReconciliationRow;
    }

    const eligibility = await inspectReferralQualificationEvidence(
      tx,
      referral.status,
      referral.referredClientId,
      referral.referredClientReferenceId,
    );
    const receivable = eligibility.receivable;
    const reference = referral.referredClientReference;
    return {
      referralId: referral.id,
      referrer: {
        id: referral.referrerClient.id,
        name: referral.referrerClient.name,
        reference: referral.referrerClient.reference,
      },
      referred: {
        id: referral.referredClient.id,
        name: referral.referredClient.name,
        reference: referral.referredClient.reference,
      },
      referralStatus: referral.status,
      rewardType: referral.rewardType,
      clientReference: reference ? { id: reference.id, reference: reference.reference } : null,
      referenceStatus: reference?.status ?? null,
      initialActivationReceivableId: receivable?.id ?? null,
      paymentStatus: receivable?.status ?? null,
      paidAt: receivable?.paidAt ? formatBusinessDate(receivable.paidAt) : null,
      eligible: eligibility.eligible,
      reason: eligibility.reason,
    } satisfies ReferralReconciliationRow;
  }

  private referralState(referral: ReferralForReconciliation) {
    return {
      status: referral.status,
      qualifiedAt: this.formatDate(referral.qualifiedAt),
    };
  }

  private formatDate(value: Date | null) {
    return value ? value.toISOString() : null;
  }
}
