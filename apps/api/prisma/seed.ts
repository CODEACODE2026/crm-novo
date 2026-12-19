import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { getBcryptRounds, passwordFitsBcrypt } from '../src/auth/password-policy';

const prisma = new PrismaClient();

async function main() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const name = process.env.ADMIN_NAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  const rounds = getBcryptRounds(process.env.BCRYPT_ROUNDS);

  if (!email || !name || !password) {
    throw new Error('ADMIN_EMAIL, ADMIN_NAME and ADMIN_PASSWORD are required to seed admin user.');
  }

  if (password.length < 12 || !passwordFitsBcrypt(password)) {
    throw new Error('ADMIN_PASSWORD must have 12 characters and at most 72 bytes in UTF-8.');
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.info(`Admin user already exists for ${email}. Existing credentials were preserved.`);
    return;
  }

  const passwordHash = await bcrypt.hash(password, rounds);

  await prisma.user.create({
    data: { email, name, passwordHash, role: 'ADMIN' },
  });

  console.info(`Initial admin user created for ${email}. Password was not printed.`);
}

main()
  .finally(async () => {
    await prisma.$disconnect();
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
