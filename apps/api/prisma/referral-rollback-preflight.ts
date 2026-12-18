import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { inspectReferralRollbackCompatibility } from '../src/referrals/referral-rollback-preflight';

async function main() {
  const prisma = new PrismaClient();

  try {
    const result = await inspectReferralRollbackCompatibility(prisma);
    console.info(JSON.stringify(result, null, 2));
    if (!result.legacyRuntimeSafe) process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
