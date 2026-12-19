import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { inspectReferralRollbackCompatibility } from '../referrals/referral-rollback-preflight';

async function main() {
  const prisma = new PrismaClient();
  try {
    console.info(JSON.stringify(await inspectReferralRollbackCompatibility(prisma), null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
