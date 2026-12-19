import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AuthService } from './auth.service';
import { AuthSessionEventsService } from './auth-session-events.service';

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === '1';
const jwtSecret = 'auth-account-postgres-test-secret-32-bytes-minimum';

describe.skipIf(!runDatabaseTests)('Auth account management PostgreSQL 12.22', () => {
  const prisma = new PrismaClient();
  const userIds = new Set<string>();

  function createService() {
    const config = new ConfigService({
      AUTH_REFRESH_CONCURRENCY_GRACE_SECONDS: '5',
      AUTH_REFRESH_EXPIRES_DAYS: '7',
      BCRYPT_ROUNDS: '12',
      JWT_EXPIRES_IN: '15m',
      NODE_ENV: 'test',
    });
    const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '15m' } });
    return {
      jwt,
      service: new AuthService(prisma as never, jwt, config, new AuthSessionEventsService()),
    };
  }

  async function createUser(password = 'StrongPassword!234') {
    const id = randomUUID();
    userIds.add(id);
    return prisma.user.create({
      data: {
        id,
        email: `auth-${id}@example.com`,
        name: 'Auth Test Admin',
        passwordHash: await bcrypt.hash(password, 12),
        role: 'ADMIN',
      },
    });
  }

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterEach(async () => {
    const ids = [...userIds];
    await prisma.authSecurityEvent.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    userIds.clear();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('rejects every legacy JWT without sid/fid/authVersion during cutover', async () => {
    const user = await createUser();
    const { jwt, service } = createService();
    const legacyToken = await jwt.signAsync({ sub: user.id, email: user.email, role: user.role });

    await expect(service.validateToken(legacyToken)).resolves.toBeNull();
    await expect(prisma.authSession.count({ where: { userId: user.id } })).resolves.toBe(0);
  });

  it('rotates one refresh concurrently across tabs without revoking the family', async () => {
    const user = await createUser();
    const { service } = createService();
    const login = await service.login(user.email, 'StrongPassword!234');

    const [first, second] = await Promise.all([
      service.refresh(login.refreshToken),
      service.refresh(login.refreshToken),
    ]);

    expect(first.user.sessionFamilyId).toBe(login.user.sessionFamilyId);
    expect(second.user.sessionFamilyId).toBe(login.user.sessionFamilyId);
    expect(first.user.sessionId).not.toBe(second.user.sessionId);
    await expect(service.validateToken(first.accessToken)).resolves.toMatchObject({ id: user.id });
    await expect(service.validateToken(second.accessToken)).resolves.toMatchObject({ id: user.id });
    await expect(
      prisma.authSession.count({
        where: { familyId: login.user.sessionFamilyId, revokedAt: null },
      }),
    ).resolves.toBe(3);
  });

  it('detects refresh reuse after the grace window and revokes every branch', async () => {
    const user = await createUser();
    const { service } = createService();
    const login = await service.login(user.email, 'StrongPassword!234');
    const rotated = await service.refresh(login.refreshToken);
    await prisma.authSession.update({
      where: { id: login.user.sessionId },
      data: { consumedAt: new Date(Date.now() - 10_000) },
    });

    await expect(service.refresh(login.refreshToken)).rejects.toThrow('Credenciais inválidas');
    await expect(service.validateToken(rotated.accessToken)).resolves.toBeNull();
    await expect(
      prisma.authSession.count({
        where: { familyId: login.user.sessionFamilyId, revokedAt: null },
      }),
    ).resolves.toBe(0);
  });

  it('changes the hash and revokes all sessions atomically', async () => {
    const user = await createUser();
    const { service } = createService();
    const first = await service.login(user.email, 'StrongPassword!234');
    const second = await service.login(user.email, 'StrongPassword!234');

    await service.changePassword(
      first.user,
      'StrongPassword!234',
      'NewStrongPassword!567',
      'NewStrongPassword!567',
    );

    await expect(service.validateToken(first.accessToken)).resolves.toBeNull();
    await expect(service.validateToken(second.accessToken)).resolves.toBeNull();
    await expect(service.login(user.email, 'StrongPassword!234')).rejects.toThrow(
      'Credenciais inválidas',
    );
    await expect(service.login(user.email, 'NewStrongPassword!567')).resolves.toMatchObject({
      user: { id: user.id, authVersion: 2 },
    });
    const persisted = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(persisted.authVersion).toBe(2);
    expect(persisted.passwordChangedAt).not.toBeNull();
    expect(await bcrypt.compare('NewStrongPassword!567', persisted.passwordHash)).toBe(true);
  });

  it('serializes password change against refresh without deadlock or active stale sessions', async () => {
    const user = await createUser();
    const { service } = createService();
    const login = await service.login(user.email, 'StrongPassword!234');

    const outcomes = await Promise.allSettled([
      service.refresh(login.refreshToken),
      service.changePassword(
        login.user,
        'StrongPassword!234',
        'ConcurrentPassword!567',
        'ConcurrentPassword!567',
      ),
    ]);

    expect(outcomes.some((outcome) => outcome.status === 'fulfilled')).toBe(true);
    const current = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(current.authVersion).toBe(2);
    await expect(
      prisma.authSession.count({
        where: { userId: user.id, authVersion: 1, revokedAt: null },
      }),
    ).resolves.toBe(0);
  });

  it('serializes logout against refresh and remains revoked after service restart', async () => {
    const user = await createUser();
    const firstService = createService().service;
    const login = await firstService.login(user.email, 'StrongPassword!234');

    await Promise.allSettled([
      firstService.refresh(login.refreshToken),
      firstService.logout(login.refreshToken),
    ]);

    const restartedService = createService().service;
    await expect(restartedService.validateToken(login.accessToken)).resolves.toBeNull();
    await expect(
      prisma.authSession.count({
        where: { familyId: login.user.sessionFamilyId, revokedAt: null },
      }),
    ).resolves.toBe(0);
  });

  it('persists account lockout across service restart and releases it after expiry', async () => {
    const user = await createUser();
    const service = createService().service;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await expect(service.login(user.email, 'WrongPassword!234')).rejects.toThrow(
        'Credenciais inválidas',
      );
    }

    const locked = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(locked.lockedUntil).not.toBeNull();
    await expect(createService().service.login(user.email, 'StrongPassword!234')).rejects.toThrow(
      'Credenciais inválidas',
    );

    await prisma.user.update({
      where: { id: user.id },
      data: { lockedUntil: new Date(Date.now() - 1) },
    });
    await expect(
      createService().service.login(user.email, 'StrongPassword!234'),
    ).resolves.toMatchObject({ user: { id: user.id } });
  });

  it('rejects bcrypt-truncated multibyte passwords before changing state', async () => {
    const user = await createUser();
    const { service } = createService();
    const login = await service.login(user.email, 'StrongPassword!234');
    const tooManyBytes = '🔐'.repeat(19);

    await expect(
      service.changePassword(login.user, 'StrongPassword!234', tooManyBytes, tooManyBytes),
    ).rejects.toThrow('72 bytes');
    await expect(service.validateToken(login.accessToken)).resolves.toMatchObject({ id: user.id });
  });
});
