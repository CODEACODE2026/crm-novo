import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { inspectReferralSchema67 } from '../src/referrals/referral-schema67-inspection';

export { inspectReferralSchema67 } from '../src/referrals/referral-schema67-inspection';

async function main() {
  const prisma = new PrismaClient();
  try {
    const result = await inspectReferralSchema67(prisma);
    console.info(JSON.stringify(result, null, 2));
    if (result.state === 'INCOMPATIBLE_OR_PARTIAL') process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('inspect-referral-schema67.ts')) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
