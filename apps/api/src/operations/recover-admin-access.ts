import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { AuthSecurityEventType, AuthSessionRevokeReason, PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { assertNewPasswordPolicy, getBcryptRounds } from '../auth/password-policy';

async function readSecret(prompt: string) {
  if (!stdin.isTTY || !stdout.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('A recuperação exige um terminal TTY para entrada secreta.');
  }

  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');

  return new Promise<string>((resolve, reject) => {
    let value = '';
    const finish = (error?: Error) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string | Buffer) => {
      for (const character of String(chunk)) {
        if (character === '\u0003') {
          finish(new Error('Recuperação cancelada.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = Array.from(value).slice(0, -1).join('');
          continue;
        }
        if (character >= ' ') value += character;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error('A recuperação administrativa só pode ser executada em terminal interativo.');
  }

  const reader = createInterface({ input: stdin, output: stdout });
  const email = (await reader.question('E-mail do administrador existente: ')).trim().toLowerCase();
  reader.close();
  const password = await readSecret('Nova senha: ');
  const confirmation = await readSecret('Confirme a nova senha: ');
  if (password !== confirmation) throw new Error('A confirmação não confere.');
  assertNewPasswordPolicy(password);

  const prisma = new PrismaClient();
  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (!existing || existing.role !== 'ADMIN') {
      throw new Error('Administrador existente não encontrado. Nenhum usuário foi criado.');
    }

    const passwordHash = await bcrypt.hash(password, getBcryptRounds(process.env.BCRYPT_ROUNDS));
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "users" WHERE "id" = ${existing.id}::uuid FOR UPDATE
      `;
      const current = await tx.user.findUnique({ where: { id: existing.id } });
      if (!current || current.role !== 'ADMIN') throw new Error('Administrador não encontrado.');

      await tx.user.update({
        where: { id: current.id },
        data: {
          active: true,
          authVersion: { increment: 1 },
          failedLoginCount: 0,
          failedLoginWindowStartedAt: null,
          lockedUntil: null,
          passwordChangedAt: now,
          passwordHash,
        },
      });
      await tx.authSession.updateMany({
        where: { userId: current.id, revokedAt: null },
        data: { revokedAt: now, revokeReason: AuthSessionRevokeReason.ADMIN_RECOVERY },
      });
      await tx.authSecurityEvent.create({
        data: {
          userId: current.id,
          type: AuthSecurityEventType.ADMIN_RECOVERY,
          metadata: { reactivated: !current.active },
        },
      });
    });

    console.info('Recuperação concluída. Todas as sessões anteriores foram revogadas.');
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Falha na recuperação administrativa.');
  process.exitCode = 1;
});
