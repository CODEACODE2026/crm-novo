import { BadRequestException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthSecurityEventType, AuthSessionRevokeReason, Prisma, type User } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { PrismaService } from '../common/prisma/prisma.service';
import type { AuthenticatedUser } from './authenticated-user';
import {
  getJwtExpiresInMs,
  getRefreshConcurrencyGraceMs,
  getRefreshExpiresInMs,
} from './auth-config';
import { AuthSessionEventsService } from './auth-session-events.service';
import { assertNewPasswordPolicy, getBcryptRounds, passwordFitsBcrypt } from './password-policy';

interface JwtPayload {
  sub: string;
  sid: string;
  fid: string;
  av: number;
}

interface LockedSessionRow {
  id: string;
  familyId: string;
  userId: string;
  authVersion: number;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
}

interface SessionTokenPair {
  accessToken: string;
  refreshToken: string;
  user: AuthenticatedUser;
}

const dummyPasswordHash = '$2a$12$C6UzMDM.H6dfI/f/IKcEe.ogR9u2YD9fy4QxYIuGg.j8M/evS0Vzi';
const loginFailureWindowMs = 15 * 60 * 1000;
const loginLockDurationMs = 15 * 60 * 1000;
const loginFailureThreshold = 8;

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(AuthSessionEventsService)
    private readonly sessionEvents: AuthSessionEventsService,
  ) {}

  async login(email: string, password: string): Promise<SessionTokenPair> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    const passwordIsRepresentable = passwordFitsBcrypt(password);
    const passwordMatches = await bcrypt.compare(
      passwordIsRepresentable ? password : 'invalid-password',
      user?.passwordHash ?? dummyPasswordHash,
    );

    const now = new Date();
    if (user?.active && user.lockedUntil && user.lockedUntil > now) {
      await this.recordLockedLogin(user.id);
      throw this.invalidCredentials();
    }

    if (!user || !user.active || !passwordIsRepresentable || !passwordMatches) {
      if (user?.active) await this.recordFailedLogin(user.id);
      throw this.invalidCredentials();
    }

    const created = await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, user.id);
      const current = await tx.user.findUnique({ where: { id: user.id } });

      if (
        !current?.active ||
        current.passwordHash !== user.passwordHash ||
        (current.lockedUntil && current.lockedUntil > now)
      ) {
        return null;
      }

      const session = await this.createSession(tx, current);
      await tx.user.update({
        where: { id: current.id },
        data: {
          failedLoginCount: 0,
          failedLoginWindowStartedAt: null,
          lastLoginAt: now,
          lockedUntil: null,
        },
      });
      await tx.authSecurityEvent.create({
        data: {
          userId: current.id,
          sessionId: session.id,
          type: AuthSecurityEventType.LOGIN_SUCCEEDED,
        },
      });
      return { current, session };
    });

    if (!created) throw this.invalidCredentials();
    return this.issueTokenPair(created.current, created.session);
  }

  async refresh(refreshToken: string | undefined): Promise<SessionTokenPair> {
    if (!this.isPlausibleRefreshToken(refreshToken)) throw this.invalidCredentials();
    const refreshTokenHash = this.hashRefreshToken(refreshToken);
    const lookup = await this.prisma.authSession.findUnique({
      where: { refreshTokenHash },
      select: { userId: true },
    });
    if (!lookup) throw this.invalidCredentials();

    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, lookup.userId);
      const session = await this.lockSessionByRefreshHash(tx, refreshTokenHash);
      if (!session) return { kind: 'invalid' as const };

      const user = await tx.user.findUnique({ where: { id: session.userId } });
      if (
        !user?.active ||
        session.revokedAt ||
        session.expiresAt <= now ||
        session.authVersion !== user.authVersion
      ) {
        return { kind: 'invalid' as const };
      }

      if (
        session.consumedAt &&
        now.getTime() - session.consumedAt.getTime() > getRefreshConcurrencyGraceMs(this.config)
      ) {
        await tx.authSession.updateMany({
          where: { familyId: session.familyId, revokedAt: null },
          data: {
            revokedAt: now,
            revokeReason: AuthSessionRevokeReason.REFRESH_REUSE,
          },
        });
        await tx.authSecurityEvent.create({
          data: {
            userId: user.id,
            sessionId: session.id,
            type: AuthSecurityEventType.REFRESH_REUSE_DETECTED,
          },
        });
        return {
          kind: 'reuse' as const,
          familyId: session.familyId,
          userId: user.id,
        };
      }

      if (!session.consumedAt) {
        await tx.authSession.update({
          where: { id: session.id },
          data: { consumedAt: now, lastSeenAt: now },
        });
      }

      const child = await this.createSession(tx, user, {
        familyId: session.familyId,
        parentSessionId: session.id,
      });
      await tx.authSecurityEvent.create({
        data: {
          userId: user.id,
          sessionId: child.id,
          type: AuthSecurityEventType.SESSION_REFRESHED,
        },
      });
      return { kind: 'success' as const, user, session: child };
    });

    if (outcome.kind === 'reuse') {
      this.sessionEvents.publish({
        scope: 'family',
        familyId: outcome.familyId,
        userId: outcome.userId,
      });
    }
    if (outcome.kind !== 'success') throw this.invalidCredentials();
    return this.issueTokenPair(outcome.user, outcome.session);
  }

  async validateToken(token: string): Promise<AuthenticatedUser | null> {
    const payload = await this.jwtService.verifyAsync<JwtPayload>(token);
    if (!payload.sid || !payload.fid || !Number.isInteger(payload.av)) return null;

    const now = new Date();
    const session = await this.prisma.authSession.findFirst({
      where: {
        id: payload.sid,
        familyId: payload.fid,
        userId: payload.sub,
        authVersion: payload.av,
        expiresAt: { gt: now },
        revokedAt: null,
        user: { active: true, authVersion: payload.av },
      },
      include: { user: true },
    });
    if (!session) return null;
    return this.toAuthenticatedUser(session.user, session.id, session.familyId);
  }

  async isSessionActive(sessionId: string, userId: string) {
    const now = new Date();
    const count = await this.prisma.authSession.count({
      where: {
        id: sessionId,
        userId,
        expiresAt: { gt: now },
        revokedAt: null,
        user: { active: true },
      },
    });
    return count === 1;
  }

  async logout(refreshToken: string | undefined) {
    if (!this.isPlausibleRefreshToken(refreshToken)) return;
    const refreshTokenHash = this.hashRefreshToken(refreshToken);
    const lookup = await this.prisma.authSession.findUnique({
      where: { refreshTokenHash },
      select: { familyId: true, userId: true },
    });
    if (!lookup) return;

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, lookup.userId);
      await tx.authSession.updateMany({
        where: { familyId: lookup.familyId, revokedAt: null },
        data: { revokedAt: now, revokeReason: AuthSessionRevokeReason.LOGOUT },
      });
      await tx.authSecurityEvent.create({
        data: { userId: lookup.userId, type: AuthSecurityEventType.LOGOUT },
      });
    });
    this.sessionEvents.publish({ scope: 'family', ...lookup });
  }

  async logoutAll(user: AuthenticatedUser) {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, user.id);
      await tx.authSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now, revokeReason: AuthSessionRevokeReason.LOGOUT_ALL },
      });
      await tx.authSecurityEvent.create({
        data: {
          userId: user.id,
          sessionId: user.sessionId,
          type: AuthSecurityEventType.LOGOUT_ALL,
        },
      });
    });
    this.sessionEvents.publish({ scope: 'user', userId: user.id });
  }

  async changePassword(
    user: AuthenticatedUser,
    currentPassword: string,
    newPassword: string,
    confirmation: string,
  ) {
    if (newPassword !== confirmation) {
      throw new BadRequestException('A confirmação da nova senha não confere.');
    }
    assertNewPasswordPolicy(newPassword);
    if (!passwordFitsBcrypt(currentPassword)) throw this.invalidCurrentPassword();

    const current = await this.prisma.user.findUnique({ where: { id: user.id } });
    if (!current?.active || !(await bcrypt.compare(currentPassword, current.passwordHash))) {
      throw this.invalidCurrentPassword();
    }
    if (await bcrypt.compare(newPassword, current.passwordHash)) {
      throw new BadRequestException('A nova senha deve ser diferente da senha atual.');
    }

    const passwordHash = await bcrypt.hash(
      newPassword,
      getBcryptRounds(this.config.get<string>('BCRYPT_ROUNDS')),
    );
    const now = new Date();
    const changed = await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, user.id);
      const locked = await tx.user.findUnique({ where: { id: user.id } });
      if (!locked?.active || locked.passwordHash !== current.passwordHash) return false;

      await tx.user.update({
        where: { id: user.id },
        data: {
          authVersion: { increment: 1 },
          failedLoginCount: 0,
          failedLoginWindowStartedAt: null,
          lockedUntil: null,
          passwordChangedAt: now,
          passwordHash,
        },
      });
      await tx.authSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now, revokeReason: AuthSessionRevokeReason.PASSWORD_CHANGED },
      });
      await tx.authSecurityEvent.create({
        data: {
          userId: user.id,
          sessionId: user.sessionId,
          type: AuthSecurityEventType.PASSWORD_CHANGED,
        },
      });
      return true;
    });

    if (!changed) throw this.invalidCurrentPassword();
    this.sessionEvents.publish({ scope: 'user', userId: user.id });
  }

  setSessionCookies(response: Response, tokens: SessionTokenPair) {
    response.cookie('crm_novo_auth', tokens.accessToken, {
      ...this.getCookieBaseOptions('/'),
      maxAge: getJwtExpiresInMs(this.config),
    });
    response.cookie('crm_novo_refresh', tokens.refreshToken, {
      ...this.getCookieBaseOptions('/auth'),
      maxAge: getRefreshExpiresInMs(this.config),
    });
  }

  clearSessionCookies(response: Response) {
    response.clearCookie('crm_novo_auth', this.getCookieBaseOptions('/'));
    response.clearCookie('crm_novo_refresh', this.getCookieBaseOptions('/auth'));
  }

  private async issueTokenPair(
    user: User,
    session: { id: string; familyId: string; refreshToken: string },
  ): Promise<SessionTokenPair> {
    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      sid: session.id,
      fid: session.familyId,
      av: user.authVersion,
    } satisfies JwtPayload);
    return {
      accessToken,
      refreshToken: session.refreshToken,
      user: this.toAuthenticatedUser(user, session.id, session.familyId),
    };
  }

  private async createSession(
    tx: Prisma.TransactionClient,
    user: User,
    options: { familyId?: string; parentSessionId?: string } = {},
  ) {
    const id = randomUUID();
    const familyId = options.familyId ?? id;
    const refreshToken = randomBytes(32).toString('base64url');
    await tx.authSession.create({
      data: {
        id,
        familyId,
        userId: user.id,
        refreshTokenHash: this.hashRefreshToken(refreshToken),
        authVersion: user.authVersion,
        parentSessionId: options.parentSessionId ?? null,
        expiresAt: new Date(Date.now() + getRefreshExpiresInMs(this.config)),
      },
    });
    return { id, familyId, refreshToken };
  }

  private async recordFailedLogin(userId: string) {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, userId);
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user?.active) return;

      const insideWindow = Boolean(
        user.failedLoginWindowStartedAt &&
        now.getTime() - user.failedLoginWindowStartedAt.getTime() <= loginFailureWindowMs,
      );
      const failedLoginCount = insideWindow ? user.failedLoginCount + 1 : 1;
      const lockedUntil =
        failedLoginCount >= loginFailureThreshold
          ? new Date(now.getTime() + loginLockDurationMs)
          : null;
      await tx.user.update({
        where: { id: userId },
        data: {
          failedLoginCount,
          failedLoginWindowStartedAt: insideWindow ? user.failedLoginWindowStartedAt : now,
          lockedUntil,
        },
      });
      await tx.authSecurityEvent.create({
        data: {
          userId,
          type: lockedUntil
            ? AuthSecurityEventType.LOGIN_LOCKED
            : AuthSecurityEventType.LOGIN_FAILED,
        },
      });
    });
  }

  private async recordLockedLogin(userId: string) {
    await this.prisma.authSecurityEvent.create({
      data: { userId, type: AuthSecurityEventType.LOGIN_LOCKED },
    });
  }

  private lockUser(tx: Prisma.TransactionClient, userId: string) {
    return tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "users" WHERE "id" = ${userId}::uuid FOR UPDATE
    `;
  }

  private async lockSessionByRefreshHash(tx: Prisma.TransactionClient, refreshTokenHash: string) {
    const rows = await tx.$queryRaw<LockedSessionRow[]>`
      SELECT "id", "familyId", "userId", "authVersion", "expiresAt", "consumedAt", "revokedAt"
      FROM "auth_sessions"
      WHERE "refreshTokenHash" = ${refreshTokenHash}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private toAuthenticatedUser(
    user: Pick<User, 'id' | 'name' | 'email' | 'role' | 'authVersion'>,
    sessionId: string,
    sessionFamilyId: string,
  ): AuthenticatedUser {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      authVersion: user.authVersion,
      sessionId,
      sessionFamilyId,
    };
  }

  private hashRefreshToken(token: string) {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  private isPlausibleRefreshToken(token: string | undefined): token is string {
    return typeof token === 'string' && token.length >= 40 && token.length <= 100;
  }

  private getCookieBaseOptions(path: '/' | '/auth') {
    const isProduction = this.config.get<string>('NODE_ENV') === 'production';
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? ('none' as const) : ('lax' as const),
      path,
    };
  }

  private invalidCredentials() {
    return new UnauthorizedException('Credenciais inválidas.');
  }

  private invalidCurrentPassword() {
    return new BadRequestException('A senha atual não confere.');
  }
}
