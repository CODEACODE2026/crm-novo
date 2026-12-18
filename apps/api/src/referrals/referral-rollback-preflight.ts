import { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma/prisma.service';

type ReferralRollbackTx = Pick<PrismaService, 'referral' | '$queryRaw'>;

export type ReferralRollbackPreflight = {
  legacyApiCommit: '61977f9cd6ca6d23b4b08606db2bf20f52480c77';
  legacyRuntimeSafe: boolean;
  archivedReferralCount: number;
  supersessionCount: number;
  duplicatedReferenceCount: number;
  operationalDecision: 'DIAGNOSTIC_ONLY';
  requiredRollbackRuntime: 'SCHEMA_67_AWARE_CONTINGENCY_REQUIRED';
  reason: string;
};

export async function inspectReferralRollbackCompatibility(
  prisma: ReferralRollbackTx,
): Promise<ReferralRollbackPreflight> {
  const [archivedReferralCount, supersessionCount, duplicatedReferences] = await Promise.all([
    prisma.referral.count({ where: { deletedAt: { not: null } } }),
    prisma.referral.count({ where: { supersedesReferralId: { not: null } } }),
    prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS "count"
      FROM (
        SELECT "referredClientReferenceId"
        FROM "referrals"
        WHERE "referredClientReferenceId" IS NOT NULL
        GROUP BY "referredClientReferenceId"
        HAVING COUNT(*) > 1
      ) duplicated
    `),
  ]);
  const duplicatedReferenceCount = Number(duplicatedReferences[0]?.count ?? 0n);
  const legacyRuntimeSafe = false;

  return {
    legacyApiCommit: '61977f9cd6ca6d23b4b08606db2bf20f52480c77',
    legacyRuntimeSafe,
    archivedReferralCount,
    supersessionCount,
    duplicatedReferenceCount,
    operationalDecision: 'DIAGNOSTIC_ONLY',
    requiredRollbackRuntime: 'SCHEMA_67_AWARE_CONTINGENCY_REQUIRED',
    reason:
      'Depois da migration 67, a API 61977f9 e sempre proibida. Este resultado e somente diagnostico; rollback exige o runtime de contingencia schema-67-aware.',
  };
}
