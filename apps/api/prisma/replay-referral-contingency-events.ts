import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { ReferralContingencyReplayService } from '../src/referrals/referral-contingency-replay.service';
import { ReferralsService } from '../src/referrals/referrals.service';

function readLimit(argv: string[]) {
  if (argv.length === 0) return 100;
  if (argv.length !== 2 || argv[0] !== '--limit') {
    throw new Error('Uso: referrals:replay-contingency -- --limit NUMERO');
  }
  const limit = Number(argv[1]);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
    throw new Error('--limit deve ser inteiro entre 1 e 1000.');
  }
  return limit;
}

async function main() {
  process.env.REFERRAL_RUNTIME_MODE = 'NORMAL';
  const prisma = new PrismaClient();
  const referrals = new ReferralsService(prisma as never);
  const replay = new ReferralContingencyReplayService(prisma as never, referrals);

  try {
    const result = await replay.replay(readLimit(process.argv.slice(2)));
    console.info(JSON.stringify(result, null, 2));
    if (result.pending > 0) process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
