import 'reflect-metadata';
import type { Server } from 'node:http';
import {
  Module,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { NestFactory } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Prisma, PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../common/prisma/prisma.module';
import { UsersService } from '../users/users.service';
import { EvaluateWhatsAppRecoveryDiagnosticDto } from './dto/evaluate-whatsapp-recovery-diagnostic.dto';
import { WhatsAppRecoveryDiagnosticController } from './whatsapp-recovery-diagnostic.controller';
import { WhatsAppRecoveryDiagnosticModule } from './whatsapp-recovery-diagnostic.module';

const runDatabaseTests = process.env.RUN_DATABASE_DIAGNOSTIC_TESTS === '1';
const referenceKey = 'task8e-http-e2e-reference-key-minimum-32-characters';
const jwtSecret = 'task8e-http-e2e-jwt-secret-minimum-32-characters';

interface StartedApp {
  app: INestApplication;
  baseUrl: string;
}

describe.skipIf(!runDatabaseTests)(
  'WhatsApp recovery diagnostic real Nest HTTP pipeline',
  () => {
    const prisma = new PrismaClient();
    const apps: StartedApp[] = [];
    const createdIds = {
      clients: new Set<string>(),
      connections: new Set<string>(),
      conversations: new Set<string>(),
      messages: new Set<string>(),
      plans: new Set<string>(),
      users: new Set<string>(),
    };
    let enabled: StartedApp;
    let disabled: StartedApp;
    let timeoutApp: StartedApp;
    let adminCookie: string;
    let input: {
      comparisonMode: 'CANONICAL_ONLY';
      predecessorConversationIds: string[];
      targetConnectionId: string;
    };

    beforeAll(async () => {
      // Vitest transpiles without TypeScript's emitted design metadata. Mirror the
      // metadata emitted by the production tsc build so the real ValidationPipe
      // receives the same DTO metatype as it does at runtime.
      Reflect.defineMetadata(
        'design:paramtypes',
        [Object, EvaluateWhatsAppRecoveryDiagnosticDto],
        WhatsAppRecoveryDiagnosticController.prototype,
        'evaluate',
      );
      await prisma.$connect();
      const admin = await createUser('ADMIN');
      input = await createRecoveryCase();
      enabled = await createApp(true, 5_000, 8_000);
      disabled = await createApp(false, 5_000, 8_000);
      timeoutApp = await createApp(true, 100, 500);
      apps.push(enabled, disabled, timeoutApp);
      adminCookie = await login(enabled, admin.email, admin.password);
    });

    afterEach(async () => {
      await prisma.$executeRaw(
        Prisma.sql`DELETE FROM "whatsapp_recovery_diagnostic_throttles"`,
      );
    });

    afterAll(async () => {
      await Promise.all(apps.map(({ app }) => app.close()));
      await prisma.whatsAppMessage.deleteMany({
        where: { id: { in: [...createdIds.messages] } },
      });
      await prisma.whatsAppConversation.deleteMany({
        where: { id: { in: [...createdIds.conversations] } },
      });
      await prisma.whatsAppConnection.deleteMany({
        where: { id: { in: [...createdIds.connections] } },
      });
      await prisma.client.deleteMany({
        where: { id: { in: [...createdIds.clients] } },
      });
      await prisma.plan.deleteMany({
        where: { id: { in: [...createdIds.plans] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [...createdIds.users] } },
      });
      await prisma.$disconnect();
    });

    it('enforces JWT and ADMIN through the real HTTP pipeline', async () => {
      expect((await evaluate(enabled, undefined, input)).status).toBe(401);
      expect((await evaluate(enabled, 'crm_novo_auth=invalid', input)).status).toBe(
        401,
      );
      expect((await evaluate(enabled, adminCookie, input)).status).toBe(201);
    });

    it('returns 403 for a JWT-authenticated non-ADMIN principal before throttle', async () => {
      const users = enabled.app.get(UsersService);
      const admin = await prisma.user.findFirstOrThrow({
        where: { id: { in: [...createdIds.users] } },
      });
      const lookup = vi
        .spyOn(users, 'findActiveById')
        .mockResolvedValueOnce({ ...admin, role: 'VIEWER' } as never);
      try {
        const response = await evaluate(enabled, adminCookie, input);
        expect(response.status).toBe(403);
        const serialized = JSON.stringify(await response.json());
        expect(serialized).not.toContain(input.targetConnectionId);
        expect(serialized).not.toContain(input.predecessorConversationIds[0]!);
        await expect(throttleRows()).resolves.toBe(0);
      } finally {
        lookup.mockRestore();
      }
    });

    it('blocks a disabled flag before shared throttle admission', async () => {
      const cookie = await login(disabled, await adminEmail(), 'Task8E-password!');
      const response = await evaluate(disabled, cookie, input);
      expect(response.status).toBe(404);
      await expect(throttleRows()).resolves.toBe(0);
    });

    it.each(['apply', 'send', 'prepare', 'link', 'unknown']) (
      'rejects forbidden or unknown field %s through the real HTTP pipeline',
      async (property) => {
        const invalid = await evaluate(enabled, adminCookie, {
          ...input,
          [property]: true,
        });
        expect(invalid.status).toBe(400);
        const serialized = JSON.stringify(await invalid.json());
        expect(serialized).not.toContain(input.targetConnectionId);
        expect(serialized).not.toContain(input.predecessorConversationIds[0]!);
        expect(serialized).not.toMatch(/phone|jid|lid|token|stack|sql/i);
        await expect(throttleRows()).resolves.toBe(1);
      },
    );

    it('sanitizes successful output through the real ValidationPipe', async () => {
      const response = await evaluate(enabled, adminCookie, input);
      expect(response.status).toBe(201);
      const body = (await response.json()) as unknown;
      expect(body).toMatchObject({
        comparisonMode: 'CANONICAL_ONLY',
        mode: 'DIAGNOSTIC_READ_ONLY',
        notAuthorization: true,
        summary: { total: 1 },
      });
      const serialized = JSON.stringify(body);
      for (const rawId of [
        input.targetConnectionId,
        input.predecessorConversationIds[0]!,
      ]) {
        expect(serialized).not.toContain(rawId);
      }
      expect(serialized).not.toMatch(/phone|jid|lid|token|stack|sql/i);
    });

    it('enforces four attempts across independent Nest application instances', async () => {
      const secondEnabled = await createApp(true, 5_000, 8_000);
      apps.push(secondEnabled);
      const secondCookie = await login(
        secondEnabled,
        await adminEmail(),
        'Task8E-password!',
      );
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 4; attempt += 1) {
        statuses.push(
          (
            await evaluate(
              attempt % 2 === 0 ? enabled : secondEnabled,
              attempt % 2 === 0 ? adminCookie : secondCookie,
              input,
            )
          ).status,
        );
      }
      expect(statuses).toEqual([201, 201, 201, 201]);
      expect((await evaluate(secondEnabled, secondCookie, input)).status).toBe(429);
    });

    it('returns a sanitized timeout envelope and releases coordination locks', async () => {
      const cookie = await login(
        timeoutApp,
        await adminEmail(),
        'Task8E-password!',
      );
      const lockAcquired = deferred();
      const releaseLock = deferred();
      const blocker = prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(
            'LOCK TABLE "whatsapp_conversations" IN ACCESS EXCLUSIVE MODE',
          );
          lockAcquired.resolve();
          await releaseLock.promise;
        },
        { timeout: 5_000 },
      );
      await lockAcquired.promise;
      const response = await evaluate(timeoutApp, cookie, input);
      releaseLock.resolve();
      await blocker;

      expect(response.status).toBe(408);
      const serialized = JSON.stringify(await response.json());
      expect(serialized).not.toContain(input.predecessorConversationIds[0]!);
      expect(serialized).not.toMatch(/phone|jid|lid|token|stack|sql/i);

      await expect(evaluate(timeoutApp, cookie, input)).resolves.toMatchObject({
        status: 201,
      });
    });

    async function createApp(
      enabledFlag: boolean,
      statementTimeoutMs: number,
      transactionTimeoutMs: number,
    ): Promise<StartedApp> {
      @Module({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            load: [
              () => ({
                JWT_SECRET: jwtSecret,
                NODE_ENV: 'test',
                WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED: String(enabledFlag),
                WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY: referenceKey,
                WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS:
                  String(statementTimeoutMs),
                WHATSAPP_RECOVERY_DIAGNOSTIC_TRANSACTION_TIMEOUT_MS:
                  String(transactionTimeoutMs),
              }),
            ],
          }),
          ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
          PrismaModule,
          AuthModule,
          WhatsAppRecoveryDiagnosticModule,
        ],
        providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
      })
      class DiagnosticHttpTestModule {}

      const app = await NestFactory.create(DiagnosticHttpTestModule, {
        logger: false,
      });
      app.use(cookieParser());
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      await app.listen(0, '127.0.0.1');
      const address = (app.getHttpServer() as Server).address();
      if (!address || typeof address === 'string') {
        throw new Error('HTTP test server did not expose a TCP port.');
      }
      return { app, baseUrl: `http://127.0.0.1:${address.port}` };
    }

    async function login(app: StartedApp, email: string, password: string) {
      const response = await fetch(`${app.baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const responseBody = await response.clone().text();
      expect(response.status, responseBody).toBe(201);
      const cookie = response.headers.get('set-cookie');
      if (!cookie) throw new Error('Login did not return an auth cookie.');
      return cookie.split(';', 1)[0]!;
    }

    function evaluate(app: StartedApp, cookie: string | undefined, body: unknown) {
      return fetch(`${app.baseUrl}/whatsapp/recovery-diagnostics/evaluate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      });
    }

    async function createUser(role: 'ADMIN') {
      const id = randomUUID();
      const email = `task8e-${role.toLowerCase()}-${randomUUID()}@example.test`;
      const password = 'Task8E-password!';
      const passwordHash = await bcrypt.hash(password, 4);
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "users" (
          id, name, email, "passwordHash", role, active, "createdAt", "updatedAt"
        ) VALUES (
          ${id}::uuid,
          ${`Task8E ${role}`},
          ${email},
          ${passwordHash},
          ${role}::"UserRole",
          true,
          clock_timestamp(),
          clock_timestamp()
        )
      `);
      createdIds.users.add(id);
      return { email, password };
    }

    async function adminEmail() {
      const admin = await prisma.user.findFirstOrThrow({
        where: { id: { in: [...createdIds.users] }, role: 'ADMIN' },
        select: { email: true },
      });
      return admin.email;
    }

    async function createRecoveryCase() {
      const original = await createConnection('original', false);
      const current = await createConnection('current', true);
      const plan = await prisma.plan.create({
        data: {
          name: `Task8E plan ${randomUUID()}`,
          durationMonths: 1,
          defaultValue: '10.00',
        },
      });
      createdIds.plans.add(plan.id);
      const phone = '554499992099';
      const client = await prisma.client.create({
        data: {
          name: `Task8E client ${randomUUID()}`,
          phone,
          phoneNormalized: phone,
          phoneE164: `+${phone}`,
          reference: `TASK8E-${randomUUID()}`,
          planId: plan.id,
          recurringValue: '10.00',
          dueDate: new Date('2026-12-01T00:00:00.000Z'),
          billingAnchorDay: 1,
          billingNoticeDays: 3,
        },
      });
      createdIds.clients.add(client.id);
      const conversation = await prisma.whatsAppConversation.create({
        data: {
          whatsAppConnectionId: original.id,
          clientId: client.id,
          phone,
          phoneNormalized: phone,
          phoneE164: `+${phone}`,
          contactName: 'Task8E contact',
        },
      });
      createdIds.conversations.add(conversation.id);
      const message = await prisma.whatsAppMessage.create({
        data: {
          conversationId: conversation.id,
          whatsAppConnectionId: original.id,
          providerMessageId: `task8e-provider-${randomUUID()}`,
          direction: 'INBOUND',
          type: 'TEXT',
          status: 'DELIVERED',
          text: 'task8e isolated fixture',
          rawMetadata: { providerJids: { lids: [`task8e-${randomUUID()}@lid`] } },
        },
      });
      createdIds.messages.add(message.id);
      return {
        comparisonMode: 'CANONICAL_ONLY' as const,
        predecessorConversationIds: [conversation.id],
        targetConnectionId: current.id,
      };
    }

    async function createConnection(label: string, active: boolean) {
      const connection = await prisma.whatsAppConnection.create({
        data: {
          name: `Task8E ${label} ${randomUUID()}`,
          providerUserId: `task8e-user-${randomUUID()}`,
          providerInstanceName: `task8e-instance-${randomUUID()}`,
          providerTokenEncrypted: 'isolated-encrypted-token',
          phone: '5544999900000',
          status: active ? 'CONNECTED' : 'ERROR',
          connected: active,
          loggedIn: active,
          webhookConfigured: active,
        },
      });
      createdIds.connections.add(connection.id);
      return connection;
    }

    async function throttleRows() {
      const rows = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
        SELECT count(*)::int AS count
        FROM "whatsapp_recovery_diagnostic_throttles"
      `);
      return rows[0]?.count ?? -1;
    }
  },
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
