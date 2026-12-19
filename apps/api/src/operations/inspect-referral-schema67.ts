import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { inspectReferralSchema67 } from '../referrals/referral-schema67-inspection';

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

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
