import { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma/prisma.service';

type ReferralRollbackTx = Pick<PrismaService, 'referral' | '$queryRaw'>;

export type ReferralRollbackPreflight = {
  legacyApiCommit: '61977f9cd6ca6d23b4b08606db2bf20f52480c77';
  legacyRuntimeSafe: boolean;
  archivedReferralCount: number;
  supersessionCount: number;
  duplicatedReferenceCount: number;
  requiredRollbackRuntime: 'LEGACY_61977F9_ALLOWED' | 'SCHEMA_67_AWARE_REQUIRED';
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
  const legacyRuntimeSafe =
    archivedReferralCount === 0 && supersessionCount === 0 && duplicatedReferenceCount === 0;

  return {
    legacyApiCommit: '61977f9cd6ca6d23b4b08606db2bf20f52480c77',
    legacyRuntimeSafe,
    archivedReferralCount,
    supersessionCount,
    duplicatedReferenceCount,
    requiredRollbackRuntime: legacyRuntimeSafe
      ? 'LEGACY_61977F9_ALLOWED'
      : 'SCHEMA_67_AWARE_REQUIRED',
    reason: legacyRuntimeSafe
      ? 'Nenhuma exclusao logica ou sucessao existe; a janela migration 67 -> cutover permanece reversivel para 61977f9.'
      : 'Existem exclusoes/sucessoes que a API 61977f9 nao filtra. Use runtime schema-67-aware para impedir beneficio em registro arquivado.',
  };
}
